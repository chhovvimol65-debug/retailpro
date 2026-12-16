import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { assertOwnedOpenCashSession } from '@/src/lib/permissions/cash-session-guard';
import {
  canApproveCourierVariance,
  canConfirmCodReceived,
  canManageAllCodOrders,
} from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { fromUnits4, roundUsd, toUnits4 } from '@/src/lib/utils/currency';
import { convertTenderToUsd } from '@/src/lib/utils/finance';
import {
  buildCodReturnItemsAllocation,
  hasNoWaybillYetBadge,
  isAllowedCodStatusTransition,
  isCodOrderStuck,
} from '@/src/lib/utils/posTerminal';
import { computePosTotals, validateRoleDiscountCap } from '@/src/lib/utils/sales';
import {
  parseWithAppError,
  posCheckoutSchema,
  saleArchiveSchema,
  saleCodCollectSchema,
  saleCodNotReceivedSchema,
  saleCodReceivedSchema,
  saleCodReturnConfirmSchema,
  saleCodStatusUpdateSchema,
  saleNonFinancialUpdateSchema,
} from '@/src/lib/validation/schemas';
import {
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  assertNoActiveModeALock,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
} from '@/src/modules/inventory/shared';
import type { CodDeliveryStatus, CourierShipmentRecord, CurrencyCode, SaleStatus } from '@/src/types/domain';
import { mapCourierShipmentRow } from './shipments-routes';
import {
  isMissingCourierSchemaError,
  isMissingRecipientFbColumnError,
  mapAttachWaybillRpcError,
  resolveActiveFeeRuleForProvider,
  resolveValidatedSaleCodAmountKhr,
} from './shipments-shared';
import {
  isValidAwbForProviderPattern,
  validateWaybillTripleCheck,
} from '@/src/lib/utils/courierShipments';
import {
  canViewSaleCostSnapshot,
  nextDocNumber,
  PUBLIC_SALE_ITEM_COLUMNS,
  sanitizePostgrestSearchTerm,
  stripCostSnapshotFromSale,
  writeSalesAudit,
} from './routes-shared';

async function fetchActiveWaybillForSale(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  saleId: string,
): Promise<CourierShipmentRecord | null> {
  try {
    const { data, error } = await adminClient
      .from('courier_shipments')
      .select('*, shipping_providers(id, code, name_en, name_km)')
      .eq('sale_id', saleId)
      .neq('review_status', 'REJECTED')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return mapCourierShipmentRow(data as unknown as Record<string, unknown>);
  } catch {
    return null;
  }
}

export function registerSalesOrdersAndCodRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // 5. Sales Invoices, Checkout & Non-Financial Invoice Editing
  // --------------------------------------------------------------------------
  router.get(
    '/sales/couriers',
    requireAuthAndPermission('pos.access'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('shipping_providers')
          .select('id, code, name_en, name_km, phone, email, awb_pattern, notes, is_active')
          .eq('is_active', true)
          .order('name_en', { ascending: true });
        if (error) throw mapPostgresError(error);

        const couriers = (data ?? []).map((row) => ({
          id: row.id,
          code: row.code,
          nameEn: row.name_en,
          nameKm: row.name_km,
          phone: row.phone,
          email: row.email,
          awbPattern: row.awb_pattern ?? null,
          notes: row.notes,
          isActive: row.is_active,
        }));

        res.json({ ok: true, couriers });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/sales',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const searchTerm =
          typeof req.query.search === 'string'
            ? sanitizePostgrestSearchTerm(req.query.search)
            : '';
        const allowedStatuses = new Set<SaleStatus>([
          'COMPLETED',
          'PARTIAL_PAID',
          'UNPAID',
          'COD',
          'VOID_PENDING',
          'VOIDED',
        ]);
        const allowedDeliveryStatuses = new Set<CodDeliveryStatus>([
          'PENDING_DISPATCH',
          'IN_TRANSIT',
          'DELIVERED',
          'COLLECTED',
          'FAILED',
          'RETURNED',
        ]);
        const statusParam =
          typeof req.query.status === 'string' && req.query.status.trim()
            ? req.query.status.trim().toUpperCase()
            : '';
        const deliveryStatusParam =
          typeof req.query.deliveryStatus === 'string' && req.query.deliveryStatus.trim()
            ? req.query.deliveryStatus.trim().toUpperCase()
            : '';

        if (statusParam && !allowedStatuses.has(statusParam as SaleStatus)) {
          throw new AppError('VALIDATION_FAILED', {
            details: { status: ['Invalid sale status filter.'] },
          });
        }
        if (
          deliveryStatusParam &&
          !allowedDeliveryStatuses.has(deliveryStatusParam as CodDeliveryStatus)
        ) {
          throw new AppError('VALIDATION_FAILED', {
            details: { deliveryStatus: ['Invalid COD delivery status filter.'] },
          });
        }

        const codStuckDaysRaw =
          typeof req.query.codStuckDays === 'string' && req.query.codStuckDays.trim()
            ? req.query.codStuckDays.trim()
            : '';
        let codStuckDays: number | null = null;
        if (codStuckDaysRaw !== '') {
          const parsedDays = Number(codStuckDaysRaw);
          if (!Number.isInteger(parsedDays) || parsedDays < 0 || parsedDays > 3650) {
            throw new AppError('VALIDATION_FAILED', {
              details: { codStuckDays: ['codStuckDays must be an integer between 0 and 3650.'] },
            });
          }
          codStuckDays = parsedDays;
        }

        const includeArchived = req.query.includeArchived === 'true';
        const archivedOnly = req.query.archivedOnly === 'true';
        const saleCategoryParam =
          typeof req.query.saleCategory === 'string' && req.query.saleCategory.trim()
            ? req.query.saleCategory.trim().toUpperCase()
            : 'ALL';
        if (!['ALL', 'INSTANT', 'COD'].includes(saleCategoryParam)) {
          throw new AppError('VALIDATION_FAILED', {
            details: { saleCategory: ['saleCategory must be ALL, INSTANT, or COD.'] },
          });
        }

        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;

        const adminClient = createServerAdminSupabaseClient();
        const buildSalesQuery = (applyArchiveFilter: boolean, includeRecipientFbSearch = true) => {
          let q = adminClient
            .from('sales')
            .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`);

          if (applyArchiveFilter) {
            if (archivedOnly) {
              q = q.not('archived_at', 'is', null);
            } else if (!includeArchived) {
              q = q.is('archived_at', null);
            }
          }

          if (codStuckDays !== null) {
            q = q.eq('status', 'COD').in('delivery_status', ['FAILED', 'IN_TRANSIT']);
          } else {
            if (saleCategoryParam === 'INSTANT') {
              q = q.neq('status', 'COD').is('delivery_status', null);
            } else if (saleCategoryParam === 'COD') {
              if (typeof (q as { or?: unknown }).or === 'function') {
                q = q.or('status.eq.COD,delivery_status.not.is.null');
              } else {
                q = q.eq('status', 'COD');
              }
            }
            if (statusParam) {
              q = q.eq('status', statusParam);
            }
          }
          if (deliveryStatusParam) {
            q = q.eq('delivery_status', deliveryStatusParam);
          }
          if (searchTerm && typeof (q as { or?: unknown }).or === 'function') {
            const orFields = [
              `invoice_number.ilike.%${searchTerm}%`,
              `customer_name_snapshot.ilike.%${searchTerm}%`,
              `customer_phone_snapshot.ilike.%${searchTerm}%`,
              `customer_address_snapshot.ilike.%${searchTerm}%`,
              `courier_name.ilike.%${searchTerm}%`,
            ];
            if (includeRecipientFbSearch) {
              orFields.push(`recipient_fb_name_snapshot.ilike.%${searchTerm}%`);
            }
            q = q.or(orFields.join(','));
          }

          return q.order('created_at', { ascending: false }).limit(codStuckDays !== null ? 250 : 100);
        };

        const [initialSalesRes, { count: pendingCodCount }, { data: codAgingProbe }] =
          await Promise.all([
            buildSalesQuery(true, true),
            adminClient
              .from('sales')
              .select('id', { count: 'exact', head: true })
              .eq('status', 'COD'),
            adminClient
              .from('sales')
              .select('id, status, delivery_status, failed_at, updated_at, created_at')
              .eq('status', 'COD')
              .in('delivery_status', ['FAILED', 'IN_TRANSIT'])
              .limit(500),
          ]);

        let data = initialSalesRes.data;
        let error = initialSalesRes.error;
        if (error && isMissingRecipientFbColumnError(error)) {
          const fbFallbackRes = await buildSalesQuery(true, false);
          data = fbFallbackRes.data;
          error = fbFallbackRes.error;
        }
        if (
          error &&
          (error.code === '42703' ||
            error.code === 'PGRST204' ||
            error.message?.includes('archived_at'))
        ) {
          if (archivedOnly) {
            data = [];
            error = null;
          } else {
            const fallbackRes = await buildSalesQuery(false, false);
            data = fallbackRes.data;
            error = fallbackRes.error;
          }
        }
        if (error) throw mapPostgresError(error);

        const rawRows = Array.isArray(data) ? data : [];
        const filteredRows =
          codStuckDays !== null
            ? rawRows.filter(
                (row) =>
                  isCodOrderStuck(
                    row as {
                      status: string;
                      delivery_status?: string | null;
                      failed_at?: string | null;
                      updated_at?: string | null;
                      created_at?: string | null;
                    },
                    codStuckDays,
                  ).stuck,
              )
            : rawRows;

        const sales = filteredRows.map((row) =>
          stripCostSnapshotFromSale(row as Record<string, unknown>, canViewCost),
        );

        // Attach active courier waybill summary per sale (graceful if 0020 is not applied yet)
        const saleIds = sales
          .map((s) => (typeof s.id === 'string' ? s.id : ''))
          .filter(Boolean);
        const waybillBySaleId = new Map<string, CourierShipmentRecord>();
        if (saleIds.length > 0) {
          try {
            const { data: waybillRows, error: wbErr } = await adminClient
              .from('courier_shipments')
              .select('*, shipping_providers(id, code, name_en, name_km)')
              .in('sale_id', saleIds);
            if (!wbErr && Array.isArray(waybillRows)) {
              for (const wb of waybillRows) {
                const rawWb = wb as unknown as Record<string, unknown>;
                if (rawWb.review_status === 'REJECTED') continue;
                const mapped = mapCourierShipmentRow(rawWb);
                if (mapped.saleId) {
                  waybillBySaleId.set(mapped.saleId, mapped);
                }
              }
            }
          } catch {
            // Non-fatal enrichment when 0020 schema is pending
          }
        }

        const enrichedSales = sales.map((s) => {
          const idVal = typeof s.id === 'string' ? s.id : '';
          const activeWaybill = idVal ? waybillBySaleId.get(idVal) ?? null : null;
          return {
            ...s,
            active_waybill: activeWaybill,
            no_waybill_yet: hasNoWaybillYetBadge({
              status: typeof s.status === 'string' ? s.status : null,
              delivery_status:
                typeof s.delivery_status === 'string' ? s.delivery_status : null,
              active_waybill: activeWaybill,
            }),
          };
        });

        const probeRows = Array.isArray(codAgingProbe) ? codAgingProbe : [];
        const stuckThreshold = codStuckDays ?? 7;
        const stuckCodCount = probeRows.filter(
          (row) =>
            isCodOrderStuck(
              row as {
                status: string;
                delivery_status?: string | null;
                failed_at?: string | null;
                updated_at?: string | null;
                created_at?: string | null;
              },
              stuckThreshold,
            ).stuck,
        ).length;

        res.json({
          ok: true,
          sales: enrichedSales,
          pendingCodCount: pendingCodCount ?? 0,
          stuckCodCount,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/sales/:id',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('sales')
          .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
          .eq('id', id)
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError('NOT_FOUND');

        const activeWaybill = await fetchActiveWaybillForSale(adminClient, id);
        const safeSale = stripCostSnapshotFromSale(data as Record<string, unknown>, canViewCost);

        res.json({
          ok: true,
          sale: {
            ...safeSale,
            active_waybill: activeWaybill,
            no_waybill_yet: hasNoWaybillYetBadge({
              status: typeof safeSale.status === 'string' ? safeSale.status : null,
              delivery_status:
                typeof safeSale.delivery_status === 'string' ? safeSale.delivery_status : null,
              active_waybill: activeWaybill,
            }),
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sales/checkout',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(posCheckoutSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;
        const isCod = body.paymentMode === 'COD';

        const fetchSaleWithFallback = async (
          filterCol: 'id' | 'idempotency_key',
          filterVal: string,
        ) => {
          const fullRes = await adminClient
            .from('sales')
            .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
            .eq(filterCol, filterVal)
            .maybeSingle();
          if (
            fullRes.error &&
            (fullRes.error.code === 'PGRST200' ||
              fullRes.error.code === '42703' ||
              fullRes.error.message?.includes('shipping_providers'))
          ) {
            return adminClient
              .from('sales')
              .select(`*, sale_items(${itemSelect}), sale_payments(*)`)
              .eq(filterCol, filterVal)
              .maybeSingle();
          }
          return fullRes;
        };

        // Sort items deterministically by variantId (+ locationId) to prevent row-lock deadlocks (Point 10)
        const orderedItems = [...body.items].sort((a, b) => {
          const cmp = a.variantId.localeCompare(b.variantId);
          if (cmp !== 0) return cmp;
          return (a.locationId || '').localeCompare(b.locationId || '');
        });
        const variantIds = Array.from(new Set(orderedItems.map((it) => it.variantId)));
        const checkoutCashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        const hasCashTender = body.payments.some((p) => p.paymentMethod === 'CASH');

        const [
          ,
          { warehouseId, fxRateUsdToKhr },
          { data: existingSale, error: existingErr },
          { data: rolePolicy },
          cashSessionCheckErr,
          { data: variantRows, error: varErr },
        ] = await Promise.all([
          assertNoActiveModeALock(),
          getActiveStoreSettings(),
          fetchSaleWithFallback('idempotency_key', body.idempotencyKey),
          adminClient
            .from('role_discount_limits')
            .select('*')
            .eq('role_id', req.auth!.profile.roleId)
            .maybeSingle(),
          assertOwnedOpenCashSession({
            adminClient,
            cashSessionId: checkoutCashSessionId,
            actorUserId: req.auth!.profile.id,
            requireCashSession: hasCashTender,
          }).then(
            () => null,
            (err) => err as unknown,
          ),
          adminClient
            .from('product_variants')
            .select(
              'id, sku, is_active, current_wac_usd, products(id, is_active, retail_price_usd, retail_price_khr, wholesale_price_usd, wholesale_price_khr)',
            )
            .in('id', variantIds),
        ]);

        if (existingErr) throw mapPostgresError(existingErr);
        if (existingSale) {
          const replayWaybill =
            typeof existingSale.id === 'string'
              ? await fetchActiveWaybillForSale(adminClient, existingSale.id)
              : null;
          const safeReplay = stripCostSnapshotFromSale(
            existingSale as Record<string, unknown>,
            canViewCost,
          );
          res.json({
            ok: true,
            sale: {
              ...safeReplay,
              active_waybill: replayWaybill,
              no_waybill_yet: hasNoWaybillYetBadge({
                status: typeof safeReplay.status === 'string' ? safeReplay.status : null,
                delivery_status:
                  typeof safeReplay.delivery_status === 'string'
                    ? safeReplay.delivery_status
                    : null,
                active_waybill: replayWaybill,
              }),
            },
            idempotentReplay: true,
          });
          return;
        }

        const roleKey = req.auth!.profile.roleKey;
        const allowWholesale = Boolean(
          rolePolicy?.allow_wholesale_price ?? ['admin', 'manager'].includes(roleKey),
        );
        const allowCredit = Boolean(
          rolePolicy?.allow_credit_sale ?? ['admin', 'manager'].includes(roleKey),
        );

        if (body.priceType === 'WHOLESALE' && !allowWholesale) {
          throw new AppError('AUTH_FORBIDDEN', {
            message: 'Your role is not permitted to select wholesale pricing.',
          });
        }

        if (cashSessionCheckErr) {
          throw cashSessionCheckErr;
        }

        if (varErr) throw mapPostgresError(varErr);

        const variantMap = new Map((variantRows ?? []).map((v) => [v.id, v]));
        const calcInputs = orderedItems.map((line) => {
          const v = variantMap.get(line.variantId);
          const prod = v?.products as
            | {
                is_active?: boolean;
                retail_price_usd?: number;
                retail_price_khr?: number;
                wholesale_price_usd?: number;
                wholesale_price_khr?: number;
              }
            | null
            | undefined;
          if (!v || !v.is_active || !prod || !prod.is_active) {
            throw new AppError('VALIDATION_FAILED', {
              message: 'One or more selected variants or products are inactive or missing.',
            });
          }
          return {
            variantId: line.variantId,
            quantityPcs: line.quantityPcs,
            retailPriceUsd: Number(prod.retail_price_usd ?? 0),
            retailPriceKhr: Number(prod.retail_price_khr ?? 0),
            wholesalePriceUsd: Number(prod.wholesale_price_usd ?? 0),
            wholesalePriceKhr: Number(prod.wholesale_price_khr ?? 0),
            discountType: line.discountType ?? 'NONE',
            discountValue: line.discountValue ?? 0,
          };
        });

        const totals = computePosTotals({
          items: calcInputs,
          priceType: body.priceType,
          currencyCode: body.currencyCode as CurrencyCode,
          discountType: body.discountType,
          discountValue: body.discountValue,
          fxRateUsdToKhr,
        });

        // Validate discount permissions & role cap
        if (totals.discountUsd > 0) {
          if (!req.auth!.effectivePermissions.includes('pos.discount')) {
            throw new AppError('DISCOUNT_LIMIT_EXCEEDED');
          }
          const maxPct = Number(rolePolicy?.max_discount_pct ?? (roleKey === 'admin' ? 100 : 0));
          const maxUsd = Number(rolePolicy?.max_discount_usd ?? (roleKey === 'admin' ? 100000 : 0));
          const capCheck = validateRoleDiscountCap({
            subtotalUsd: totals.subtotalUsd,
            discountUsd: totals.discountUsd,
            maxDiscountPct: maxPct,
            maxDiscountUsd: maxUsd,
          });
          if (!capCheck.allowed) {
            throw new AppError('DISCOUNT_LIMIT_EXCEEDED');
          }
        }

        // Convert tender lines to USD using transaction-time FX snapshot via integer minor units
        const normalizedPayments = body.payments.map((p) => {
          const amountUsd =
            p.currencyCode === 'KHR'
              ? fromUnits4(toUnits4(p.amountOriginal / fxRateUsdToKhr))
              : fromUnits4(toUnits4(p.amountOriginal));
          return {
            paymentMethod: p.paymentMethod,
            currencyCode: p.currencyCode,
            amountOriginal: p.amountOriginal,
            amountUsd,
            referenceNo: p.referenceNo || '',
            notes: p.notes || '',
          };
        });

        const totalPaidUsdUnits = normalizedPayments.reduce(
          (sum, p) => sum + toUnits4(p.amountUsd),
          0,
        );
        const totalPaidUsd = fromUnits4(totalPaidUsdUnits);
        const unpaidUsd = fromUnits4(
          Math.max(0, toUnits4(totals.totalUsd) - totalPaidUsdUnits),
        );

        const shippingProviderId = body.shippingProviderId?.trim()
          ? body.shippingProviderId.trim()
          : null;
        let resolvedCourierName = body.courierName?.trim() || '';
        const recipientName = body.recipientName?.trim() || '';
        const recipientPhone = body.recipientPhone?.trim() || '';
        const recipientAddress = body.recipientAddress?.trim() || '';
        const recipientFbName = body.recipientFbName?.trim() || '';

        const inlineWaybill = isCod ? body.waybill : undefined;
        let inlineWaybillProvider: { id: string; code: string; name_en: string; awb_pattern?: string | null } | null = null;
        let inlineWaybillTripleCheck: ReturnType<typeof validateWaybillTripleCheck> | null = null;

        if (inlineWaybill) {
          const canManageWaybills =
            req.auth!.effectivePermissions.includes('cod.waybill.manage') ||
            req.auth!.effectivePermissions.includes('settings.manage');
          if (!canManageWaybills) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'Permission cod.waybill.manage is required to attach a waybill during COD checkout.',
                km: 'តម្រូវឱ្យមានសិទ្ធិ cod.waybill.manage ដើម្បីភ្ជាប់ប័ណ្ណដឹកជញ្ជូនពេលបញ្ចប់ការលក់ COD។',
              },
            });
          }

          inlineWaybillTripleCheck = validateWaybillTripleCheck({
            awbNumber: inlineWaybill.awbNumber,
            barcodeTopAwb: inlineWaybill.barcodeTopAwb,
            barcodeBottomAwb: inlineWaybill.barcodeBottomAwb,
          });
          if (!inlineWaybillTripleCheck.valid) {
            throw new AppError('WAYBILL_AWB_MISMATCH', {
              details: { awbNumber: [inlineWaybillTripleCheck.reason] },
            });
          }
          if (inlineWaybill.source === 'AI' && !inlineWaybill.extractionId?.trim()) {
            throw new AppError('VALIDATION_FAILED', {
              details: {
                extractionId: ['AI waybill attachment requires a valid extractionId.'],
              },
            });
          }
        }

        if (isCod) {
          const [providerRes, waybillProviderRes, custPhoneRes] = await Promise.all([
            shippingProviderId
              ? adminClient
                  .from('shipping_providers')
                  .select('id, code, name_en, awb_pattern, is_active')
                  .eq('id', shippingProviderId)
                  .eq('is_active', true)
                  .maybeSingle()
              : Promise.resolve({ data: null, error: null }),
            inlineWaybill && inlineWaybill.shippingProviderId !== shippingProviderId
              ? adminClient
                  .from('shipping_providers')
                  .select('id, code, name_en, awb_pattern, is_active')
                  .eq('id', inlineWaybill.shippingProviderId)
                  .eq('is_active', true)
                  .maybeSingle()
              : Promise.resolve({ data: null, error: null }),
            body.customerId && !recipientPhone
              ? adminClient
                  .from('customers')
                  .select('id, phone')
                  .eq('id', body.customerId)
                  .maybeSingle()
              : Promise.resolve({ data: null, error: null }),
          ]);

          if (shippingProviderId) {
            if (providerRes.error) throw mapPostgresError(providerRes.error);
            if (!providerRes.data) {
              throw new AppError('VALIDATION_FAILED', {
                messages: {
                  en: 'Selected shipping provider is inactive or not found.',
                  km: 'ក្រុមហ៊ុនដឹកជញ្ជូនដែលបានជ្រើសមិនសកម្ម ឬរកមិនឃើញទេ។',
                },
              });
            }
            if (!resolvedCourierName) {
              resolvedCourierName = providerRes.data.name_en;
            }
          }

          if (inlineWaybill) {
            if (waybillProviderRes.error) throw mapPostgresError(waybillProviderRes.error);
            const wbProv =
              inlineWaybill.shippingProviderId === shippingProviderId
                ? providerRes.data
                : waybillProviderRes.data;
            if (!wbProv) {
              throw new AppError('VALIDATION_FAILED', {
                messages: {
                  en: 'Selected waybill shipping provider is inactive or not found.',
                  km: 'ក្រុមហ៊ុនដឹកជញ្ជូនសម្រាប់ប័ណ្ណដឹកជញ្ជូនមិនសកម្ម ឬរកមិនឃើញទេ។',
                },
              });
            }
            inlineWaybillProvider = wbProv;
            const pattern = (wbProv as { awb_pattern?: string | null }).awb_pattern ?? null;
            if (
              inlineWaybillTripleCheck &&
              !isValidAwbForProviderPattern(inlineWaybillTripleCheck.normalizedAwb, pattern)
            ) {
              throw new AppError('VALIDATION_FAILED', {
                details: {
                  awbNumber: [
                    `AWB ${inlineWaybillTripleCheck.normalizedAwb} does not match configured format (${pattern}).`,
                  ],
                },
                messages: {
                  en: `AWB number ${inlineWaybillTripleCheck.normalizedAwb} does not match the configured format (${pattern}) for courier ${wbProv.code}.`,
                  km: `លេខបាកូដ AWB ${inlineWaybillTripleCheck.normalizedAwb} មិនត្រឹមត្រូវតាមទម្រង់កំណត់ (${pattern}) សម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូន ${wbProv.code} ទេ។`,
                },
              });
            }
          }

          if (!resolvedCourierName) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: 'Courier name or shipping provider is required for COD orders.',
                km: 'តម្រូវឱ្យជ្រើសរើសក្រុមហ៊ុនដឹកជញ្ជូន ឬបញ្ចូលឈ្មោះអ្នកដឹកសម្រាប់ COD។',
              },
            });
          }

          if (!body.customerId && (!recipientName || !recipientPhone)) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: 'Recipient name and phone number are required for walk-in COD orders.',
                km: 'តម្រូវឱ្យបញ្ចូលឈ្មោះ និងលេខទូរស័ព្ទអ្នកទទួលសម្រាប់ការបញ្ជាទិញ COD។',
              },
            });
          }

          if (body.customerId && !recipientPhone) {
            if (!custPhoneRes.data?.phone) {
              throw new AppError('VALIDATION_FAILED', {
                messages: {
                  en: 'Recipient phone number is required for COD orders.',
                  km: 'តម្រូវឱ្យមានលេខទូរស័ព្ទអ្នកទទួលសម្រាប់ការបញ្ជាទិញ COD។',
                },
              });
            }
          }
        } else {
          if (!body.customerId && unpaidUsd > 0.01) {
            throw new AppError('WALK_IN_CREDIT_FORBIDDEN');
          }
          if (body.customerId && unpaidUsd > 0.01 && !allowCredit) {
            throw new AppError('AUTH_FORBIDDEN', {
              message: 'Your role is not authorized to approve credit sales.',
            });
          }
        }

        const rpcItems = orderedItems.map((line, idx) => {
          const computed = totals.lines[idx];
          return {
            variantId: line.variantId,
            locationId: line.locationId || null,
            quantityPcs: line.quantityPcs,
            unitPriceUsd: computed?.unitPriceUsd ?? 0,
            unitPriceKhr: computed?.unitPriceKhr ?? 0,
          };
        });

        const baseCheckoutArgs: Record<string, unknown> = {
          p_idempotency_key: body.idempotencyKey,
          p_warehouse_id: warehouseId,
          p_cash_session_id: checkoutCashSessionId,
          p_customer_id: body.customerId || null,
          p_price_type: body.priceType,
          p_currency_code: body.currencyCode,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_discount_type: totals.itemDiscountUsd > 0 ? 'FIXED_AMOUNT' : body.discountType,
          p_discount_value: totals.itemDiscountUsd > 0 ? totals.discountUsd : body.discountValue,
          p_discount_usd: totals.discountUsd,
          p_subtotal_usd: totals.subtotalUsd,
          p_total_usd: totals.totalUsd,
          p_total_khr: totals.totalKhr,
          p_notes: body.notes || '',
          p_seller_id: req.auth!.profile.id,
          p_seller_name:
            req.auth!.profile.fullNameEn?.trim() ||
            req.auth!.profile.username ||
            'Staff',
          p_items: rpcItems,
          p_payments: normalizedPayments,
          ...(isCod
            ? {
                p_is_cod: true,
                p_courier_name: resolvedCourierName,
                p_shipping_provider_id: shippingProviderId,
                p_recipient_name: recipientName || null,
                p_recipient_phone: recipientPhone || null,
                p_recipient_address: recipientAddress || null,
                ...(recipientFbName ? { p_recipient_fb_name: recipientFbName } : {}),
              }
            : {}),
        };

        let { data: saleId, error: rpcErr } = await adminClient.rpc('confirm_pos_checkout', {
          p_invoice_number: null,
          ...baseCheckoutArgs,
        });

        // Graceful fallback if migration 0039 (26th arg p_recipient_fb_name) has not been applied yet
        if (rpcErr?.code === 'PGRST202' && isCod && 'p_recipient_fb_name' in baseCheckoutArgs) {
          const { p_recipient_fb_name: _ignoredFbArg, ...legacyArgs } = baseCheckoutArgs;
          const retry25 = await adminClient.rpc('confirm_pos_checkout', {
            p_invoice_number: null,
            ...legacyArgs,
          });
          saleId = retry25.data;
          rpcErr = retry25.error;
        }

        // Backward-compatible fallback if migration 0007 has not been applied yet
        if (rpcErr && rpcErr.code === '23502' && rpcErr.message?.includes('invoice_number')) {
          const fallbackInvoiceNumber = await nextDocNumber('SALES_INVOICE');
          const { p_recipient_fb_name: _ignoredFbArg, ...argsWithoutFb } = baseCheckoutArgs;
          const retry = await adminClient.rpc('confirm_pos_checkout', {
            p_invoice_number: fallbackInvoiceNumber,
            ...(recipientFbName ? baseCheckoutArgs : argsWithoutFb),
          });
          saleId = retry.data;
          rpcErr = retry.error;
        }

        if (rpcErr?.code === 'PGRST202' && isCod) {
          throw new AppError('CONFIG_MISSING', {
            messages: {
              en: 'COD database migrations (0012_cod_sale_status_enum.sql then 0013_cod_sales_tracking.sql) must be applied before creating COD orders.',
              km: 'សូមដំណើរការ Migration 0012_cod_sale_status_enum.sql រួចបន្តដោយ 0013_cod_sales_tracking.sql លើ Supabase ជាមុនសិន មុននឹងបង្កើតវិក្កយបត្រ COD។',
            },
          });
        }

        if (rpcErr) throw mapPostgresError(rpcErr);

        const initialFetch = await fetchSaleWithFallback('id', String(saleId));
        let createdSale = initialFetch.data;
        const saleFetchErr = initialFetch.error;
        if (saleFetchErr) throw mapPostgresError(saleFetchErr);
        if (!createdSale) {
          throw new AppError('NOT_FOUND', {
            messages: {
              en: 'Sale was created but could not be loaded. Please check Sales History.',
              km: 'ការលក់ត្រូវបានបង្កើត ប៉ុន្តែមិនអាចទាញយកទិន្នន័យបង្ហាញបានទេ។ សូមពិនិត្យក្នុងប្រវត្តិលក់។',
            },
          });
        }

        // Optional inline courier waybill attachment (never fail the committed sale on waybill conflict)
        let activeWaybill: CourierShipmentRecord | null = null;
        let waybillAttachError: string | null = null;
        if (
          isCod &&
          inlineWaybill &&
          inlineWaybillProvider &&
          inlineWaybillTripleCheck &&
          String(createdSale.status ?? '') === 'COD'
        ) {
          try {
            const actorId = req.auth!.profile.id;
            const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
            const canApproveReview = canApproveCourierVariance(req.auth!.effectivePermissions);
            const [storeSettings, feeRule] = await Promise.all([
              getActiveStoreSettings(),
              resolveActiveFeeRuleForProvider(inlineWaybill.shippingProviderId),
            ]);

            const codResolution = resolveValidatedSaleCodAmountKhr({
              saleRow: createdSale as unknown as Record<string, unknown>,
              defaultFxRate: storeSettings.fxRateUsdToKhr,
              toleranceKhr: feeRule.toleranceKhr ?? 100,
              clientCodAmountKhr: inlineWaybill.codAmountKhr,
              canManageAll,
              overrideReason: null,
            });
            const effectiveFx =
              Number(createdSale.fx_rate_snapshot ?? 0) > 0
                ? Number(createdSale.fx_rate_snapshot)
                : storeSettings.fxRateUsdToKhr;
            const codAmountUsd =
              codResolution.codAmountKhr > 0 && effectiveFx > 0
                ? fromUnits4(toUnits4(codResolution.codAmountKhr / effectiveFx))
                : 0;
            const shipDate = inlineWaybill.shipDate || new Date().toISOString().slice(0, 10);
            const hasBarcodes = Boolean(
              inlineWaybillTripleCheck.normalizedTop ||
                inlineWaybillTripleCheck.normalizedBottom,
            );
            const reviewStatus =
              inlineWaybill.source === 'MANUAL'
                ? 'LINKED'
                : hasBarcodes && inlineWaybillTripleCheck.tripleCheckPassed
                  ? 'LINKED'
                  : 'NEEDS_RESCAN';

            const canAutoTransit = Boolean(
              storeSettings.autoTransitOnWaybillAttach &&
                String(createdSale.delivery_status ?? '') === 'PENDING_DISPATCH' &&
                isAllowedCodStatusTransition(
                  String(createdSale.status ?? ''),
                  createdSale.delivery_status ? String(createdSale.delivery_status) : null,
                  'IN_TRANSIT',
                ),
            );

            const rpcPayload: Record<string, unknown> = {
              ship_date: shipDate,
              recipient_name_waybill:
                (createdSale.customer_name_snapshot
                  ? String(createdSale.customer_name_snapshot)
                  : recipientName) || null,
              recipient_phone_waybill:
                (createdSale.customer_phone_snapshot
                  ? String(createdSale.customer_phone_snapshot)
                  : recipientPhone) || null,
              recipient_address_waybill:
                (createdSale.customer_address_snapshot
                  ? String(createdSale.customer_address_snapshot)
                  : recipientAddress) || null,
              recipient_fb_name: recipientFbName || null,
              shipping_fee_payment_type: 'PP_CASH',
              delivery_fee_khr: Math.round(inlineWaybill.deliveryFeeKhr ?? 0),
              cod_amount_khr: codResolution.codAmountKhr,
              cod_amount_usd: codAmountUsd,
              retailpro_fx_rate_snapshot: effectiveFx,
              source: inlineWaybill.source,
              barcode_top_awb: inlineWaybillTripleCheck.normalizedTop,
              barcode_bottom_awb: inlineWaybillTripleCheck.normalizedBottom,
              triple_check_passed: inlineWaybillTripleCheck.tripleCheckPassed,
              review_status: reviewStatus,
              waybill_image_file_id: inlineWaybill.waybillImageFileId?.trim() || null,
              notes: inlineWaybill.notes?.trim() || null,
              can_auto_transit: canAutoTransit,
            };

            const { error: wbRpcErr } = await adminClient.rpc(
              'attach_courier_waybill_atomic',
              {
                p_shipment_id: null,
                p_shipping_provider_id: inlineWaybill.shippingProviderId,
                p_sale_id: String(saleId),
                p_update_sale_id: true,
                p_awb_number: inlineWaybillTripleCheck.normalizedAwb,
                p_payload: rpcPayload,
                p_actor_user_id: actorId,
                p_can_manage_all: canManageAll,
                p_default_fx_rate: storeSettings.fxRateUsdToKhr,
                p_override_cod_reason: null,
                p_can_approve_review: canApproveReview,
                p_extraction_id:
                  inlineWaybill.source === 'AI'
                    ? inlineWaybill.extractionId?.trim() || null
                    : null,
              },
            );

            if (wbRpcErr) {
              const mappedErr = mapAttachWaybillRpcError(
                wbRpcErr,
                inlineWaybillTripleCheck.normalizedAwb,
              );
              waybillAttachError =
                (req.auth?.profile.preferredLocale === 'en'
                  ? mappedErr.messages?.en
                  : mappedErr.messages?.km) ?? mappedErr.message;
            } else {
              activeWaybill = await fetchActiveWaybillForSale(adminClient, String(saleId));
              const refreshed = await fetchSaleWithFallback('id', String(saleId));
              if (!refreshed.error && refreshed.data) {
                createdSale = refreshed.data;
              }
            }
          } catch (wbErr) {
            if (wbErr instanceof AppError) {
              waybillAttachError =
                (req.auth?.profile.preferredLocale === 'en'
                  ? wbErr.messages?.en
                  : wbErr.messages?.km) ?? wbErr.message;
            } else if (wbErr instanceof Error) {
              waybillAttachError = wbErr.message;
            } else {
              waybillAttachError = 'Could not attach delivery waybill automatically.';
            }
          }
        }

        void writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: isCod ? 'SALE_COD_CREATED' : 'SALE_COMPLETED',
          module: 'sales',
          recordId: String(saleId),
          afterValue: {
            invoiceNumber: createdSale?.invoice_number ?? null,
            paymentMode: body.paymentMode,
            courierName: isCod ? resolvedCourierName : null,
            recipientFbName: isCod ? recipientFbName || null : null,
            awbNumber: activeWaybill?.awbNumber ?? null,
            waybillAttachError,
            deliveryStatus: createdSale?.delivery_status ?? null,
            totalUsd: roundUsd(totals.totalUsd),
            paidUsd: totalPaidUsd,
            outstandingUsd: unpaidUsd,
          },
        }).catch(() => undefined);

        const safeCreated = createdSale
          ? stripCostSnapshotFromSale(createdSale as Record<string, unknown>, canViewCost)
          : null;

        res.status(201).json({
          ok: true,
          ...(waybillAttachError ? { waybillAttachError } : {}),
          sale: safeCreated
            ? {
                ...safeCreated,
                active_waybill: activeWaybill,
                no_waybill_yet: hasNoWaybillYetBadge({
                  status:
                    typeof safeCreated.status === 'string'
                      ? safeCreated.status
                      : isCod
                        ? 'COD'
                        : null,
                  delivery_status:
                    typeof safeCreated.delivery_status === 'string'
                      ? safeCreated.delivery_status
                      : isCod
                        ? 'PENDING_DISPATCH'
                        : null,
                  active_waybill: activeWaybill,
                }),
              }
            : createdSale,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/sales/:id/cod-status',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(saleCodStatusUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: beforeSale, error: exErr } = await adminClient
          .from('sales')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!beforeSale) throw new AppError('NOT_FOUND');

        const actorId = req.auth!.profile.id;
        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
        const isOwner = Boolean(beforeSale.seller_id && beforeSale.seller_id === actorId);
        if (!isOwner && !canManageAll) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'You may only update COD delivery status for your own invoices.',
              km: 'អ្នកអាចកែប្រែស្ថានភាពដឹកជញ្ជូន COD បានតែវិក្កយបត្រដែលអ្នកបានបង្កើតប៉ុណ្ណោះ។',
            },
          });
        }

        // Idempotent replay when COD invoice is already marked RETURNED
        if (beforeSale.delivery_status === 'RETURNED' && body.deliveryStatus === 'RETURNED') {
          const { data: existingReturn } = await adminClient
            .from('sales_returns')
            .select('id, inspection_status')
            .eq('sale_id', id)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

          res.json({
            ok: true,
            idempotentReplay: true,
            autoRestockReturnId: existingReturn?.id ? String(existingReturn.id) : null,
            inspectionStatus:
              (existingReturn as { inspection_status?: string } | null)?.inspection_status ??
              'PENDING_INSPECTION',
            sale: stripCostSnapshotFromSale(beforeSale as Record<string, unknown>, canViewCost),
          });
          return;
        }

        if (
          !isAllowedCodStatusTransition(
            beforeSale.status,
            beforeSale.delivery_status,
            body.deliveryStatus,
          )
        ) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'This invoice cannot update COD delivery status in its current state.',
              km: 'វិក្កយបត្រនេះមិនអាចកែប្រែស្ថានភាពដឹកជញ្ជូន COD ក្នុងស្ថានភាពបច្ចុប្បន្នបានទេ។',
            },
          });
        }

        if (body.deliveryStatus === 'IN_TRANSIT' || body.deliveryStatus === 'DELIVERED') {
          const storeSettings = await getActiveStoreSettings();
          if (storeSettings.codRequireWaybillBeforeDispatch) {
            const { data: activeWaybillRow, error: wbCheckErr } = await adminClient
              .from('courier_shipments')
              .select('id, awb_number, review_status')
              .eq('sale_id', id)
              .neq('review_status', 'REJECTED')
              .limit(1)
              .maybeSingle();

            if (wbCheckErr && !isMissingCourierSchemaError(wbCheckErr)) {
              throw mapPostgresError(wbCheckErr);
            }

            const hasActiveWaybill = Boolean(
              activeWaybillRow && activeWaybillRow.review_status !== 'REJECTED',
            );

            if (!hasActiveWaybill && !isMissingCourierSchemaError(wbCheckErr)) {
              const overrideReason = body.overrideNoWaybillReason?.trim() || '';
              const hasOverridePermission =
                canConfirmCodReceived(req.auth!.effectivePermissions) ||
                canApproveCourierVariance(req.auth!.effectivePermissions);

              if (!overrideReason) {
                throw new AppError('VALIDATION_FAILED', {
                  details: {
                    deliveryStatus: [
                      'An active courier waybill is required before moving this COD order to IN_TRANSIT or DELIVERED.',
                    ],
                  },
                  messages: {
                    en: 'Please upload or attach a courier waybill before marking this COD order as In Transit or Delivered.',
                    km: 'សូមផ្ទុកឡើង ឬភ្ជាប់ប័ណ្ណដឹកជញ្ជូនជាមុនសិន មុននឹងប្តូរស្ថានភាព COD ទៅកំពុងដឹកជញ្ជូន ឬបានដឹកដល់។',
                  },
                });
              }

              if (!hasOverridePermission) {
                throw new AppError('AUTH_FORBIDDEN', {
                  messages: {
                    en: 'Manager or Admin approval permission is required to dispatch a COD order without a waybill.',
                    km: 'តម្រូវឱ្យមានសិទ្ធិអនុម័តពីអ្នកគ្រប់គ្រង ឬ Admin ដើម្បីដឹកជញ្ជូន COD ដោយគ្មានប័ណ្ណដឹកជញ្ជូន។',
                  },
                });
              }

              await writeSalesAudit({
                actorUserId: actorId,
                actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
                event: 'COD_DISPATCH_NO_WAYBILL_OVERRIDE',
                module: 'sales',
                recordId: id,
                beforeValue: {
                  delivery_status: beforeSale.delivery_status,
                  hasActiveWaybill: false,
                },
                afterValue: {
                  targetDeliveryStatus: body.deliveryStatus,
                  overrideReason,
                },
              });
            }
          }
        }

        const nextShippingProviderId =
          body.shippingProviderId === undefined
            ? beforeSale.shipping_provider_id
            : body.shippingProviderId?.trim() || null;

        let nextCourierName =
          body.courierName !== undefined ? body.courierName.trim() : beforeSale.courier_name ?? '';

        if (nextShippingProviderId) {
          const { data: providerRow, error: provErr } = await adminClient
            .from('shipping_providers')
            .select('id, name_en, is_active')
            .eq('id', nextShippingProviderId)
            .eq('is_active', true)
            .maybeSingle();
          if (provErr) throw mapPostgresError(provErr);
          if (!providerRow) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: 'Selected shipping provider is inactive or not found.',
                km: 'ក្រុមហ៊ុនដឹកជញ្ជូនដែលបានជ្រើសមិនសកម្ម ឬរកមិនឃើញទេ។',
              },
            });
          }
          if (!nextCourierName) {
            nextCourierName = providerRow.name_en;
          }
        }

        // FAILED delivery policy:
        // Marking deliveryStatus = FAILED records a failed delivery attempt flag only.
        // Stock remains checked out and COD receivable remains open until re-dispatched or marked RETURNED.
        let autoRestockReturnId: string | null = null;
        let inspectionStatus: string | null = null;
        if (body.deliveryStatus === 'RETURNED') {
          await assertNoActiveModeALock();
          const { data: saleItemsRows, error: itemsErr } = await adminClient
            .from('sale_items')
            .select('id, quantity_pcs, returned_qty_pcs, unit_price_usd_snapshot')
            .eq('sale_id', id);
          if (itemsErr) throw mapPostgresError(itemsErr);

          const paidUsd = Number(beforeSale.paid_usd ?? 0);
          const outstandingUsd = Number(beforeSale.outstanding_usd ?? 0);
          const returnItems = buildCodReturnItemsAllocation(
            (saleItemsRows ?? []) as Array<{
              id: string;
              quantity_pcs: number;
              returned_qty_pcs: number;
              unit_price_usd_snapshot: number;
            }>,
            outstandingUsd,
          );

          if (returnItems.length > 0) {
            if (paidUsd > 0.001) {
              throw new AppError('VALIDATION_FAILED', {
                messages: {
                  en: 'This COD order already has recorded payments. Use Sales Return (with cash session) or Void instead.',
                  km: 'វិក្កយបត្រ COD នេះមានការទូទាត់រួចហើយ។ សូមប្រើ Sales Return ឬ Void ដើម្បីកែតម្រូវសាច់ប្រាក់ និងស្តុក។',
                },
              });
            }

            const { fxRateUsdToKhr } = await getActiveStoreSettings();
            const returnReason =
              body.notes?.trim() || 'COD delivery returned pending warehouse inspection';
            const baseReturnArgs = {
              p_sale_id: id,
              p_cash_session_id: null,
              p_reason: returnReason,
              p_fx_rate_snapshot: fxRateUsdToKhr,
              p_items: returnItems,
              p_actor_user_id: actorId,
            };

            let { data: returnId, error: retErr } = await adminClient.rpc(
              'create_cod_pending_return_atomic',
              {
                p_return_number: null,
                ...baseReturnArgs,
              },
            );

            if (retErr && retErr.code === '23502' && retErr.message?.includes('return_number')) {
              const fallbackReturnNumber = await nextDocNumber('SALES_RETURN');
              const retry = await adminClient.rpc('create_cod_pending_return_atomic', {
                p_return_number: fallbackReturnNumber,
                ...baseReturnArgs,
              });
              returnId = retry.data;
              retErr = retry.error;
            }

            if (retErr) throw mapPostgresError(retErr);
            autoRestockReturnId = returnId ? String(returnId) : null;
            inspectionStatus = 'PENDING_INSPECTION';

            await writeSalesAudit({
              actorUserId: actorId,
              actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
              event: 'COD_RETURN_REQUESTED',
              module: 'sales',
              recordId: id,
              beforeValue: {
                delivery_status: beforeSale.delivery_status,
                outstanding_usd: beforeSale.outstanding_usd,
              },
              afterValue: {
                delivery_status: 'RETURNED',
                salesReturnId: autoRestockReturnId,
                stockCondition: 'RETURN_PENDING',
                inspectionStatus: 'PENDING_INSPECTION',
                outstanding_usd: beforeSale.outstanding_usd,
              },
            });
          }
        }

        const nowIso = new Date().toISOString();
        const updatePayload: Record<string, unknown> = {
          delivery_status: body.deliveryStatus,
          shipping_provider_id: nextShippingProviderId,
          courier_name: nextCourierName || null,
          updated_at: nowIso,
        };
        if (body.deliveryStatus === 'FAILED') {
          updatePayload.failed_at =
            beforeSale.delivery_status === 'FAILED' && beforeSale.failed_at
              ? beforeSale.failed_at
              : nowIso;
        } else if (
          body.deliveryStatus === 'PENDING_DISPATCH' ||
          body.deliveryStatus === 'IN_TRANSIT' ||
          body.deliveryStatus === 'DELIVERED'
        ) {
          updatePayload.failed_at = null;
        }
        if (body.recipientPhone !== undefined) {
          updatePayload.customer_phone_snapshot = body.recipientPhone.trim() || null;
        }
        if (body.recipientAddress !== undefined) {
          updatePayload.customer_address_snapshot = body.recipientAddress.trim() || null;
        }
        if (body.notes !== undefined) {
          updatePayload.notes = body.notes.trim() || null;
        }

        const { error: upErr } = await adminClient
          .from('sales')
          .update(updatePayload)
          .eq('id', id);
        if (upErr) throw mapPostgresError(upErr);

        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;

        const { data: afterSale } = await adminClient
          .from('sales')
          .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
          .eq('id', id)
          .single();

        await writeSalesAudit({
          actorUserId: actorId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'SALE_COD_STATUS_UPDATED',
          module: 'sales',
          recordId: id,
          beforeValue: {
            status: beforeSale.status,
            delivery_status: beforeSale.delivery_status,
            failed_at: beforeSale.failed_at ?? null,
            outstanding_usd: beforeSale.outstanding_usd,
            courier_name: beforeSale.courier_name,
            shipping_provider_id: beforeSale.shipping_provider_id,
          },
          afterValue: {
            status: afterSale?.status ?? beforeSale.status,
            delivery_status: afterSale?.delivery_status ?? body.deliveryStatus,
            failed_at: afterSale?.failed_at ?? (updatePayload.failed_at ?? null),
            outstanding_usd: afterSale?.outstanding_usd ?? beforeSale.outstanding_usd,
            courier_name: afterSale?.courier_name ?? nextCourierName,
            shipping_provider_id: afterSale?.shipping_provider_id ?? nextShippingProviderId,
            autoRestockReturnId,
            inspectionStatus,
          },
        });

        res.json({
          ok: true,
          autoRestockReturnId,
          inspectionStatus,
          sale: afterSale
            ? stripCostSnapshotFromSale(afterSale as Record<string, unknown>, canViewCost)
            : afterSale,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sales/:id/cod-return/confirm',
    requireAuthAndPermission(['inventory.adjust', 'inventory.approve']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(saleCodReturnConfirmSchema, req.body);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();

        const { data: sale, error: saleErr } = await adminClient
          .from('sales')
          .select('id, invoice_number, seller_id, status, delivery_status, outstanding_usd')
          .eq('id', id)
          .maybeSingle();
        if (saleErr) throw mapPostgresError(saleErr);
        if (!sale) throw new AppError('NOT_FOUND');

        const actorId = req.auth!.profile.id;
        const isAdmin = req.auth!.profile.roleKey === 'admin';
        if (sale.seller_id && sale.seller_id === actorId && !isAdmin) {
          throw new AppError('SELF_APPROVAL_FORBIDDEN', {
            messages: {
              en: 'The invoice seller cannot confirm their own COD return inspection unless they are an active Admin.',
              km: 'អ្នកលក់ដែលបានបង្កើតវិក្កយបត្រមិនអាចបញ្ជាក់ការត្រួតពិនិត្យទំនិញ COD ត្រឡប់របស់ខ្លួនឯងបានទេ លើកលែងតែជា Admin សកម្ម។',
            },
          });
        }

        const { data: rpcRaw, error: rpcErr } = await adminClient.rpc(
          'confirm_cod_return_atomic',
          {
            p_sale_id: id,
            p_target_condition: body.targetCondition,
            p_notes: body.notes?.trim() || '',
            p_actor_user_id: actorId,
          },
        );
        if (rpcErr) throw mapPostgresError(rpcErr);

        const rpcRow = (Array.isArray(rpcRaw) ? rpcRaw[0] : rpcRaw) as {
          return_id?: string;
          sales_return_id?: string;
          target_condition?: string;
          debt_cleared_usd?: number;
          idempotent_replay?: boolean;
        } | null;

        const resolvedReturnId = rpcRow?.return_id ?? rpcRow?.sales_return_id ?? null;
        const idempotentReplay = Boolean(rpcRow?.idempotent_replay);
        if (!idempotentReplay) {
          await writeSalesAudit({
            actorUserId: actorId,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            event: 'COD_RETURN_CONFIRMED',
            module: 'sales',
            recordId: id,
            beforeValue: {
              delivery_status: sale.delivery_status,
              outstanding_usd: sale.outstanding_usd,
              stockCondition: 'RETURN_PENDING',
            },
            afterValue: {
              salesReturnId: resolvedReturnId,
              targetCondition: rpcRow?.target_condition ?? body.targetCondition,
              debtClearedUsd: Number(rpcRow?.debt_cleared_usd ?? 0),
              notes: body.notes?.trim() || null,
            },
          });
        }

        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;
        const { data: afterSale } = await adminClient
          .from('sales')
          .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
          .eq('id', id)
          .maybeSingle();

        res.json({
          ok: true,
          idempotentReplay,
          salesReturnId: resolvedReturnId,
          targetCondition: rpcRow?.target_condition ?? body.targetCondition,
          debtClearedUsd: Number(rpcRow?.debt_cleared_usd ?? 0),
          sale: afterSale
            ? stripCostSnapshotFromSale(afterSale as Record<string, unknown>, canViewCost)
            : afterSale,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sales/:id/cod-collect',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const saleId = requireUuid(req.params.id);
        const body = parseWithAppError(saleCodCollectSchema, req.body);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();
        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;

        // Idempotent replay check
        const { data: existingPayment } = await adminClient
          .from('payments')
          .select('id, payment_number')
          .eq('idempotency_key', body.idempotencyKey)
          .maybeSingle();

        if (existingPayment) {
          const { data: existingSale } = await adminClient
            .from('sales')
            .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
            .eq('id', saleId)
            .maybeSingle();
          res.json({
            ok: true,
            paymentId: existingPayment.id,
            paymentNumber: existingPayment.payment_number,
            idempotentReplay: true,
            sale: existingSale
              ? stripCostSnapshotFromSale(existingSale as Record<string, unknown>, canViewCost)
              : null,
          });
          return;
        }

        const { data: sale, error: saleErr } = await adminClient
          .from('sales')
          .select('*')
          .eq('id', saleId)
          .maybeSingle();
        if (saleErr) throw mapPostgresError(saleErr);
        if (!sale) throw new AppError('NOT_FOUND');

        if (sale.status !== 'COD' || Number(sale.outstanding_usd ?? 0) <= 0.001) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Only pending COD invoices with a remaining balance can be collected.',
              km: 'អាចប្រមូលប្រាក់បានតែវិក្កយបត្រ COD ដែលមានទឹកប្រាក់នៅជំពាក់ប៉ុណ្ណោះ។',
            },
          });
        }

        if (sale.delivery_status === 'FAILED' || sale.delivery_status === 'RETURNED') {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en:
                sale.delivery_status === 'FAILED'
                  ? 'Cannot collect COD while delivery status is FAILED. Re-dispatch to IN_TRANSIT or DELIVERED first.'
                  : 'Cannot collect COD for a RETURNED order.',
              km:
                sale.delivery_status === 'FAILED'
                  ? 'មិនអាចប្រមូលប្រាក់ COD ពេលស្ថានភាពដឹកជញ្ជូនជា FAILED ទេ។ សូមប្តូរទៅ IN_TRANSIT ឬ DELIVERED ជាមុនសិន។'
                  : 'មិនអាចប្រមូលប្រាក់សម្រាប់ការបញ្ជាទិញ COD ដែលបាន RETURNED ទេ។',
            },
          });
        }

        const { data: activeWaybill, error: wbErr } = await adminClient
          .from('courier_shipments')
          .select('id, awb_number, review_status')
          .eq('sale_id', saleId)
          .neq('review_status', 'REJECTED')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (wbErr && !isMissingCourierSchemaError(wbErr)) {
          throw mapPostgresError(wbErr);
        }
        if (activeWaybill) {
          throw new AppError('VALIDATION_FAILED', {
            details: {
              saleId: [
                `Order has active courier waybill ${activeWaybill.awb_number}; use /api/sales/${saleId}/cod-received instead of cash-session COD collect.`,
              ],
            },
            messages: {
              en: `COD order has active courier waybill (${activeWaybill.awb_number}). Confirm via Recipient Received (/cod-received) instead of cash-register COD collect, or reject the waybill first.`,
              km: `វិក្កយបត្រ COD នេះមានប័ណ្ណដឹកជញ្ជូនភ្ជាប់រួច (${activeWaybill.awb_number})។ សូមបញ្ជាក់តាមប៊ូតុង «អ្នកទទួលបានទទួល» ជំនួសឱ្យការកត់ចូលប្រអប់ប្រាក់សាច់ ឬបោះបង់ប័ណ្ណដឹកជញ្ជូនជាមុនសិន។`,
            },
          });
        }

        const { data: methodRow, error: methErr } = await adminClient
          .from('payment_methods')
          .select('id, code, affects_cash_session, is_active')
          .eq('id', body.paymentMethodId)
          .eq('is_active', true)
          .maybeSingle();
        if (methErr) throw mapPostgresError(methErr);
        if (!methodRow) {
          throw new AppError('VALIDATION_FAILED', {
            details: { paymentMethodId: ['Invalid or inactive payment method selected.'] },
          });
        }

        const cashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId,
          actorUserId: req.auth!.profile.id,
          requireCashSession: Boolean(methodRow.affects_cash_session),
        });

        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const converted = convertTenderToUsd(
          {
            currencyCode: body.currencyCode as CurrencyCode,
            amountOriginal: body.amountOriginal,
          },
          fxRateUsdToKhr,
        );

        const remainingUnits = toUnits4(Number(sale.outstanding_usd ?? 0));
        const remainingUsd = fromUnits4(remainingUnits);
        const convertedUsdUnits = toUnits4(converted.amountUsd);
        if (convertedUsdUnits > remainingUnits + 100) {
          throw new AppError('OVERPAYMENT_FORBIDDEN', {
            messages: {
              en: 'Collected COD amount cannot exceed the remaining balance due.',
              km: 'ចំនួនប្រាក់ប្រមូល COD មិនអាចលើសពីទឹកប្រាក់នៅសល់ត្រូវបង់ទេ។',
            },
          });
        }

        const allocatedUsd = fromUnits4(Math.min(convertedUsdUnits, remainingUnits));
        const paymentNumber = await nextDocNumber('CUSTOMER_PAYMENT');
        const paymentDate = (body.paymentDate || new Date().toISOString()).slice(0, 10);
        const noteText =
          body.notes?.trim() || `COD collection for ${sale.invoice_number}`;

        const { data: paymentId, error: payErr } = await adminClient.rpc(
          'create_unified_payment_atomic',
          {
            p_payment_number: paymentNumber,
            p_idempotency_key: body.idempotencyKey,
            p_payment_direction: 'INBOUND',
            p_payment_scope: 'CUSTOMER_RECEIPT',
            p_customer_id: sale.customer_id || null,
            p_supplier_id: null,
            p_cash_session_id: cashSessionId,
            p_payment_date: paymentDate,
            p_currency_code: body.currencyCode,
            p_fx_rate_snapshot: fxRateUsdToKhr,
            p_notes: noteText,
            p_tenders: [
              {
                paymentMethodId: methodRow.id,
                currencyCode: converted.currencyCode,
                amountOriginal: converted.amountOriginal,
                amountUsd: converted.amountUsd,
                referenceNo: body.referenceNo?.trim() || '',
                notes: noteText,
              },
            ],
            p_allocations: [
              {
                saleId: sale.id,
                allocatedUsd,
              },
            ],
            p_actor_user_id: req.auth!.profile.id,
          },
        );
        if (payErr) throw mapPostgresError(payErr);

        const { data: updatedSale } = await adminClient
          .from('sales')
          .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
          .eq('id', saleId)
          .maybeSingle();

        if (updatedSale?.status === 'COMPLETED') {
          try {
            await adminClient
              .from('courier_shipments')
              .update({ payout_date: paymentDate, updated_at: new Date().toISOString() })
              .eq('sale_id', saleId)
              .neq('review_status', 'REJECTED')
              .neq('reconciliation_status', 'SETTLED')
              .is('payout_batch_id', null)
              .is('payout_date', null);
          } catch {
            // Non-fatal: payout_date enrichment only; payment ledger & sale status are already committed
          }
        }

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'PAYMENT',
          module: 'sales',
          recordId: saleId,
          beforeValue: {
            status: sale.status,
            delivery_status: sale.delivery_status,
            outstanding_usd: remainingUsd,
          },
          afterValue: {
            paymentId,
            paymentNumber,
            paymentMethodCode: methodRow.code,
            collectedUsd: allocatedUsd,
            cashSessionId,
            status: updatedSale?.status ?? null,
            delivery_status: updatedSale?.delivery_status ?? null,
          },
        });

        res.status(201).json({
          ok: true,
          paymentId,
          paymentNumber,
          sale: updatedSale
            ? stripCostSnapshotFromSale(updatedSale as Record<string, unknown>, canViewCost)
            : null,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 5b. Simplified COD Parcel Manager Confirmation: Recipient Received / Not Received
  // --------------------------------------------------------------------------
  router.post(
    '/sales/:id/cod-received',
    requireAuthAndPermission('cod.received.confirm'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const saleId = requireUuid(req.params.id);
        const body = parseWithAppError(saleCodReceivedSchema, req.body);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();
        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;

        const { data: existingPayment } = await adminClient
          .from('payments')
          .select('id, payment_number')
          .eq('idempotency_key', body.idempotencyKey)
          .maybeSingle();

        if (existingPayment) {
          const { data: existingSale } = await adminClient
            .from('sales')
            .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
            .eq('id', saleId)
            .maybeSingle();
          res.json({
            ok: true,
            paymentId: existingPayment.id,
            paymentNumber: existingPayment.payment_number,
            paymentMethodCode: 'COD_VIA_COURIER',
            idempotentReplay: true,
            sale: existingSale
              ? stripCostSnapshotFromSale(existingSale as Record<string, unknown>, canViewCost)
              : null,
          });
          return;
        }

        const { data: sale, error: saleErr } = await adminClient
          .from('sales')
          .select('*')
          .eq('id', saleId)
          .maybeSingle();
        if (saleErr) throw mapPostgresError(saleErr);
        if (!sale) throw new AppError('NOT_FOUND');

        if (
          sale.status === 'COMPLETED' &&
          sale.delivery_status === 'COLLECTED' &&
          Number(sale.outstanding_usd ?? 0) <= 0.001
        ) {
          const { data: fullSale } = await adminClient
            .from('sales')
            .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
            .eq('id', saleId)
            .maybeSingle();
          res.json({
            ok: true,
            paymentId: null,
            paymentNumber: null,
            paymentMethodCode: 'COD_VIA_COURIER',
            idempotentReplay: true,
            sale: fullSale
              ? stripCostSnapshotFromSale(fullSale as Record<string, unknown>, canViewCost)
              : null,
          });
          return;
        }

        if (sale.status !== 'COD' || Number(sale.outstanding_usd ?? 0) <= 0.001) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Only open COD orders with a remaining balance can be confirmed as Recipient Received.',
              km: 'អាចបញ្ជាក់ «អ្នកទទួលបានទទួល» បានតែការបញ្ជាទិញ COD ដែលនៅមានទឹកប្រាក់ជំពាក់ប៉ុណ្ណោះ។',
            },
          });
        }

        if (sale.delivery_status === 'FAILED' || sale.delivery_status === 'RETURNED') {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Cannot confirm Recipient Received when parcel is FAILED or RETURNED.',
              km: 'មិនអាចបញ្ជាក់ «អ្នកទទួលបានទទួល» ពេលកញ្ជប់មានស្ថានភាព FAILED ឬ RETURNED បានទេ។',
            },
          });
        }

        const storeSettings = await getActiveStoreSettings();
        const { data: activeWaybill, error: wbErr } = await adminClient
          .from('courier_shipments')
          .select('id, awb_number, review_status')
          .eq('sale_id', saleId)
          .neq('review_status', 'REJECTED')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (wbErr && !isMissingCourierSchemaError(wbErr)) {
          throw mapPostgresError(wbErr);
        }

        const hasActiveWaybill = Boolean(
          activeWaybill && activeWaybill.review_status !== 'REJECTED',
        );

        if (
          storeSettings.codRequireWaybillBeforeDispatch &&
          !hasActiveWaybill &&
          !isMissingCourierSchemaError(wbErr)
        ) {
          const overrideReason = body.overrideNoWaybillReason?.trim() || '';
          if (!overrideReason) {
            throw new AppError('VALIDATION_FAILED', {
              details: {
                overrideNoWaybillReason: [
                  'An active waybill is required before confirming Recipient Received unless an override reason is provided.',
                ],
              },
              messages: {
                en: 'This COD order has no waybill yet. Upload a waybill first or provide an override reason.',
                km: 'វិក្កយបត្រ COD នេះមិនទាន់មានប័ណ្ណដឹកជញ្ជូនទេ។ សូមភ្ជាប់ប័ណ្ណដឹកជាមុនសិន ឬបញ្ចូលមូលហេតុអនុញ្ញាត។',
              },
            });
          }

          await writeSalesAudit({
            actorUserId: req.auth!.profile.id,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            event: 'COD_DISPATCH_NO_WAYBILL_OVERRIDE',
            module: 'sales',
            recordId: saleId,
            beforeValue: {
              delivery_status: sale.delivery_status,
              hasActiveWaybill: false,
            },
            afterValue: {
              targetDeliveryStatus: 'COLLECTED',
              overrideReason,
            },
          });
        }

        const { data: methodRow, error: methErr } = await adminClient
          .from('payment_methods')
          .select('id, code, affects_cash_session, is_active')
          .eq('code', 'COD_VIA_COURIER')
          .eq('is_active', true)
          .maybeSingle();
        if (methErr) throw mapPostgresError(methErr);
        if (!methodRow) {
          throw new AppError('CONFIG_MISSING', {
            messages: {
              en: 'Payment method COD_VIA_COURIER is missing or inactive. Run migration 0037_cod_parcel_tracking_simplification.sql first.',
              km: 'វិធីទូទាត់ COD_VIA_COURIER មិនទាន់មាន ឬមិនសកម្មទេ។ សូមដំណើរការ SQL Migration 0037_cod_parcel_tracking_simplification.sql ជាមុនសិន។',
            },
          });
        }

        const remainingUnits = toUnits4(Number(sale.outstanding_usd ?? 0));
        const remainingUsd = fromUnits4(remainingUnits);
        const paymentNumber = await nextDocNumber('CUSTOMER_PAYMENT');
        const paymentDate = (body.paymentDate || new Date().toISOString()).slice(0, 10);
        const noteText =
          body.notes?.trim() || `Recipient received COD via courier for ${sale.invoice_number}`;

        const { data: paymentId, error: payErr } = await adminClient.rpc(
          'create_unified_payment_atomic',
          {
            p_payment_number: paymentNumber,
            p_idempotency_key: body.idempotencyKey,
            p_payment_direction: 'INBOUND',
            p_payment_scope: 'CUSTOMER_RECEIPT',
            p_customer_id: sale.customer_id || null,
            p_supplier_id: null,
            p_cash_session_id: null,
            p_payment_date: paymentDate,
            p_currency_code: 'USD',
            p_fx_rate_snapshot: storeSettings.fxRateUsdToKhr,
            p_notes: noteText,
            p_tenders: [
              {
                paymentMethodId: methodRow.id,
                currencyCode: 'USD',
                amountOriginal: remainingUsd,
                amountUsd: remainingUsd,
                referenceNo: activeWaybill?.awb_number ? String(activeWaybill.awb_number) : '',
                notes: noteText,
              },
            ],
            p_allocations: [
              {
                saleId: sale.id,
                allocatedUsd: remainingUsd,
              },
            ],
            p_actor_user_id: req.auth!.profile.id,
          },
        );
        if (payErr) throw mapPostgresError(payErr);

        const { data: updatedSale } = await adminClient
          .from('sales')
          .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
          .eq('id', saleId)
          .maybeSingle();

        const nowIso = new Date().toISOString();
        const receivedNote = body.notes?.trim() || null;
        let stampedReceivedAt: string | null = null;
        if (updatedSale?.status === 'COMPLETED') {
          stampedReceivedAt = nowIso;
          try {
            const { error: stampErr } = await adminClient
              .from('courier_shipments')
              .update({
                received_at: nowIso,
                received_by: req.auth!.profile.id,
                received_note: receivedNote,
                updated_at: nowIso,
              })
              .eq('sale_id', saleId)
              .neq('review_status', 'REJECTED');

            if (
              stampErr &&
              (stampErr.code === '42703' ||
                stampErr.code === 'PGRST204' ||
                stampErr.message?.includes('received_'))
            ) {
              // Pre-0040 schema fallback
              await adminClient
                .from('courier_shipments')
                .update({ payout_date: paymentDate, updated_at: nowIso })
                .eq('sale_id', saleId)
                .neq('review_status', 'REJECTED')
                .neq('reconciliation_status', 'SETTLED')
                .is('payout_batch_id', null)
                .is('payout_date', null);
            } else {
              await adminClient
                .from('courier_shipments')
                .update({ payout_date: paymentDate, updated_at: nowIso })
                .eq('sale_id', saleId)
                .neq('review_status', 'REJECTED')
                .neq('reconciliation_status', 'SETTLED')
                .is('payout_batch_id', null)
                .is('payout_date', null);
            }
          } catch {
            // Non-fatal: receipt stamp enrichment only; payment ledger & sale status are already committed
          }
        }

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'COD_RECIPIENT_RECEIVED',
          module: 'sales',
          recordId: saleId,
          beforeValue: {
            status: sale.status,
            delivery_status: sale.delivery_status,
            outstanding_usd: remainingUsd,
          },
          afterValue: {
            paymentId,
            paymentNumber,
            paymentMethodCode: 'COD_VIA_COURIER',
            collectedUsd: remainingUsd,
            cashSessionId: null,
            awbNumber: activeWaybill?.awb_number ?? null,
            receivedAt: stampedReceivedAt,
            receivedBy: stampedReceivedAt ? req.auth!.profile.id : null,
            receivedNote: stampedReceivedAt ? receivedNote : null,
            status: updatedSale?.status ?? null,
            delivery_status: updatedSale?.delivery_status ?? null,
          },
        });

        res.status(201).json({
          ok: true,
          paymentId,
          paymentNumber,
          paymentMethodCode: 'COD_VIA_COURIER',
          receivedAt: stampedReceivedAt,
          sale: updatedSale
            ? stripCostSnapshotFromSale(updatedSale as Record<string, unknown>, canViewCost)
            : null,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sales/:id/cod-not-received',
    requireAuthAndPermission('cod.received.confirm'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(saleCodNotReceivedSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const actorId = req.auth!.profile.id;
        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);

        const { data: beforeSale, error: exErr } = await adminClient
          .from('sales')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!beforeSale) throw new AppError('NOT_FOUND');

        if (beforeSale.delivery_status === body.outcome) {
          let existingReturnId: string | null = null;
          let existingInspection: string | null = null;
          if (body.outcome === 'RETURNED') {
            const { data: existingReturn } = await adminClient
              .from('sales_returns')
              .select('id, inspection_status')
              .eq('sale_id', id)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            existingReturnId = existingReturn?.id ? String(existingReturn.id) : null;
            existingInspection =
              (existingReturn as { inspection_status?: string } | null)?.inspection_status ??
              'PENDING_INSPECTION';
          }
          res.json({
            ok: true,
            idempotentReplay: true,
            autoRestockReturnId: existingReturnId,
            inspectionStatus: existingInspection,
            sale: stripCostSnapshotFromSale(beforeSale as Record<string, unknown>, canViewCost),
          });
          return;
        }

        if (
          !isAllowedCodStatusTransition(
            beforeSale.status,
            beforeSale.delivery_status,
            body.outcome,
          )
        ) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'This COD parcel cannot be marked Not Received / Returned in its current state.',
              km: 'កញ្ជប់ COD នេះមិនអាចប្តូរទៅ «មិនបានទទួល / ត្រឡប់វិញ» ក្នុងស្ថានភាពបច្ចុប្បន្នបានទេ។',
            },
          });
        }

        let autoRestockReturnId: string | null = null;
        let inspectionStatus: string | null = null;
        if (body.outcome === 'RETURNED') {
          await assertNoActiveModeALock();
          const { data: saleItemsRows, error: itemsErr } = await adminClient
            .from('sale_items')
            .select('id, quantity_pcs, returned_qty_pcs, unit_price_usd_snapshot')
            .eq('sale_id', id);
          if (itemsErr) throw mapPostgresError(itemsErr);

          const paidUsd = Number(beforeSale.paid_usd ?? 0);
          const outstandingUsd = Number(beforeSale.outstanding_usd ?? 0);
          const returnItems = buildCodReturnItemsAllocation(
            (saleItemsRows ?? []) as Array<{
              id: string;
              quantity_pcs: number;
              returned_qty_pcs: number;
              unit_price_usd_snapshot: number;
            }>,
            outstandingUsd,
          );

          if (returnItems.length > 0) {
            if (paidUsd > 0.001) {
              throw new AppError('VALIDATION_FAILED', {
                messages: {
                  en: 'This COD order already has recorded payments. Use Sales Return (with cash session) or Void instead.',
                  km: 'វិក្កយបត្រ COD នេះមានការទូទាត់រួចហើយ។ សូមប្រើ Sales Return ឬ Void ដើម្បីកែតម្រូវសាច់ប្រាក់ និងស្តុក។',
                },
              });
            }

            const { fxRateUsdToKhr } = await getActiveStoreSettings();
            const returnReason =
              body.reason?.trim() || 'COD delivery not received — returned pending inspection';
            const baseReturnArgs = {
              p_sale_id: id,
              p_cash_session_id: null,
              p_reason: returnReason,
              p_fx_rate_snapshot: fxRateUsdToKhr,
              p_items: returnItems,
              p_actor_user_id: actorId,
            };

            let { data: returnId, error: retErr } = await adminClient.rpc(
              'create_cod_pending_return_atomic',
              {
                p_return_number: null,
                ...baseReturnArgs,
              },
            );

            if (retErr && retErr.code === '23502' && retErr.message?.includes('return_number')) {
              const fallbackReturnNumber = await nextDocNumber('SALES_RETURN');
              const retry = await adminClient.rpc('create_cod_pending_return_atomic', {
                p_return_number: fallbackReturnNumber,
                ...baseReturnArgs,
              });
              returnId = retry.data;
              retErr = retry.error;
            }

            if (retErr) throw mapPostgresError(retErr);
            autoRestockReturnId = returnId ? String(returnId) : null;
            inspectionStatus = 'PENDING_INSPECTION';
          }
        }

        const nowIso = new Date().toISOString();
        const updatePayload: Record<string, unknown> = {
          delivery_status: body.outcome,
          updated_at: nowIso,
        };
        if (body.outcome === 'FAILED') {
          updatePayload.failed_at =
            beforeSale.delivery_status === 'FAILED' && beforeSale.failed_at
              ? beforeSale.failed_at
              : nowIso;
        }
        if (body.reason?.trim()) {
          updatePayload.notes = body.reason.trim();
        }

        const { error: upErr } = await adminClient
          .from('sales')
          .update(updatePayload)
          .eq('id', id);
        if (upErr) throw mapPostgresError(upErr);

        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;
        const { data: afterSale } = await adminClient
          .from('sales')
          .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
          .eq('id', id)
          .single();

        await writeSalesAudit({
          actorUserId: actorId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'COD_NOT_RECEIVED',
          module: 'sales',
          recordId: id,
          beforeValue: {
            status: beforeSale.status,
            delivery_status: beforeSale.delivery_status,
            outstanding_usd: beforeSale.outstanding_usd,
          },
          afterValue: {
            outcome: body.outcome,
            reason: body.reason?.trim() || null,
            autoRestockReturnId,
            inspectionStatus,
          },
        });

        res.json({
          ok: true,
          autoRestockReturnId,
          inspectionStatus,
          sale: afterSale
            ? stripCostSnapshotFromSale(afterSale as Record<string, unknown>, canViewCost)
            : afterSale,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/sales/:id/nonfinancial',
    requireAuthAndPermission('sales.void'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(saleNonFinancialUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: beforeSale, error: exErr } = await adminClient
          .from('sales')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!beforeSale) throw new AppError('NOT_FOUND');

        const nextCustomerId =
          body.customerId !== undefined ? body.customerId : beforeSale.customer_id;

        const { error: rpcErr } = await adminClient.rpc('reallocate_invoice_customer', {
          p_sale_id: id,
          p_new_customer_id: nextCustomerId,
          p_note: body.notes ?? '',
          p_phone: body.customerPhone ?? '',
          p_address: body.customerAddress ?? '',
          p_actor_user_id: req.auth!.profile.id,
        });
        if (rpcErr) throw mapPostgresError(rpcErr);

        const nowIso = new Date().toISOString();
        if (body.recipientFbName !== undefined) {
          const nextFbName = body.recipientFbName.trim() || null;
          try {
            await adminClient
              .from('sales')
              .update({
                recipient_fb_name_snapshot: nextFbName,
                updated_at: nowIso,
              })
              .eq('id', id);
          } catch {
            // Non-fatal if migration 0039 is pending
          }
          if (nextCustomerId && nextFbName) {
            try {
              await adminClient
                .from('customers')
                .update({
                  facebook_name: nextFbName,
                  updated_at: nowIso,
                })
                .eq('id', nextCustomerId);
            } catch {
              // Non-fatal if migration 0039 is pending
            }
          }
        }

        // Sync active linked courier waybill recipient info when edited on COD invoice
        const waybillSyncPatch: Record<string, unknown> = {};
        if (body.customerPhone !== undefined) {
          waybillSyncPatch.recipient_phone_waybill = body.customerPhone.trim() || null;
        }
        if (body.customerAddress !== undefined) {
          waybillSyncPatch.recipient_address_waybill = body.customerAddress.trim() || null;
        }
        if (body.recipientFbName !== undefined) {
          waybillSyncPatch.recipient_fb_name = body.recipientFbName.trim() || null;
        }
        if (Object.keys(waybillSyncPatch).length > 0) {
          try {
            waybillSyncPatch.updated_at = nowIso;
            await adminClient
              .from('courier_shipments')
              .update(waybillSyncPatch)
              .eq('sale_id', id)
              .neq('review_status', 'REJECTED');
          } catch {
            // Non-fatal if courier_shipments or recipient_fb_name column is pending
          }
        }

        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;

        const { data: afterSale } = await adminClient
          .from('sales')
          .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`)
          .eq('id', id)
          .single();

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'SALE_NONFINANCIAL_UPDATED',
          module: 'sales',
          recordId: id,
          beforeValue: {
            customer_id: beforeSale.customer_id,
            customer_name_snapshot: beforeSale.customer_name_snapshot,
            customer_phone_snapshot: beforeSale.customer_phone_snapshot,
            customer_address_snapshot: beforeSale.customer_address_snapshot,
            recipient_fb_name_snapshot:
              (beforeSale as Record<string, unknown>).recipient_fb_name_snapshot ?? null,
            notes: beforeSale.notes,
          },
          afterValue: afterSale,
        });

        res.json({
          ok: true,
          sale: afterSale
            ? stripCostSnapshotFromSale(afterSale as Record<string, unknown>, canViewCost)
            : afterSale,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/sales/:id/archive',
    requireAuthAndPermission('sales.void'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        if (req.auth!.profile.roleKey !== 'admin') {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Only Admin users can archive or restore voided invoices.',
              km: 'មានតែអ្នកគ្រប់គ្រង Admin ប៉ុណ្ណោះដែលអាចរក្សាទុកក្នុងប័ណ្ណសារ ឬស្ដារវិក្កយបត្រដែលបានលុបចោល។',
            },
          });
        }

        const id = requireUuid(req.params.id);
        const body = parseWithAppError(saleArchiveSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: sale, error: findErr } = await adminClient
          .from('sales')
          .select('id, invoice_number, status, archived_at, archived_by')
          .eq('id', id)
          .maybeSingle();

        if (findErr) {
          if (
            findErr.code === '42703' ||
            findErr.code === 'PGRST204' ||
            findErr.message?.includes('archived_at')
          ) {
            throw new AppError('CONFIG_MISSING', {
              messages: {
                en: 'Migration 0036_soft_archive_and_draft_controls.sql must be applied before archiving voided invoices.',
                km: 'សូមដំណើរការ Migration 0036_soft_archive_and_draft_controls.sql ជាមុនសិន មុននឹងប្រើមុខងារប័ណ្ណសារវិក្កយបត្រ។',
              },
            });
          }
          throw mapPostgresError(findErr);
        }
        if (!sale) throw new AppError('NOT_FOUND');

        if (sale.status !== 'VOIDED') {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Only VOIDED invoices can be archived. Void this invoice first to reverse stock and ledger balances.',
              km: 'អាចដាក់ក្នុងប័ណ្ណសារបានតែវិក្កយបត្រដែលបាន Void រួចប៉ុណ្ណោះ។ សូម Void វិក្កយបត្រនេះជាមុនសិន។',
            },
          });
        }

        const nowIso = new Date().toISOString();
        const { data: updated, error: upErr } = await adminClient
          .from('sales')
          .update({
            archived_at: body.archived ? nowIso : null,
            archived_by: body.archived ? req.auth!.profile.id : null,
            updated_at: nowIso,
          })
          .eq('id', id)
          .select('id, invoice_number, status, archived_at, archived_by')
          .single();
        if (upErr) throw mapPostgresError(upErr);

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: body.archived ? 'SALE_ARCHIVED' : 'SALE_UNARCHIVED',
          module: 'sales',
          recordId: id,
          beforeValue: {
            archived_at: sale.archived_at ?? null,
            archived_by: sale.archived_by ?? null,
          },
          afterValue: {
            invoiceNumber: sale.invoice_number,
            archived_at: updated.archived_at,
            archived_by: updated.archived_by,
            reason: body.reason?.trim() || null,
          },
        });

        res.json({ ok: true, sale: updated });
      } catch (err) {
        next(err);
      }
    },
  );
}
