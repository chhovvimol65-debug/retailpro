import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import {
  assertNotSelfApproval,
  assertSelfApprovalThresholdAllowed,
  computeLocationUtilization,
  computeStockCountLineVariance,
  evaluateAdjustmentRequiresApproval,
  resolveVariantSpecs,
} from '@/src/lib/utils/inventory';
import {
  damagedLostCreateSchema,
  lostRecoveryCreateSchema,
  paginationSchema,
  parseWithAppError,
  repairCompleteSchema,
  repairRequestCreateSchema,
  stockAdjustmentCreateSchema,
  stockCountCreateSchema,
  stockCountRecordSchema,
  varianceReasonSchema,
  warehouseLocationSchema,
  warehouseLocationUpdateSchema,
} from '@/src/lib/validation/schemas';
import { canViewCostData } from '@/src/lib/permissions/rbac';
import {
  assertAal2IfEnforced,
  isAdminMfaEnforced,
  requireAuthAndPermission,
  type AuthenticatedRequest,
} from '@/src/modules/auth/server-guard';
import {
  approveStockAdjustmentById,
  assertFinancialPeriodOpen,
  assertNoActiveModeALock,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';

export function createPhase3InventoryRouter(): Router {
  const router = Router();

  // 1. Warehouse Locations with Live Capacity Utilization
  const listWarehouseLocationsHandler = async (
    _req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const adminClient = createServerAdminSupabaseClient();
      const [{ data: locs, error: locErr }, { data: balances, error: balErr }] =
        await Promise.all([
          adminClient
            .from('warehouse_locations')
            .select('*')
            .order('location_code', { ascending: true }),
          adminClient
            .from('inventory_balances')
            .select(
              'location_id, quantity_pcs, stock_condition, product_variants(weight_kg_override, length_cm_override, width_cm_override, height_cm_override, volume_cm3_override, products(weight_kg, length_cm, width_cm, height_cm, volume_cm3))',
            )
            .gt('quantity_pcs', 0),
        ]);

      if (locErr) throw mapPostgresError(locErr);
      if (balErr) throw mapPostgresError(balErr);

      const usageByLocation = new Map<
        string,
        { usedPcs: number; usedVolumeCm3: number; usedWeightKg: number }
      >();

      for (const row of balances ?? []) {
        const entry = usageByLocation.get(row.location_id) ?? {
          usedPcs: 0,
          usedVolumeCm3: 0,
          usedWeightKg: 0,
        };
        const v = row.product_variants as unknown as {
          weight_kg_override: number | null;
          length_cm_override: number | null;
          width_cm_override: number | null;
          height_cm_override: number | null;
          volume_cm3_override: number | null;
          products: {
            weight_kg: number | null;
            length_cm: number | null;
            width_cm: number | null;
            height_cm: number | null;
            volume_cm3: number | null;
          } | null;
        } | null;

        const specs = resolveVariantSpecs(
          {
            weightKg: v?.products?.weight_kg != null ? Number(v.products.weight_kg) : null,
            lengthCm: v?.products?.length_cm != null ? Number(v.products.length_cm) : null,
            widthCm: v?.products?.width_cm != null ? Number(v.products.width_cm) : null,
            heightCm: v?.products?.height_cm != null ? Number(v.products.height_cm) : null,
            volumeCm3: v?.products?.volume_cm3 != null ? Number(v.products.volume_cm3) : null,
          },
          {
            weightKgOverride: v?.weight_kg_override != null ? Number(v.weight_kg_override) : null,
            lengthCmOverride: v?.length_cm_override != null ? Number(v.length_cm_override) : null,
            widthCmOverride: v?.width_cm_override != null ? Number(v.width_cm_override) : null,
            heightCmOverride: v?.height_cm_override != null ? Number(v.height_cm_override) : null,
            volumeCm3Override: v?.volume_cm3_override != null ? Number(v.volume_cm3_override) : null,
          },
        );

        entry.usedPcs += row.quantity_pcs;
        entry.usedVolumeCm3 += (specs.volumeCm3 ?? 0) * row.quantity_pcs;
        entry.usedWeightKg += (specs.weightKg ?? 0) * row.quantity_pcs;
        usageByLocation.set(row.location_id, entry);
      }

      const locations = (locs ?? []).map((l) => {
        const usage = usageByLocation.get(l.id) ?? {
          usedPcs: 0,
          usedVolumeCm3: 0,
          usedWeightKg: 0,
        };
        const maxPcs = l.max_pcs_capacity ?? null;
        const maxVol = l.max_volume_cm3 != null ? Number(l.max_volume_cm3) : null;
        const maxWt = l.max_weight_kg != null ? Number(l.max_weight_kg) : null;
        const util = computeLocationUtilization({
          usedPcs: usage.usedPcs,
          usedVolumeCm3: usage.usedVolumeCm3,
          usedWeightKg: usage.usedWeightKg,
          maxPcsCapacity: maxPcs,
          maxVolumeCm3: maxVol,
          maxWeightKg: maxWt,
        });

        return {
          id: l.id,
          warehouseId: l.warehouse_id,
          locationCode: l.location_code,
          rack: l.rack,
          shelf: l.shelf,
          bin: l.bin,
          maxPcsCapacity: maxPcs,
          maxVolumeCm3: maxVol,
          maxWeightKg: maxWt,
          isActive: l.is_active,
          usedPcs: util.usedPcs,
          usedVolumeCm3: util.usedVolumeCm3,
          usedWeightKg: util.usedWeightKg,
          pcsPct: util.pcsPct,
          volumePct: util.volumePct,
          weightPct: util.weightPct,
          capacityStatus: util.status,
        };
      });

      res.json({ ok: true, locations });
    } catch (error) {
      next(error);
    }
  };

  router.get(
    '/warehouse/locations',
    requireAuthAndPermission(['inventory.view', 'purchases.view']),
    listWarehouseLocationsHandler,
  );

  router.get(
    '/warehouse-locations',
    requireAuthAndPermission(['inventory.view', 'purchases.view']),
    listWarehouseLocationsHandler,
  );

  router.post(
    '/warehouse/locations',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(warehouseLocationSchema, req.body);
        const { warehouseId } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();
        await assertFinancialPeriodOpen(adminClient);
        await assertFinancialPeriodOpen(adminClient);

        const { data, error } = await adminClient
          .from('warehouse_locations')
          .insert({
            warehouse_id: warehouseId,
            location_code: body.locationCode.toUpperCase(),
            rack: body.rack.toUpperCase(),
            shelf: body.shelf.toUpperCase(),
            bin: body.bin.toUpperCase(),
            max_pcs_capacity: body.maxPcsCapacity ?? null,
            max_volume_cm3: body.maxVolumeCm3 ?? null,
            max_weight_kg: body.maxWeightKg ?? null,
            is_active: body.isActive,
          })
          .select('id')
          .single();

        if (error || !data) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'warehouse_locations',
          recordId: data.id,
          afterValue: body,
        });

        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    '/warehouse/locations/:id',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(warehouseLocationUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing } = await adminClient
          .from('warehouse_locations')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');

        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (body.locationCode !== undefined) patch.location_code = body.locationCode.toUpperCase();
        if (body.rack !== undefined) patch.rack = body.rack.toUpperCase();
        if (body.shelf !== undefined) patch.shelf = body.shelf.toUpperCase();
        if (body.bin !== undefined) patch.bin = body.bin.toUpperCase();
        if (body.maxPcsCapacity !== undefined) patch.max_pcs_capacity = body.maxPcsCapacity;
        if (body.maxVolumeCm3 !== undefined) patch.max_volume_cm3 = body.maxVolumeCm3;
        if (body.maxWeightKg !== undefined) patch.max_weight_kg = body.maxWeightKg;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { error } = await adminClient.from('warehouse_locations').update(patch).eq('id', id);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'UPDATE',
          module: 'warehouse_locations',
          recordId: id,
          beforeValue: existing,
          afterValue: patch,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/warehouse/locations/:id',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [
          { data: existing },
          { count: balCount },
          { count: movCount },
          { count: prodCount },
          { count: varCount },
        ] = await Promise.all([
          adminClient.from('warehouse_locations').select('*').eq('id', id).maybeSingle(),
          adminClient.from('inventory_balances').select('id', { count: 'exact', head: true }).eq('location_id', id),
          adminClient.from('stock_movements').select('id', { count: 'exact', head: true }).eq('location_id', id),
          adminClient.from('products').select('id', { count: 'exact', head: true }).eq('default_location_id', id),
          adminClient.from('product_variants').select('id', { count: 'exact', head: true }).eq('location_override_id', id),
        ]);

        if (!existing) throw new AppError('NOT_FOUND');
        if ((balCount ?? 0) > 0 || (movCount ?? 0) > 0 || (prodCount ?? 0) > 0 || (varCount ?? 0) > 0) {
          throw new AppError('REFERENCED_RECORD_PROTECTED', {
            messages: {
              en: 'Cannot delete a warehouse location referenced by stock, products, or movements. Deactivate it instead.',
              km: 'មិនអាចលុបទីតាំងឃ្លាំងដែលមានប្រវត្តិស្តុក ឬផលិតផលបានទេ។ សូមបិទដំណើរការជំនួសវិញ។',
            },
          });
        }

        const { error } = await adminClient.from('warehouse_locations').delete().eq('id', id);
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'DELETE',
          module: 'warehouse_locations',
          recordId: id,
          beforeValue: existing,
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 2. Inventory Balances (Variant x WH-MAIN x Location x Condition)
  router.get(
    '/inventory/balances',
    requireAuthAndPermission('inventory.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const condition =
          typeof req.query.condition === 'string' && req.query.condition
            ? req.query.condition
            : null;
        const locationId =
          typeof req.query.locationId === 'string' && req.query.locationId
            ? req.query.locationId
            : null;
        const search =
          typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
        const alertFilter =
          typeof req.query.alert === 'string' ? req.query.alert : null;

        const includeCost = canViewCostData(req.auth!.effectivePermissions);
        const balanceCols = includeCost
          ? 'id, variant_id, warehouse_id, location_id, stock_condition, quantity_pcs, wac_usd_snapshot, updated_at, warehouse_locations(location_code), product_variants(sku, min_stock_pcs, product_id, colors(name_en, name_km), sizes(code), products(sku, name_en, name_km, barcode))'
          : 'id, variant_id, warehouse_id, location_id, stock_condition, quantity_pcs, updated_at, warehouse_locations(location_code), product_variants(sku, min_stock_pcs, product_id, colors(name_en, name_km), sizes(code), products(sku, name_en, name_km, barcode))';

        const adminClient = createServerAdminSupabaseClient();
        let q = adminClient
          .from('inventory_balances')
          .select(balanceCols)
          .order('updated_at', { ascending: false });

        if (condition) q = q.eq('stock_condition', condition);
        if (locationId) q = q.eq('location_id', locationId);

        const { data, error } = await q;
        if (error) throw mapPostgresError(error);

        const rows = ((data ?? []) as unknown as Array<Record<string, unknown>>)
          .map((row) => {
            const loc = row.warehouse_locations as unknown as { location_code?: string } | null;
            const v = row.product_variants as unknown as {
              sku?: string;
              min_stock_pcs?: number;
              product_id?: string;
              colors?: { name_en?: string; name_km?: string } | null;
              sizes?: { code?: string } | null;
              products?: { sku?: string; name_en?: string; name_km?: string; barcode?: string | null } | null;
            } | null;

            return {
              id: String(row.id),
              variantId: String(row.variant_id),
              variantSku: v?.sku ?? '',
              productId: v?.product_id ?? '',
              productSku: v?.products?.sku ?? '',
              productBarcode: v?.products?.barcode ?? null,
              productNameEn: v?.products?.name_en ?? '',
              productNameKm: v?.products?.name_km ?? '',
              colorNameEn: v?.colors?.name_en ?? '',
              colorNameKm: v?.colors?.name_km ?? '',
              sizeCode: v?.sizes?.code ?? '',
              minStockPcs: Number(v?.min_stock_pcs ?? 0),
              warehouseId: String(row.warehouse_id),
              locationId: String(row.location_id),
              locationCode: loc?.location_code ?? '',
              stockCondition: String(row.stock_condition),
              quantityPcs: Number(row.quantity_pcs ?? 0),
              ...(includeCost ? { wacUsdSnapshot: Number(row.wac_usd_snapshot ?? 0) } : {}),
              updatedAt: String(row.updated_at),
            };
          })
          .filter((item) => {
            if (search) {
              const hay = `${item.variantSku} ${item.productSku} ${item.productBarcode ?? ''} ${item.productNameEn} ${item.productNameKm} ${item.locationCode}`.toLowerCase();
              if (!hay.includes(search)) return false;
            }
            if (alertFilter === 'NEGATIVE') {
              return item.quantityPcs < 0;
            }
            if (alertFilter === 'OUT') {
              return item.stockCondition === 'AVAILABLE' && item.quantityPcs === 0;
            }
            if (alertFilter === 'LOW') {
              return (
                item.stockCondition === 'AVAILABLE' &&
                item.quantityPcs > 0 &&
                item.quantityPcs <= item.minStockPcs
              );
            }
            return true;
          });

        res.json({ ok: true, balances: rows });
      } catch (error) {
        next(error);
      }
    },
  );

  // 3. Immutable Stock Movements History
  router.get(
    '/inventory/movements',
    requireAuthAndPermission('inventory.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const query = parseWithAppError(paginationSchema, req.query);
        const variantId =
          typeof req.query.variantId === 'string' && req.query.variantId
            ? requireUuid(req.query.variantId)
            : null;

        const includeCost = canViewCostData(req.auth!.effectivePermissions);
        const movementCols = includeCost
          ? 'id, variant_id, stock_condition, movement_type, quantity_delta_pcs, balance_after_pcs, unit_cost_usd_snapshot, fx_rate_snapshot, reference_type, reference_number, notes, created_at, warehouse_locations(location_code), product_variants(sku, products(name_en, name_km)), user_profiles(email)'
          : 'id, variant_id, stock_condition, movement_type, quantity_delta_pcs, balance_after_pcs, fx_rate_snapshot, reference_type, reference_number, notes, created_at, warehouse_locations(location_code), product_variants(sku, products(name_en, name_km)), user_profiles(email)';

        const adminClient = createServerAdminSupabaseClient();
        const from = (query.page - 1) * query.pageSize;
        const to = from + query.pageSize - 1;

        let q = adminClient
          .from('stock_movements')
          .select(movementCols, { count: 'exact' })
          .order('created_at', { ascending: false })
          .range(from, to);

        if (variantId) q = q.eq('variant_id', variantId);

        const { data, count, error } = await q;
        if (error) throw mapPostgresError(error);

        const movements = ((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => {
          const loc = row.warehouse_locations as unknown as { location_code?: string } | null;
          const v = row.product_variants as unknown as {
            sku?: string;
            products?: { name_en?: string; name_km?: string } | null;
          } | null;
          const actor = row.user_profiles as unknown as { email?: string } | null;

          return {
            id: String(row.id),
            variantId: String(row.variant_id),
            variantSku: v?.sku ?? '',
            productNameEn: v?.products?.name_en ?? '',
            productNameKm: v?.products?.name_km ?? '',
            locationCode: loc?.location_code ?? '',
            stockCondition: String(row.stock_condition),
            movementType: String(row.movement_type),
            quantityDeltaPcs: Number(row.quantity_delta_pcs ?? 0),
            balanceAfterPcs: Number(row.balance_after_pcs ?? 0),
            ...(includeCost ? { unitCostUsdSnapshot: Number(row.unit_cost_usd_snapshot ?? 0) } : {}),
            fxRateSnapshot: Number(row.fx_rate_snapshot ?? 0),
            referenceType: String(row.reference_type ?? ''),
            referenceNumber: (row.reference_number as string | null) ?? null,
            notes: (row.notes as string | null) ?? null,
            actorEmail: actor?.email ?? null,
            createdAt: String(row.created_at),
          };
        });

        res.json({ ok: true, movements, total: count ?? 0 });
      } catch (error) {
        next(error);
      }
    },
  );

  // 4. Variance Reasons & Adjustment Rules
  router.get(
    '/inventory/variance-reasons',
    requireAuthAndPermission('inventory.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('variance_reasons')
          .select('*')
          .order('category', { ascending: true })
          .order('name_en', { ascending: true });
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          reasons: (data ?? []).map((r) => ({
            id: r.id,
            code: r.code,
            nameEn: r.name_en,
            nameKm: r.name_km,
            category: r.category,
            financialTreatment: r.financial_treatment,
            requiresEvidence: r.requires_evidence,
            isActive: r.is_active,
          })),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/variance-reasons',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(varianceReasonSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('variance_reasons')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            category: body.category,
            financial_treatment: body.financialTreatment,
            requires_evidence: body.requiresEvidence,
            is_active: body.isActive,
          })
          .select('id')
          .single();

        if (error || !data) throw mapPostgresError(error);
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    },
  );

  // 5. Stock Adjustments (Opening Stock + Manual Adjustments + Threshold Approval)
  router.get(
    '/inventory/adjustments',
    requireAuthAndPermission('inventory.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const includeCost = canViewCostData(req.auth!.effectivePermissions);
        const adjCols = includeCost
          ? '*, user_profiles!stock_adjustments_requested_by_fkey(email), stock_adjustment_items(id, variant_id, location_id, stock_condition, quantity_delta_pcs, unit_cost_usd_snapshot, line_total_usd, financial_treatment, product_variants(sku), warehouse_locations(location_code))'
          : 'id, adjustment_number, adjustment_kind, status, notes, requested_by, approved_by, approved_at, rejection_reason, created_at, user_profiles!stock_adjustments_requested_by_fkey(email), stock_adjustment_items(id, variant_id, location_id, stock_condition, quantity_delta_pcs, financial_treatment, product_variants(sku), warehouse_locations(location_code))';

        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('stock_adjustments')
          .select(adjCols)
          .order('created_at', { ascending: false })
          .limit(50);

        if (error) throw mapPostgresError(error);
        const adjustments = ((data ?? []) as unknown as Array<Record<string, unknown>>).map((adj) => {
          if (includeCost) return adj;
          const {
            total_shortage_usd: _s,
            total_surplus_usd: _u,
            ...restAdj
          } = adj;
          if (Array.isArray(restAdj.stock_adjustment_items)) {
            restAdj.stock_adjustment_items = restAdj.stock_adjustment_items.map((it) => {
              if (!it || typeof it !== 'object') return it;
              const {
                unit_cost_usd_snapshot: _c,
                line_total_usd: _l,
                ...restItem
              } = it as Record<string, unknown>;
              return restItem;
            });
          }
          return restAdj;
        });
        res.json({ ok: true, adjustments });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/adjustments',
    requireAuthAndPermission('inventory.adjust'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(stockAdjustmentCreateSchema, req.body);
        await assertNoActiveModeALock();

        const adminClient = createServerAdminSupabaseClient();
        const { fxRateUsdToKhr } = await getActiveStoreSettings();

        const { data: reasonRow, error: reasonErr } = await adminClient
          .from('variance_reasons')
          .select('*')
          .eq('id', body.reasonId)
          .single();
        if (reasonErr || !reasonRow) {
          throw new AppError('VALIDATION_FAILED', { details: { reasonId: ['Invalid variance reason'] } });
        }

        const variantIds = body.items.map((i) => i.variantId);
        const [{ data: variants }, { data: rules }, { data: adjNumber, error: seqErr }] =
          await Promise.all([
            adminClient
              .from('product_variants')
              .select('id, current_wac_usd, products(category_id)')
              .in('id', variantIds),
            adminClient.from('stock_adjustment_rules').select('*').eq('is_active', true),
            adminClient.rpc('generate_next_document_number', {
              p_document_type: 'STOCK_ADJUSTMENT',
            }),
          ]);

        if (seqErr || !adjNumber) throw mapPostgresError(seqErr);

        const variantMap = new Map(
          (variants ?? []).map((v) => [
            v.id,
            {
              wac: Number(v.current_wac_usd ?? 0),
              categoryId:
                (v.products as unknown as { category_id?: string } | null)?.category_id ?? '',
            },
          ]),
        );

        let totalShortageUsd = 0;
        let totalSurplusUsd = 0;
        let totalAbsPcs = 0;
        const categoryIds: string[] = [];

        const preparedItems = body.items.map((item) => {
          const vMeta = variantMap.get(item.variantId);
          if (!vMeta) {
            throw new AppError('NOT_FOUND');
          }
          if (vMeta.categoryId) categoryIds.push(vMeta.categoryId);
          const costUsd = item.unitCostUsd > 0 ? item.unitCostUsd : vMeta.wac;
          const lineTotal = Number((Math.abs(item.quantityDeltaPcs) * costUsd).toFixed(4));
          totalAbsPcs += Math.abs(item.quantityDeltaPcs);
          if (item.quantityDeltaPcs < 0) totalShortageUsd += lineTotal;
          else totalSurplusUsd += lineTotal;

          return {
            variant_id: item.variantId,
            location_id: item.locationId,
            stock_condition: item.stockCondition,
            quantity_delta_pcs: item.quantityDeltaPcs,
            unit_cost_usd_snapshot: costUsd,
            line_total_usd: lineTotal,
            financial_treatment: reasonRow.financial_treatment,
            reason_id: reasonRow.id,
            reason_snapshot: {
              code: reasonRow.code,
              nameEn: reasonRow.name_en,
              nameKm: reasonRow.name_km,
              financialTreatment: reasonRow.financial_treatment,
            },
          };
        });

        const requiresApproval = evaluateAdjustmentRequiresApproval({
          adjustmentKind: body.adjustmentKind,
          totalAbsPcs,
          totalShortageUsd,
          fxRateUsdToKhr,
          requesterRoleKey: auth.profile.roleKey,
          productCategoryIds: categoryIds,
          rules: (rules ?? []).map((r) => ({
            categoryId: r.category_id,
            roleKey: r.role_key,
            autoApproveMaxPcs: r.auto_approve_max_pcs,
            autoApproveMaxShortageUsd: Number(r.auto_approve_max_shortage_usd),
            autoApproveMaxShortageKhr: Number(r.auto_approve_max_shortage_khr),
          })),
        });

        const { data: adj, error: adjErr } = await adminClient
          .from('stock_adjustments')
          .insert({
            adjustment_number: String(adjNumber),
            adjustment_kind: body.adjustmentKind,
            status: body.autoSubmit ? 'PENDING_APPROVAL' : 'DRAFT',
            requires_approval: requiresApproval,
            fx_rate_snapshot: fxRateUsdToKhr,
            total_shortage_usd: totalShortageUsd,
            total_surplus_usd: totalSurplusUsd,
            reason_id: reasonRow.id,
            reason_snapshot: {
              code: reasonRow.code,
              nameEn: reasonRow.name_en,
              nameKm: reasonRow.name_km,
            },
            notes: body.notes || null,
            requested_by: auth.userId,
          })
          .select('id, adjustment_number')
          .single();

        if (adjErr || !adj) throw mapPostgresError(adjErr);

        const { error: itemsErr } = await adminClient
          .from('stock_adjustment_items')
          .insert(preparedItems.map((i) => ({ ...i, adjustment_id: adj.id })));
        if (itemsErr) throw mapPostgresError(itemsErr);

        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        const adjAmountUsd = Math.max(totalShortageUsd, totalSurplusUsd);
        const withinAdminSelfApprovalLimit =
          selfApprovalThresholdUsd === null || adjAmountUsd <= selfApprovalThresholdUsd + 0.0001;

        const canAutoApproveWithMfa = !isAdminMfaEnforced() || auth.aal === 'aal2';
        let autoApproved = false;
        if (
          body.autoSubmit &&
          auth.profile.roleKey === 'admin' &&
          withinAdminSelfApprovalLimit &&
          canAutoApproveWithMfa
        ) {
          try {
            await approveStockAdjustmentById({
              adjustmentId: adj.id,
              approverUserId: auth.userId,
              approverRoleKey: auth.profile.roleKey,
              via: 'admin_auto_approve',
              onAdminSelfApproval: () => assertAal2IfEnforced(req),
            });
            autoApproved = true;
          } catch (approveErr) {
            await adminClient.from('stock_adjustment_items').delete().eq('adjustment_id', adj.id);
            await adminClient.from('stock_adjustments').delete().eq('id', adj.id);
            throw approveErr;
          }
        }

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'stock_adjustments',
          recordId: adj.id,
          afterValue: {
            adjustmentNumber: adj.adjustment_number,
            kind: body.adjustmentKind,
            itemCount: preparedItems.length,
            ...(autoApproved ? { adminAutoApproved: true } : {}),
          },
        });

        res.status(201).json({
          ok: true,
          id: adj.id,
          adjustmentNumber: adj.adjustment_number,
          autoApproved,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/adjustments/:id/approve',
    requireAuthAndPermission('inventory.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const adjId = requireUuid(req.params.id);
        await approveStockAdjustmentById({
          adjustmentId: adjId,
          approverUserId: auth.userId,
          approverRoleKey: auth.profile.roleKey,
          onAdminSelfApproval: () => assertAal2IfEnforced(req),
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/adjustments/:id/reject',
    requireAuthAndPermission('inventory.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const adjId = requireUuid(req.params.id);
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
        const adminClient = createServerAdminSupabaseClient();

        const { data: adj } = await adminClient
          .from('stock_adjustments')
          .select('id, status')
          .eq('id', adjId)
          .single();
        if (!adj) throw new AppError('NOT_FOUND');
        if (adj.status === 'APPROVED') throw new AppError('CONFLICT_DUPLICATE');

        const { error } = await adminClient
          .from('stock_adjustments')
          .update({
            status: 'REJECTED',
            rejected_by: auth.userId,
            rejected_at: new Date().toISOString(),
            rejection_reason: reason || null,
          })
          .eq('id', adjId);
        if (error) throw mapPostgresError(error);

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 6. Stock Count Sessions (Full/Partial/Variant/Category/Location/Scheduled, Blind Count, Modes A/B/C)
  router.get(
    '/inventory/stock-counts',
    requireAuthAndPermission('inventory.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: sessions, error }, { data: settings }] = await Promise.all([
          adminClient
            .from('stock_count_sessions')
            .select('*, user_profiles!stock_count_sessions_created_by_fkey(email)')
            .order('created_at', { ascending: false })
            .limit(40),
          adminClient.from('stock_count_settings').select('*').eq('id', 1).maybeSingle(),
        ]);

        if (error) throw mapPostgresError(error);
        res.json({ ok: true, sessions: sessions ?? [], settings: settings ?? null });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/inventory/stock-counts/:id',
    requireAuthAndPermission('inventory.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const sessionId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const { data: session, error: sessErr } = await adminClient
          .from('stock_count_sessions')
          .select('*')
          .eq('id', sessionId)
          .single();
        if (sessErr || !session) throw new AppError('NOT_FOUND');

        const { data: items, error: itemErr } = await adminClient
          .from('stock_count_items')
          .select(
            '*, warehouse_locations(location_code), product_variants(sku, colors(name_en, name_km), sizes(code), products(name_en, name_km, barcode))',
          )
          .eq('session_id', sessionId);
        if (itemErr) throw mapPostgresError(itemErr);

        const hideSystemStock =
          session.is_blind &&
          (session.status === 'DRAFT' || session.status === 'COUNTING' || session.status === 'RECOUNT_REQUIRED');

        const mappedItems = (items ?? []).map((item) => ({
          id: item.id,
          variantId: item.variant_id,
          locationId: item.location_id,
          stockCondition: item.stock_condition,
          variantSku: (item.product_variants as unknown as { sku?: string } | null)?.sku ?? '',
          productBarcode:
            (item.product_variants as unknown as { products?: { barcode?: string | null } | null } | null)
              ?.products?.barcode ?? null,
          productNameEn:
            (item.product_variants as unknown as { products?: { name_en?: string } | null } | null)
              ?.products?.name_en ?? '',
          productNameKm:
            (item.product_variants as unknown as { products?: { name_km?: string } | null } | null)
              ?.products?.name_km ?? '',
          locationCode:
            (item.warehouse_locations as unknown as { location_code?: string } | null)
              ?.location_code ?? '',
          snapshotSystemPcs: hideSystemStock ? null : item.snapshot_system_pcs,
          subsequentMovementPcs: hideSystemStock ? null : item.subsequent_movement_pcs,
          reconciledSystemPcs: hideSystemStock ? null : item.reconciled_system_pcs,
          countedPcs: item.counted_pcs,
          recountPcs: item.recount_pcs,
          recountCount: item.recount_count,
          variancePcs: hideSystemStock ? null : item.variance_pcs,
          unitWacUsdSnapshot: Number(item.unit_wac_usd_snapshot),
          varianceReasonId: item.variance_reason_id,
          notes: item.notes,
        }));

        res.json({ ok: true, session, items: mappedItems, blindMasked: hideSystemStock });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/stock-counts',
    requireAuthAndPermission('inventory.adjust'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(stockCountCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { warehouseId } = await getActiveStoreSettings();

        const [{ data: settings }, { data: balances, error: balErr }] = await Promise.all([
          adminClient.from('stock_count_settings').select('*').eq('id', 1).maybeSingle(),
          adminClient
            .from('inventory_balances')
            .select(
              'variant_id, location_id, stock_condition, quantity_pcs, wac_usd_snapshot, product_variants(category_id:products(category_id), current_wac_usd)',
            )
            .eq('warehouse_id', warehouseId)
            .eq('stock_condition', 'AVAILABLE'),
        ]);
        if (balErr) throw mapPostgresError(balErr);

        let targetRows = balances ?? [];
        if (body.scopeType === 'LOCATION' && body.locationId) {
          targetRows = targetRows.filter((b) => b.location_id === body.locationId);
        } else if (body.scopeType === 'VARIANT' && body.variantIds?.length) {
          const allowed = new Set(body.variantIds);
          targetRows = targetRows.filter((b) => allowed.has(b.variant_id));
        } else if (body.scopeType === 'CATEGORY' && body.categoryId) {
          targetRows = targetRows.filter((b) => {
            const pv = b.product_variants as unknown as {
              category_id?: { category_id?: string } | null;
            } | null;
            return pv?.category_id?.category_id === body.categoryId;
          });
        }

        const sessionNumber = `CNT-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;
        const { data: session, error: sessErr } = await adminClient
          .from('stock_count_sessions')
          .insert({
            session_number: sessionNumber,
            title_en: body.titleEn,
            title_km: body.titleKm,
            scope_type: body.scopeType,
            scope_filter: {
              categoryId: body.categoryId ?? null,
              locationId: body.locationId ?? null,
              variantIds: body.variantIds ?? null,
            },
            concurrency_mode: body.concurrencyMode,
            is_blind: body.isBlind,
            status: body.scheduledAt ? 'DRAFT' : 'COUNTING',
            max_recount_attempts: settings?.max_recount_attempts ?? 2,
            scheduled_at: body.scheduledAt ?? null,
            started_at: body.scheduledAt ? null : new Date().toISOString(),
            created_by: auth.userId,
            notes: body.notes || null,
          })
          .select('id, session_number')
          .single();

        if (sessErr || !session) throw mapPostgresError(sessErr);

        if (targetRows.length > 0) {
          const countItems = targetRows.map((b) => {
            const pv = b.product_variants as unknown as { current_wac_usd?: number } | null;
            return {
              session_id: session.id,
              variant_id: b.variant_id,
              location_id: b.location_id,
              stock_condition: b.stock_condition,
              snapshot_system_pcs: b.quantity_pcs,
              reconciled_system_pcs: b.quantity_pcs,
              unit_wac_usd_snapshot: Number(b.wac_usd_snapshot || pv?.current_wac_usd || 0),
            };
          });
          const { error: itemErr } = await adminClient.from('stock_count_items').insert(countItems);
          if (itemErr) throw mapPostgresError(itemErr);
        }

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'stock_counts',
          recordId: session.id,
          afterValue: {
            sessionNumber: session.session_number,
            scopeType: body.scopeType,
            concurrencyMode: body.concurrencyMode,
            isBlind: body.isBlind,
          },
        });

        res.status(201).json({ ok: true, id: session.id, sessionNumber: session.session_number });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/stock-counts/:id/record',
    requireAuthAndPermission('inventory.adjust'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const sessionId = requireUuid(req.params.id);
        const body = parseWithAppError(stockCountRecordSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: session } = await adminClient
          .from('stock_count_sessions')
          .select('*')
          .eq('id', sessionId)
          .single();
        if (!session) throw new AppError('NOT_FOUND');

        if (!['DRAFT', 'COUNTING', 'RECOUNT_REQUIRED'].includes(session.status)) {
          throw new AppError('CONFLICT_DUPLICATE');
        }

        const { data: existingItems } = await adminClient
          .from('stock_count_items')
          .select('*')
          .eq('session_id', sessionId);

        const itemMap = new Map((existingItems ?? []).map((i) => [i.id, i]));

        for (const entry of body.items) {
          const item = itemMap.get(entry.itemId);
          if (!item) continue;

          if (entry.isRecount && item.recount_count >= session.max_recount_attempts) {
            throw new AppError('VALIDATION_FAILED', {
              details: { recount: ['Maximum recount attempts reached for this session'] },
            });
          }

          const calc = computeStockCountLineVariance({
            snapshotSystemPcs: item.snapshot_system_pcs,
            subsequentMovementPcs: item.subsequent_movement_pcs,
            concurrencyMode: session.concurrency_mode,
            physicalCountedPcs: entry.countedPcs,
            unitWacUsd: Number(item.unit_wac_usd_snapshot),
          });

          const updatePayload: Record<string, unknown> = {
            reconciled_system_pcs: calc.reconciledSystemPcs,
            variance_pcs: calc.variancePcs,
            variance_reason_id: entry.varianceReasonId ?? item.variance_reason_id,
            notes: entry.notes || item.notes,
          };

          if (entry.isRecount) {
            updatePayload.recount_pcs = entry.countedPcs;
            updatePayload.recount_count = item.recount_count + 1;
          } else {
            updatePayload.counted_pcs = entry.countedPcs;
          }

          const { error: itemUpdErr } = await adminClient
            .from('stock_count_items')
            .update(updatePayload)
            .eq('id', item.id);
          if (itemUpdErr) throw mapPostgresError(itemUpdErr);
        }

        if (session.status === 'DRAFT') {
          const { error: sessStartErr } = await adminClient
            .from('stock_count_sessions')
            .update({ status: 'COUNTING', started_at: new Date().toISOString() })
            .eq('id', sessionId);
          if (sessStartErr) throw mapPostgresError(sessStartErr);
        }

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/stock-counts/:id/submit',
    requireAuthAndPermission('inventory.adjust'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const sessionId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const { data: session } = await adminClient
          .from('stock_count_sessions')
          .select('id, status')
          .eq('id', sessionId)
          .single();
        if (!session) throw new AppError('NOT_FOUND');

        const { error } = await adminClient
          .from('stock_count_sessions')
          .update({ status: 'PENDING_APPROVAL', submitted_at: new Date().toISOString() })
          .eq('id', sessionId);
        if (error) throw mapPostgresError(error);

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/stock-counts/:id/approve',
    requireAuthAndPermission('inventory.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const sessionId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        await assertFinancialPeriodOpen(adminClient);
        const { warehouseId, fxRateUsdToKhr, selfApprovalThresholdUsd } = await getActiveStoreSettings();

        const { data: session } = await adminClient
          .from('stock_count_sessions')
          .select('*')
          .eq('id', sessionId)
          .single();
        if (!session) throw new AppError('NOT_FOUND');

        if (session.status === 'APPROVED') {
          throw new AppError('CONFLICT_DUPLICATE');
        }
        assertNotSelfApproval(session.created_by, auth.userId, {
          approverRoleKey: auth.profile.roleKey,
        });
        if (session.created_by === auth.userId && auth.profile.roleKey === 'admin') {
          assertAal2IfEnforced(req);
        }

        const [{ data: items }, { data: defaultReasons }] = await Promise.all([
          adminClient.from('stock_count_items').select('*').eq('session_id', sessionId),
          adminClient
            .from('variance_reasons')
            .select('*')
            .in('category', ['SHORTAGE', 'SURPLUS']),
        ]);

        const shortageReason = (defaultReasons ?? []).find((r) => r.category === 'SHORTAGE');
        const surplusReason = (defaultReasons ?? []).find((r) => r.category === 'SURPLUS');

        const varianceItems = (items ?? []).filter((item) => {
          const physical = item.verified_pcs ?? item.recount_pcs ?? item.counted_pcs;
          return physical !== null && physical !== undefined && item.variance_pcs !== 0;
        });

        let totalShortageUsd = 0;
        let totalSurplusUsd = 0;
        for (const item of varianceItems) {
          const lineUsd = Number(
            (Math.abs(item.variance_pcs) * Number(item.unit_wac_usd_snapshot)).toFixed(4),
          );
          if (item.variance_pcs < 0) totalShortageUsd += lineUsd;
          else totalSurplusUsd += lineUsd;
        }

        assertSelfApprovalThresholdAllowed({
          requesterId: session.created_by,
          approverId: auth.userId,
          approverRoleKey: auth.profile.roleKey,
          amountUsd: Math.max(totalShortageUsd, totalSurplusUsd),
          thresholdUsd: selfApprovalThresholdUsd,
        });

        let createdAdjustmentNumber: string | null = null;

        if (varianceItems.length > 0) {
          const { data: adjNum, error: seqErr } = await adminClient.rpc(
            'generate_next_document_number',
            { p_document_type: 'STOCK_ADJUSTMENT' },
          );
          if (seqErr || !adjNum) throw mapPostgresError(seqErr);
          createdAdjustmentNumber = String(adjNum);

          const { data: adj, error: adjErr } = await adminClient
            .from('stock_adjustments')
            .insert({
              adjustment_number: createdAdjustmentNumber,
              adjustment_kind: 'STOCK_COUNT_ADJUSTMENT',
              stock_count_session_id: session.id,
              status: 'APPROVED',
              requires_approval: true,
              fx_rate_snapshot: fxRateUsdToKhr,
              total_shortage_usd: totalShortageUsd,
              total_surplus_usd: totalSurplusUsd,
              notes: `Posted from Stock Count ${session.session_number}`,
              requested_by: session.created_by,
              approved_by: auth.userId,
              approved_at: new Date().toISOString(),
              posted_at: new Date().toISOString(),
            })
            .select('id')
            .single();

          if (adjErr || !adj) throw mapPostgresError(adjErr);

          for (const item of varianceItems) {
            const isShortage = item.variance_pcs < 0;
            const reasonUsed = isShortage ? shortageReason : surplusReason;
            const lineUsd = Number(
              (Math.abs(item.variance_pcs) * Number(item.unit_wac_usd_snapshot)).toFixed(4),
            );

            const { error: adjItemErr } = await adminClient.from('stock_adjustment_items').insert({
              adjustment_id: adj.id,
              variant_id: item.variant_id,
              location_id: item.location_id,
              stock_condition: item.stock_condition,
              quantity_delta_pcs: item.variance_pcs,
              unit_cost_usd_snapshot: item.unit_wac_usd_snapshot,
              line_total_usd: lineUsd,
              financial_treatment: isShortage ? 'EXPENSE_LOSS' : 'INVENTORY_ADJUSTMENT',
              reason_id: item.variance_reason_id ?? reasonUsed?.id ?? null,
              reason_snapshot: reasonUsed
                ? { code: reasonUsed.code, nameEn: reasonUsed.name_en, nameKm: reasonUsed.name_km }
                : null,
            });
            if (adjItemErr) throw mapPostgresError(adjItemErr);

            const { error: movErr } = await adminClient.rpc('apply_stock_movement', {
              p_variant_id: item.variant_id,
              p_warehouse_id: warehouseId,
              p_location_id: item.location_id,
              p_stock_condition: item.stock_condition,
              p_movement_type: isShortage ? 'COUNT_SHORTAGE' : 'COUNT_SURPLUS',
              p_quantity_delta_pcs: item.variance_pcs,
              p_unit_cost_usd_snapshot: Number(item.unit_wac_usd_snapshot),
              p_fx_rate_snapshot: fxRateUsdToKhr,
              p_reference_type: 'STOCK_COUNT',
              p_reference_id: session.id,
              p_reference_number: createdAdjustmentNumber,
              p_reason_id: item.variance_reason_id ?? reasonUsed?.id ?? null,
              p_reason_snapshot: null,
              p_notes: `Stock Count ${session.session_number}`,
              p_actor_user_id: auth.userId,
            });
            if (movErr) throw mapPostgresError(movErr);
          }
        }

        const { error: sessApproveErr } = await adminClient
          .from('stock_count_sessions')
          .update({
            status: 'APPROVED',
            approved_by: auth.userId,
            approved_at: new Date().toISOString(),
          })
          .eq('id', session.id);
        if (sessApproveErr) throw mapPostgresError(sessApproveErr);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'STOCK_ADJUSTMENT',
          module: 'stock_counts',
          recordId: session.id,
          afterValue: {
            sessionNumber: session.session_number,
            adjustmentNumber: createdAdjustmentNumber,
            varianceLines: varianceItems.length,
          },
        });

        res.json({ ok: true, adjustmentNumber: createdAdjustmentNumber });
      } catch (error) {
        next(error);
      }
    },
  );

  // 7. Damaged & Lost Stock, Repair Requests & Inspections, Found Lost Stock Recovery
  router.get(
    '/inventory/damaged-lost',
    requireAuthAndPermission('inventory.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('damaged_lost_records')
          .select(
            '*, product_variants(sku, products(name_en, name_km)), warehouse_locations(location_code), repair_requests(*), lost_stock_recoveries(*)',
          )
          .order('created_at', { ascending: false })
          .limit(60);

        if (error) throw mapPostgresError(error);
        res.json({ ok: true, records: data ?? [] });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/damaged-lost',
    requireAuthAndPermission('inventory.adjust'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(damagedLostCreateSchema, req.body);
        await assertNoActiveModeALock();

        const adminClient = createServerAdminSupabaseClient();
        await assertFinancialPeriodOpen(adminClient);
        const { warehouseId, fxRateUsdToKhr } = await getActiveStoreSettings();

        const [{ data: variant }, { data: reasonRow }] = await Promise.all([
          adminClient
            .from('product_variants')
            .select('id, current_wac_usd')
            .eq('id', body.variantId)
            .single(),
          adminClient.from('variance_reasons').select('*').eq('id', body.reasonId).single(),
        ]);

        if (!variant || !reasonRow) throw new AppError('NOT_FOUND');

        const recordNumber = `DL-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;
        const costSnapshot = Number(variant.current_wac_usd ?? 0);

        // 1. Deduct from AVAILABLE atomically
        const { error: outErr } = await adminClient.rpc('apply_stock_movement', {
          p_variant_id: body.variantId,
          p_warehouse_id: warehouseId,
          p_location_id: body.locationId,
          p_stock_condition: 'AVAILABLE',
          p_movement_type: body.recordType === 'DAMAGED' ? 'DAMAGE_OUT' : 'LOSS_OUT',
          p_quantity_delta_pcs: -body.quantityPcs,
          p_unit_cost_usd_snapshot: costSnapshot,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_reference_type: 'DAMAGED_LOST',
          p_reference_id: null,
          p_reference_number: recordNumber,
          p_reason_id: reasonRow.id,
          p_reason_snapshot: {
            code: reasonRow.code,
            nameEn: reasonRow.name_en,
            nameKm: reasonRow.name_km,
          },
          p_notes: body.inspectionNotes || null,
          p_actor_user_id: auth.userId,
        });
        if (outErr) throw mapPostgresError(outErr);

        // 2. Move into DAMAGED or LOST condition bucket
        const { error: inErr } = await adminClient.rpc('apply_stock_movement', {
          p_variant_id: body.variantId,
          p_warehouse_id: warehouseId,
          p_location_id: body.locationId,
          p_stock_condition: body.recordType,
          p_movement_type: body.recordType === 'DAMAGED' ? 'DAMAGE_IN' : 'LOSS_IN',
          p_quantity_delta_pcs: body.quantityPcs,
          p_unit_cost_usd_snapshot: costSnapshot,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_reference_type: 'DAMAGED_LOST',
          p_reference_id: null,
          p_reference_number: recordNumber,
          p_reason_id: reasonRow.id,
          p_reason_snapshot: null,
          p_notes: body.inspectionNotes || null,
          p_actor_user_id: auth.userId,
        });
        if (inErr) throw mapPostgresError(inErr);

        const { data: rec, error: recErr } = await adminClient
          .from('damaged_lost_records')
          .insert({
            record_number: recordNumber,
            record_type: body.recordType,
            variant_id: body.variantId,
            warehouse_id: warehouseId,
            location_id: body.locationId,
            quantity_pcs: body.quantityPcs,
            unit_cost_usd_snapshot: costSnapshot,
            fx_rate_snapshot: fxRateUsdToKhr,
            reason_id: reasonRow.id,
            reason_snapshot: {
              code: reasonRow.code,
              nameEn: reasonRow.name_en,
              nameKm: reasonRow.name_km,
            },
            status: body.inspectionNotes ? 'INSPECTED' : 'RECORDED',
            inspection_notes: body.inspectionNotes || null,
            inspected_by: body.inspectionNotes ? auth.userId : null,
            inspected_at: body.inspectionNotes ? new Date().toISOString() : null,
            reported_by: auth.userId,
          })
          .select('id, record_number')
          .single();

        if (recErr || !rec) throw mapPostgresError(recErr);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'STOCK_ADJUSTMENT',
          module: 'damaged_lost',
          recordId: rec.id,
          afterValue: {
            recordNumber: rec.record_number,
            recordType: body.recordType,
            quantityPcs: body.quantityPcs,
          },
        });

        res.status(201).json({ ok: true, id: rec.id, recordNumber: rec.record_number });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/damaged-lost/:id/repair-requests',
    requireAuthAndPermission('inventory.adjust'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const dlId = requireUuid(req.params.id);
        const body = parseWithAppError(repairRequestCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: dl } = await adminClient
          .from('damaged_lost_records')
          .select('*')
          .eq('id', dlId)
          .single();
        if (!dl || dl.record_type !== 'DAMAGED') {
          throw new AppError('NOT_FOUND');
        }

        const remaining = dl.quantity_pcs - dl.recovered_pcs - dl.failed_loss_pcs;
        if (body.quantityPcs > remaining) {
          throw new AppError('VALIDATION_FAILED', {
            details: { quantityPcs: ['Quantity exceeds remaining damaged balance'] },
          });
        }

        const { data: rr, error } = await adminClient
          .from('repair_requests')
          .insert({
            damaged_lost_id: dlId,
            quantity_pcs: body.quantityPcs,
            estimated_repair_cost_usd: body.estimatedRepairCostUsd,
            notes: body.notes || null,
            requested_by: auth.userId,
          })
          .select('id')
          .single();
        if (error || !rr) throw mapPostgresError(error);

        const { error: dlUpdErr } = await adminClient
          .from('damaged_lost_records')
          .update({ status: 'REPAIR_REQUESTED' })
          .eq('id', dlId);
        if (dlUpdErr) throw mapPostgresError(dlUpdErr);

        res.status(201).json({ ok: true, id: rr.id });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/repair-requests/:id/approve',
    requireAuthAndPermission('inventory.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const rrId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: rr }, { selfApprovalThresholdUsd }] = await Promise.all([
          adminClient
            .from('repair_requests')
            .select('*')
            .eq('id', rrId)
            .single(),
          getActiveStoreSettings(),
        ]);
        if (!rr) throw new AppError('NOT_FOUND');
        assertNotSelfApproval(rr.requested_by, auth.userId, {
          approverRoleKey: auth.profile.roleKey,
        });
        if (rr.requested_by === auth.userId && auth.profile.roleKey === 'admin') {
          assertAal2IfEnforced(req);
        }
        assertSelfApprovalThresholdAllowed({
          requesterId: rr.requested_by,
          approverId: auth.userId,
          approverRoleKey: auth.profile.roleKey,
          amountUsd: Math.max(
            Number(rr.actual_repair_cost_usd ?? 0),
            Number(rr.estimated_repair_cost_usd ?? 0),
          ),
          thresholdUsd: selfApprovalThresholdUsd,
        });

        const { error: rrApproveErr } = await adminClient
          .from('repair_requests')
          .update({
            status: 'APPROVED',
            approved_by: auth.userId,
            approved_at: new Date().toISOString(),
          })
          .eq('id', rrId);
        if (rrApproveErr) throw mapPostgresError(rrApproveErr);

        const { error: dlApproveErr } = await adminClient
          .from('damaged_lost_records')
          .update({ status: 'REPAIR_APPROVED' })
          .eq('id', rr.damaged_lost_id);
        if (dlApproveErr) throw mapPostgresError(dlApproveErr);

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/repair-requests/:id/complete',
    requireAuthAndPermission('inventory.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const rrId = requireUuid(req.params.id);
        const body = parseWithAppError(repairCompleteSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: rr } = await adminClient
          .from('repair_requests')
          .select('*, damaged_lost_records(*)')
          .eq('id', rrId)
          .single();
        if (!rr) throw new AppError('NOT_FOUND');
        if (rr.status !== 'APPROVED') {
          throw new AppError('VALIDATION_FAILED', {
            details: { status: ['Repair request must be approved before inspection completion'] },
          });
        }

        const dl = rr.damaged_lost_records as unknown as {
          id: string;
          record_number: string;
          variant_id: string;
          warehouse_id: string;
          location_id: string;
          quantity_pcs: number;
          recovered_pcs: number;
          failed_loss_pcs: number;
          unit_cost_usd_snapshot: number;
          fx_rate_snapshot: number;
        };

        // Deduct from DAMAGED bucket first
        const { error: dmgOutErr } = await adminClient.rpc('apply_stock_movement', {
          p_variant_id: dl.variant_id,
          p_warehouse_id: dl.warehouse_id,
          p_location_id: dl.location_id,
          p_stock_condition: 'DAMAGED',
          p_movement_type: 'ADJUSTMENT_OUT',
          p_quantity_delta_pcs: -rr.quantity_pcs,
          p_unit_cost_usd_snapshot: Number(dl.unit_cost_usd_snapshot),
          p_fx_rate_snapshot: Number(dl.fx_rate_snapshot),
          p_reference_type: 'REPAIR_INSPECTION',
          p_reference_id: rr.id,
          p_reference_number: dl.record_number,
          p_reason_id: null,
          p_reason_snapshot: null,
          p_notes: body.inspectionNotes || body.outcome,
          p_actor_user_id: auth.userId,
        });
        if (dmgOutErr) throw mapPostgresError(dmgOutErr);

        if (body.outcome === 'PASSED_INSPECTION') {
          const { error: availInErr } = await adminClient.rpc('apply_stock_movement', {
            p_variant_id: dl.variant_id,
            p_warehouse_id: dl.warehouse_id,
            p_location_id: dl.location_id,
            p_stock_condition: 'AVAILABLE',
            p_movement_type: 'REPAIR_RECOVER_IN',
            p_quantity_delta_pcs: rr.quantity_pcs,
            p_unit_cost_usd_snapshot: Number(dl.unit_cost_usd_snapshot),
            p_fx_rate_snapshot: Number(dl.fx_rate_snapshot),
            p_reference_type: 'REPAIR_INSPECTION',
            p_reference_id: rr.id,
            p_reference_number: dl.record_number,
            p_reason_id: null,
            p_reason_snapshot: null,
            p_notes: body.inspectionNotes || 'Repaired and passed inspection',
            p_actor_user_id: auth.userId,
          });
          if (availInErr) throw mapPostgresError(availInErr);

          const { error: dlReturnedErr } = await adminClient
            .from('damaged_lost_records')
            .update({
              recovered_pcs: dl.recovered_pcs + rr.quantity_pcs,
              status: 'REPAIRED_RETURNED',
            })
            .eq('id', dl.id);
          if (dlReturnedErr) throw mapPostgresError(dlReturnedErr);
        } else {
          // Failed repair recorded as permanent loss
          const { error: dlFailedErr } = await adminClient
            .from('damaged_lost_records')
            .update({
              failed_loss_pcs: dl.failed_loss_pcs + rr.quantity_pcs,
              status: 'FAILED_LOSS',
            })
            .eq('id', dl.id);
          if (dlFailedErr) throw mapPostgresError(dlFailedErr);
        }

        const { error: rrCompleteErr } = await adminClient
          .from('repair_requests')
          .update({
            status: body.outcome,
            actual_repair_cost_usd: body.actualRepairCostUsd,
            inspected_by: auth.userId,
            inspected_at: new Date().toISOString(),
            inspection_notes: body.inspectionNotes || null,
          })
          .eq('id', rrId);
        if (rrCompleteErr) throw mapPostgresError(rrCompleteErr);

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // Found Lost Stock Recovery Request & Approval (prevents duplicate recovery + restores original cost snapshot)
  router.post(
    '/inventory/damaged-lost/:id/recoveries',
    requireAuthAndPermission('inventory.adjust'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const dlId = requireUuid(req.params.id);
        const body = parseWithAppError(lostRecoveryCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: dl } = await adminClient
          .from('damaged_lost_records')
          .select('*')
          .eq('id', dlId)
          .single();
        if (!dl || dl.record_type !== 'LOST') {
          throw new AppError('NOT_FOUND');
        }

        const unrecovered = dl.quantity_pcs - dl.recovered_pcs;
        if (body.quantityPcs > unrecovered) {
          throw new AppError('CONFLICT_DUPLICATE', {
            messages: {
              en: 'Recovery quantity exceeds remaining unrecovered lost stock.',
              km: 'ចំនួនទំនិញស្ដារឡើងវិញលើសចំនួនបាត់បង់ដែលនៅសល់។',
            },
          });
        }

        const { data: recReq, error } = await adminClient
          .from('lost_stock_recoveries')
          .insert({
            damaged_lost_id: dlId,
            quantity_pcs: body.quantityPcs,
            restored_cost_usd_snapshot: dl.unit_cost_usd_snapshot,
            notes: body.notes || null,
            requested_by: auth.userId,
          })
          .select('id')
          .single();
        if (error || !recReq) throw mapPostgresError(error);

        const { error: dlRecReqErr } = await adminClient
          .from('damaged_lost_records')
          .update({ status: 'RECOVERY_REQUESTED' })
          .eq('id', dlId);
        if (dlRecReqErr) throw mapPostgresError(dlRecReqErr);

        res.status(201).json({ ok: true, id: recReq.id });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/inventory/recoveries/:id/approve',
    requireAuthAndPermission('inventory.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const recId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: recovery }, { selfApprovalThresholdUsd }] = await Promise.all([
          adminClient
            .from('lost_stock_recoveries')
            .select('*, damaged_lost_records(*)')
            .eq('id', recId)
            .single(),
          getActiveStoreSettings(),
        ]);

        if (!recovery) throw new AppError('NOT_FOUND');
        if (recovery.status !== 'REQUESTED') throw new AppError('CONFLICT_DUPLICATE');
        assertNotSelfApproval(recovery.requested_by, auth.userId, {
          approverRoleKey: auth.profile.roleKey,
        });
        if (recovery.requested_by === auth.userId && auth.profile.roleKey === 'admin') {
          assertAal2IfEnforced(req);
        }

        const restoredCost = Number(recovery.restored_cost_usd_snapshot);
        const lineUsd = Number((recovery.quantity_pcs * restoredCost).toFixed(4));
        assertSelfApprovalThresholdAllowed({
          requesterId: recovery.requested_by,
          approverId: auth.userId,
          approverRoleKey: auth.profile.roleKey,
          amountUsd: lineUsd,
          thresholdUsd: selfApprovalThresholdUsd,
        });

        const dl = recovery.damaged_lost_records as unknown as {
          id: string;
          record_number: string;
          variant_id: string;
          warehouse_id: string;
          location_id: string;
          quantity_pcs: number;
          recovered_pcs: number;
          unit_cost_usd_snapshot: number;
          fx_rate_snapshot: number;
        };

        if (dl.recovered_pcs + recovery.quantity_pcs > dl.quantity_pcs) {
          throw new AppError('CONFLICT_DUPLICATE');
        }

        const { data: adjNum, error: seqErr } = await adminClient.rpc(
          'generate_next_document_number',
          { p_document_type: 'STOCK_ADJUSTMENT' },
        );
        if (seqErr || !adjNum) throw mapPostgresError(seqErr);

        const { data: recoveryReason } = await adminClient
          .from('variance_reasons')
          .select('*')
          .eq('category', 'RECOVERY')
          .limit(1)
          .maybeSingle();

        const { data: adj, error: adjErr } = await adminClient
          .from('stock_adjustments')
          .insert({
            adjustment_number: String(adjNum),
            adjustment_kind: 'DAMAGE_LOSS_REVERSAL',
            status: 'APPROVED',
            requires_approval: true,
            fx_rate_snapshot: Number(dl.fx_rate_snapshot),
            total_surplus_usd: lineUsd,
            reason_id: recoveryReason?.id ?? null,
            notes: `Found lost stock recovery from ${dl.record_number}`,
            requested_by: recovery.requested_by,
            approved_by: auth.userId,
            approved_at: new Date().toISOString(),
            posted_at: new Date().toISOString(),
          })
          .select('id')
          .single();
        if (adjErr || !adj) throw mapPostgresError(adjErr);

        // Move out of LOST and back into AVAILABLE restoring original cost snapshot
        const { error: lostOutErr } = await adminClient.rpc('apply_stock_movement', {
          p_variant_id: dl.variant_id,
          p_warehouse_id: dl.warehouse_id,
          p_location_id: dl.location_id,
          p_stock_condition: 'LOST',
          p_movement_type: 'ADJUSTMENT_OUT',
          p_quantity_delta_pcs: -recovery.quantity_pcs,
          p_unit_cost_usd_snapshot: restoredCost,
          p_fx_rate_snapshot: Number(dl.fx_rate_snapshot),
          p_reference_type: 'LOST_RECOVERY',
          p_reference_id: adj.id,
          p_reference_number: String(adjNum),
          p_reason_id: recoveryReason?.id ?? null,
          p_reason_snapshot: null,
          p_notes: `Recovery from ${dl.record_number}`,
          p_actor_user_id: auth.userId,
        });
        if (lostOutErr) throw mapPostgresError(lostOutErr);

        const { error: availInErr } = await adminClient.rpc('apply_stock_movement', {
          p_variant_id: dl.variant_id,
          p_warehouse_id: dl.warehouse_id,
          p_location_id: dl.location_id,
          p_stock_condition: 'AVAILABLE',
          p_movement_type: 'LOST_RECOVER_IN',
          p_quantity_delta_pcs: recovery.quantity_pcs,
          p_unit_cost_usd_snapshot: restoredCost,
          p_fx_rate_snapshot: Number(dl.fx_rate_snapshot),
          p_reference_type: 'LOST_RECOVERY',
          p_reference_id: adj.id,
          p_reference_number: String(adjNum),
          p_reason_id: recoveryReason?.id ?? null,
          p_reason_snapshot: null,
          p_notes: `Found lost stock restored at cost $${restoredCost}`,
          p_actor_user_id: auth.userId,
        });
        if (availInErr) throw mapPostgresError(availInErr);

        const { error: recApproveErr } = await adminClient
          .from('lost_stock_recoveries')
          .update({
            status: 'APPROVED',
            reversal_adjustment_id: adj.id,
            approved_by: auth.userId,
            approved_at: new Date().toISOString(),
          })
          .eq('id', recId);
        if (recApproveErr) throw mapPostgresError(recApproveErr);

        const { error: dlRecErr } = await adminClient
          .from('damaged_lost_records')
          .update({
            recovered_pcs: dl.recovered_pcs + recovery.quantity_pcs,
            status: 'RECOVERED',
          })
          .eq('id', dl.id);
        if (dlRecErr) throw mapPostgresError(dlRecErr);

        res.json({ ok: true, reversalAdjustmentNumber: String(adjNum) });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
