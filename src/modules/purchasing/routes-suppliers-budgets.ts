import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { computeBudgetAvailableUsd, round4 } from '@/src/lib/utils/purchasing';
import {
  costVarianceRuleCreateSchema,
  parseWithAppError,
  purchaseBudgetCreateSchema,
  purchaseBudgetUpdateSchema,
  supplierCreateSchema,
  supplierUpdateSchema,
} from '@/src/lib/validation/schemas';
import { type AuthenticatedRequest, requireAuthAndPermission } from '@/src/modules/auth/server-guard';
import { mapPostgresError, requireUuid } from '@/src/modules/inventory/shared';
import type { CostVarianceRuleRecord } from '@/src/types/domain';
import { writePurchasingAudit } from './routes-shared';

export function registerPurchasingSuppliersAndBudgetsRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // Suppliers & Supplier Details / Payable Balance / Payment History
  // --------------------------------------------------------------------------
  router.get(
    '/suppliers',
    requireAuthAndPermission('purchases.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: suppliers, error }, { data: ledger }] = await Promise.all([
          adminClient.from('suppliers').select('*').order('name_en', { ascending: true }),
          adminClient.from('supplier_ledger_entries').select('supplier_id, entry_type, amount_usd'),
        ]);
        if (error) throw mapPostgresError(error);

        const balanceMap = new Map<string, number>();
        const purchasedMap = new Map<string, number>();
        for (const row of ledger ?? []) {
          const sid = row.supplier_id as string;
          const amt = Number(row.amount_usd ?? 0);
          balanceMap.set(sid, round4((balanceMap.get(sid) ?? 0) + amt));
          if (row.entry_type === 'RECEIPT_PAYABLE') {
            purchasedMap.set(sid, round4((purchasedMap.get(sid) ?? 0) + amt));
          }
        }

        const mapped = (suppliers ?? [])
          .map((s) => ({
            id: s.id,
            code: s.code,
            nameEn: s.name_en,
            nameKm: s.name_km,
            contactName: s.contact_name,
            phone: s.phone,
            email: s.email,
            addressEn: s.address_en,
            addressKm: s.address_km,
            paymentTermsDays: Number(s.payment_terms_days ?? 0),
            notes: s.notes,
            isActive: Boolean(s.is_active),
            payableBalanceUsd: balanceMap.get(s.id) ?? 0,
            totalPurchasedUsd: purchasedMap.get(s.id) ?? 0,
            createdAt: s.created_at,
          }))
          .filter((s) => {
            if (!search) return true;
            return (
              s.code.toLowerCase().includes(search) ||
              s.nameEn.toLowerCase().includes(search) ||
              s.nameKm.toLowerCase().includes(search) ||
              (s.phone ?? '').toLowerCase().includes(search)
            );
          });

        res.json({ ok: true, suppliers: mapped });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/suppliers/:id',
    requireAuthAndPermission('purchases.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: supplier, error },
          { data: orders },
          { data: ledger },
        ] = await Promise.all([
          adminClient.from('suppliers').select('*').eq('id', id).maybeSingle(),
          adminClient
            .from('purchase_orders')
            .select('id, po_number, status, currency_code, subtotal_usd, created_at')
            .eq('supplier_id', id)
            .order('created_at', { ascending: false })
            .limit(50),
          adminClient
            .from('supplier_ledger_entries')
            .select('*')
            .eq('supplier_id', id)
            .order('created_at', { ascending: false })
            .limit(100),
        ]);
        if (error) throw mapPostgresError(error);
        if (!supplier) throw new AppError('NOT_FOUND');

        const payableBalanceUsd = round4(
          (ledger ?? []).reduce((sum, entry) => sum + Number(entry.amount_usd ?? 0), 0),
        );

        res.json({
          ok: true,
          supplier: {
            id: supplier.id,
            code: supplier.code,
            nameEn: supplier.name_en,
            nameKm: supplier.name_km,
            contactName: supplier.contact_name,
            phone: supplier.phone,
            email: supplier.email,
            addressEn: supplier.address_en,
            addressKm: supplier.address_km,
            paymentTermsDays: Number(supplier.payment_terms_days ?? 0),
            notes: supplier.notes,
            isActive: Boolean(supplier.is_active),
            payableBalanceUsd,
          },
          purchaseHistory: orders ?? [],
          ledgerHistory: ledger ?? [],
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/suppliers',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(supplierCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('suppliers')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            contact_name: body.contactName || null,
            phone: body.phone || null,
            email: body.email || null,
            address_en: body.addressEn || null,
            address_km: body.addressKm || null,
            payment_terms_days: body.paymentTermsDays,
            notes: body.notes || null,
            is_active: body.isActive,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SUPPLIER_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, supplier: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/suppliers/:id',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(supplierUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: before } = await adminClient.from('suppliers').select('*').eq('id', id).maybeSingle();
        if (!before) throw new AppError('NOT_FOUND');

        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (body.code !== undefined) patch.code = body.code.toUpperCase();
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.contactName !== undefined) patch.contact_name = body.contactName || null;
        if (body.phone !== undefined) patch.phone = body.phone || null;
        if (body.email !== undefined) patch.email = body.email || null;
        if (body.addressEn !== undefined) patch.address_en = body.addressEn || null;
        if (body.addressKm !== undefined) patch.address_km = body.addressKm || null;
        if (body.paymentTermsDays !== undefined) patch.payment_terms_days = body.paymentTermsDays;
        if (body.notes !== undefined) patch.notes = body.notes || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { data, error } = await adminClient.from('suppliers').update(patch).eq('id', id).select('*').single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SUPPLIER_UPDATED',
          module: 'purchasing',
          recordId: id,
          beforeValue: before,
          afterValue: data,
        });

        res.json({ ok: true, supplier: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Purchase Budgets (Monthly / Quarterly / Annual, Category or Total)
  // --------------------------------------------------------------------------
  router.get(
    '/purchase-budgets',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_budgets')
          .select('*, categories(name_en, name_km)')
          .order('period_year', { ascending: false })
          .order('period_number', { ascending: false });
        if (error) throw mapPostgresError(error);

        const budgets = (data ?? []).map((b) => {
          const cat = b.categories as { name_en?: string; name_km?: string } | null;
          const total = Number(b.total_budget_usd ?? 0);
          const reserved = Number(b.reserved_amount_usd ?? 0);
          const actual = Number(b.actual_spend_usd ?? 0);
          return {
            id: b.id,
            nameEn: b.name_en,
            nameKm: b.name_km,
            periodType: b.period_type,
            periodYear: b.period_year,
            periodNumber: b.period_number,
            categoryId: b.category_id,
            categoryNameEn: cat?.name_en ?? null,
            categoryNameKm: cat?.name_km ?? null,
            totalBudgetUsd: total,
            reservedAmountUsd: reserved,
            actualSpendUsd: actual,
            availableBudgetUsd: computeBudgetAvailableUsd(total, actual, reserved),
            isActive: Boolean(b.is_active),
          };
        });

        res.json({ ok: true, budgets });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-budgets',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(purchaseBudgetCreateSchema, req.body);
        if (body.periodType === 'ANNUAL' && body.periodNumber !== 1) {
          throw new AppError('VALIDATION_FAILED', {
            details: { periodNumber: ['Annual budgets must use periodNumber = 1'] },
          });
        }
        if (body.periodType === 'QUARTERLY' && body.periodNumber > 4) {
          throw new AppError('VALIDATION_FAILED', {
            details: { periodNumber: ['Quarterly budgets must use periodNumber 1..4'] },
          });
        }

        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_budgets')
          .insert({
            name_en: body.nameEn,
            name_km: body.nameKm,
            period_type: body.periodType,
            period_year: body.periodYear,
            period_number: body.periodNumber,
            category_id: body.categoryId || null,
            total_budget_usd: round4(body.totalBudgetUsd),
            is_active: body.isActive,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_BUDGET_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, budget: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/purchase-budgets/:id',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(purchaseBudgetUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: before } = await adminClient.from('purchase_budgets').select('*').eq('id', id).maybeSingle();
        if (!before) throw new AppError('NOT_FOUND');

        if (
          body.totalBudgetUsd !== undefined &&
          body.totalBudgetUsd < Number(before.actual_spend_usd) + Number(before.reserved_amount_usd)
        ) {
          throw new AppError('BUDGET_EXCEEDED');
        }

        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.totalBudgetUsd !== undefined) patch.total_budget_usd = round4(body.totalBudgetUsd);
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { data, error } = await adminClient
          .from('purchase_budgets')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_BUDGET_UPDATED',
          module: 'purchasing',
          recordId: id,
          beforeValue: before,
          afterValue: data,
        });

        res.json({ ok: true, budget: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Cost Variance Rules
  // --------------------------------------------------------------------------
  router.get(
    '/cost-variance-rules',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('cost_variance_rules')
          .select('*')
          .order('priority', { ascending: true });
        if (error) throw mapPostgresError(error);

        const rules: CostVarianceRuleRecord[] = (data ?? []).map((r) => ({
          id: r.id,
          nameEn: r.name_en,
          nameKm: r.name_km,
          scopeType: r.scope_type,
          supplierId: r.supplier_id,
          categoryId: r.category_id,
          productId: r.product_id,
          pctThreshold: Number(r.pct_threshold),
          fixedUsdThreshold: Number(r.fixed_usd_threshold),
          priority: Number(r.priority),
          isDefault: Boolean(r.is_default),
          isActive: Boolean(r.is_active),
        }));

        res.json({ ok: true, rules });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/cost-variance-rules',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(costVarianceRuleCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('cost_variance_rules')
          .insert({
            name_en: body.nameEn,
            name_km: body.nameKm,
            scope_type: body.scopeType,
            supplier_id: body.supplierId || null,
            category_id: body.categoryId || null,
            product_id: body.productId || null,
            pct_threshold: body.pctThreshold,
            fixed_usd_threshold: body.fixedUsdThreshold,
            priority: body.priority,
            is_default: body.isDefault,
            is_active: body.isActive,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'COST_VARIANCE_RULE_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, rule: data });
      } catch (err) {
        next(err);
      }
    },
  );
}
