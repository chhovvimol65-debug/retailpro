import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { assertOwnedOpenCashSession } from '@/src/lib/permissions/cash-session-guard';
import { canManageAllCodOrders, canViewAllCashSessions } from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { round4, roundKhr, roundUsd } from '@/src/lib/utils/currency';
import { convertTenderToUsd } from '@/src/lib/utils/finance';
import { assertSelfApprovalThresholdAllowed } from '@/src/lib/utils/inventory';
import {
  buildCodReturnItemsAllocation,
  isAllowedCodStatusTransition,
  isCodOrderStuck,
} from '@/src/lib/utils/posTerminal';
import {
  computeAvailableCreditUsd,
  computePosTotals,
  evaluateVoidThreshold,
  validateRoleDiscountCap,
} from '@/src/lib/utils/sales';
import {
  cashRegisterCreateSchema,
  cashSessionCloseSchema,
  cashSessionOpenSchema,
  cashSessionReviewSchema,
  customerCreateSchema,
  customerUpdateSchema,
  parseWithAppError,
  posCheckoutSchema,
  posHeldCartCreateSchema,
  posPreferencesUpdateSchema,
  roleDiscountLimitUpsertSchema,
  saleCodCollectSchema,
  saleCodReturnConfirmSchema,
  saleCodStatusUpdateSchema,
  saleNonFinancialUpdateSchema,
  salesReturnCreateSchema,
  saleVoidCreateSchema,
  saleVoidDecisionSchema,
  voidThresholdUpsertSchema,
} from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  isAdminMfaEnforced,
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import { queryCatalogProducts } from '@/src/modules/catalog/routes';
import {
  assertNoActiveModeALock,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';
import { createCourierShipmentsRouter, mapCourierShipmentRow } from './shipments-routes';
import type { AuditAction } from '@/src/services/audit-service';
import type { CodDeliveryStatus, CourierShipmentRecord, CurrencyCode, SaleStatus } from '@/src/types/domain';

function mapSalesAuditAction(event: string): AuditAction {
  if (event === 'CREDIT_LIMIT_CHANGE') return 'CREDIT_LIMIT_CHANGE';
  if (event === 'DISCOUNT_CHANGE') return 'DISCOUNT_CHANGE';
  if (event === 'SETTINGS_CHANGE') return 'SETTINGS_CHANGE';
  if (event === 'PAYMENT') return 'PAYMENT';
  if (event.startsWith('SALE')) return 'SALE';
  if (event.includes('UPDATE') || event.includes('CONFIRM')) return 'UPDATE';
  return 'CREATE';
}

async function writeSalesAudit(params: {
  actorUserId: string;
  actorEmail: string;
  event: string;
  module: string;
  recordId: string;
  beforeValue?: unknown;
  afterValue?: unknown;
}): Promise<void> {
  await writePhase3Audit({
    actorUserId: params.actorUserId,
    action: mapSalesAuditAction(params.event),
    module: params.module,
    recordId: params.recordId,
    beforeValue: params.beforeValue,
    afterValue: params.afterValue,
    metadata: { event: params.event, actorEmail: params.actorEmail },
  });
}

const PUBLIC_SALE_ITEM_COLUMNS =
  'id, sale_id, variant_id, location_id, sku_snapshot, product_name_en_snapshot, product_name_km_snapshot, quantity_pcs, returned_qty_pcs, price_type, unit_price_usd_snapshot, unit_price_khr_snapshot, line_total_usd, line_total_khr, created_at';

const PUBLIC_SALES_RETURN_ITEM_COLUMNS =
  'id, sales_return_id, sale_item_id, variant_id, location_id, stock_condition, quantity_pcs, unit_price_usd_snapshot, refund_usd, debt_reduction_usd, created_at';

export function sanitizePostgrestSearchTerm(raw: string): string {
  return raw
    .trim()
    .replace(/[,()*\\]/g, ' ')
    .replace(/[%_]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim();
}

export function canViewSaleCostSnapshot(effectivePermissions: string[]): boolean {
  return (
    effectivePermissions.includes('reports.view') ||
    effectivePermissions.includes('purchases.view')
  );
}

export function stripCostSnapshotFromSale<T extends Record<string, unknown>>(
  sale: T,
  canViewCost: boolean,
): T {
  if (canViewCost || !sale) return sale;
  const clone: Record<string, unknown> = { ...sale };
  if (Array.isArray(clone.sale_items)) {
    clone.sale_items = clone.sale_items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const { cost_wac_usd_snapshot: _hidden, ...rest } = item as Record<string, unknown>;
      return rest;
    });
  }
  if (Array.isArray(clone.sales_return_items)) {
    clone.sales_return_items = clone.sales_return_items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const { original_cost_wac_usd_snapshot: _hidden, ...rest } = item as Record<string, unknown>;
      return rest;
    });
  }
  return clone as T;
}

async function nextDocNumber(
  docType: 'SALES_INVOICE' | 'SALES_RETURN' | 'CUSTOMER_PAYMENT',
): Promise<string> {
  const adminClient = createServerAdminSupabaseClient();
  const { data, error } = await adminClient.rpc('generate_next_document_number', {
    p_document_type: docType,
    p_year: new Date().getUTCFullYear(),
  });
  if (error || !data) {
    throw mapPostgresError(error);
  }
  return String(data);
}

export function createPhase5SalesRouter(): Router {
  const router = Router();

  // --------------------------------------------------------------------------
  // 0. Consolidated POS Terminal Bootstrap (single round-trip for POS UI)
  // --------------------------------------------------------------------------
  router.get(
    '/pos/bootstrap',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const actorUserId = req.auth!.profile.id;
        const warehouseId =
          typeof req.query.warehouseId === 'string' && req.query.warehouseId.trim()
            ? requireUuid(req.query.warehouseId.trim())
            : null;

        const [
          productsResult,
          categoriesRes,
          customersRes,
          couriersRes,
          registersRes,
          sessionsRes,
          heldCartsRes,
          limitsRes,
          rolesRes,
          prefRes,
          settingsRes,
        ] = await Promise.all([
          queryCatalogProducts({
            page: 1,
            pageSize: 60,
            isActive: true,
            includeWac: false,
            compact: true,
            warehouseId,
          }),
          adminClient
            .from('categories')
            .select('id, name_en, name_km')
            .eq('is_active', true)
            .order('name_en', { ascending: true }),
          adminClient
            .from('customers')
            .select(
              'id, customer_code, customer_type, name_en, name_km, phone, email, address_en, address_km, credit_limit_usd, outstanding_balance_usd, is_active, created_at',
            )
            .eq('is_active', true)
            .order('created_at', { ascending: false })
            .limit(100),
          adminClient
            .from('shipping_providers')
            .select('id, code, name_en, name_km, phone, email, awb_pattern, notes, is_active')
            .eq('is_active', true)
            .order('name_en', { ascending: true }),
          adminClient
            .from('cash_registers')
            .select('*')
            .eq('is_active', true)
            .order('code', { ascending: true }),
          adminClient
            .from('cash_sessions')
            .select(
              '*, cash_registers(code, name_en, name_km), opener:user_profiles!cash_sessions_opened_by_fkey(email)',
            )
            .eq('status', 'OPEN')
            .eq('opened_by', actorUserId)
            .order('opened_at', { ascending: false })
            .limit(20),
          adminClient
            .from('pos_held_carts')
            .select('*, customers(customer_code, name_en, name_km)')
            .eq('status', 'HELD')
            .order('created_at', { ascending: false })
            .limit(50),
          adminClient.from('role_discount_limits').select('*'),
          adminClient.from('roles').select('id, role_key, name_en, name_km').eq('is_active', true),
          adminClient
            .from('pos_user_preferences')
            .select('*')
            .eq('user_id', actorUserId)
            .maybeSingle(),
          adminClient.from('system_settings').select('*').eq('id', 1).maybeSingle(),
        ]);

        if (customersRes.error) throw mapPostgresError(customersRes.error);
        if (registersRes.error) throw mapPostgresError(registersRes.error);
        if (sessionsRes.error) throw mapPostgresError(sessionsRes.error);
        if (heldCartsRes.error) throw mapPostgresError(heldCartsRes.error);
        if (limitsRes.error) throw mapPostgresError(limitsRes.error);
        if (prefRes.error) throw mapPostgresError(prefRes.error);

        const activeCategories = categoriesRes.error
          ? []
          : (categoriesRes.data ?? []).map((cat) => ({
              id: String(cat.id),
              nameEn: String(cat.name_en),
              nameKm: String(cat.name_km),
            }));

        const customers = (customersRes.data ?? []).map((row) => {
          const creditLimitUsd = Number(row.credit_limit_usd ?? 0);
          const outstandingBalanceUsd = Number(row.outstanding_balance_usd ?? 0);
          return {
            id: row.id,
            customerCode: row.customer_code,
            customerType: row.customer_type,
            nameEn: row.name_en,
            nameKm: row.name_km,
            phone: row.phone,
            email: row.email,
            addressEn: row.address_en,
            addressKm: row.address_km,
            creditLimitUsd,
            outstandingBalanceUsd,
            availableCreditUsd: computeAvailableCreditUsd(creditLimitUsd, outstandingBalanceUsd),
            notes: null,
            isActive: row.is_active,
            createdAt: row.created_at,
          };
        });

        const couriers = couriersRes.error
          ? []
          : (couriersRes.data ?? []).map((row) => ({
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

        const registers = (registersRes.data ?? []).map((r) => ({
          id: r.id,
          code: r.code,
          nameEn: r.name_en,
          nameKm: r.name_km,
          warehouseId: r.warehouse_id,
          isActive: r.is_active,
        }));

        const sessions = (sessionsRes.data ?? [])
          .filter((row) => row.status === 'OPEN' && row.opened_by === actorUserId)
          .map((row) => {
          const reg = row.cash_registers as {
            code?: string;
            name_en?: string;
            name_km?: string;
          } | null;
          const opener = row.opener as { email?: string } | null;
          const openingUsd = Number(row.opening_usd ?? 0);
          const cashInUsd = Number(row.cash_in_usd ?? 0);
          const cashOutUsd = Number(row.cash_out_usd ?? 0);
          const openingKhr = Number(row.opening_khr ?? 0);
          const cashInKhr = Number(row.cash_in_khr ?? 0);
          const cashOutKhr = Number(row.cash_out_khr ?? 0);

          return {
            id: row.id,
            sessionNumber: row.session_number,
            registerId: row.register_id,
            registerCode: reg?.code,
            registerNameEn: reg?.name_en,
            registerNameKm: reg?.name_km,
            status: row.status,
            openedBy: row.opened_by,
            openedByEmail: opener?.email ?? null,
            openedAt: row.opened_at,
            openingUsd,
            openingKhr,
            cashInUsd,
            cashInKhr,
            cashOutUsd,
            cashOutKhr,
            expectedUsd:
              row.status === 'OPEN'
                ? round4(openingUsd + cashInUsd - cashOutUsd)
                : Number(row.expected_usd ?? 0),
            expectedKhr:
              row.status === 'OPEN'
                ? roundKhr(openingKhr + cashInKhr - cashOutKhr)
                : Number(row.expected_khr ?? 0),
            actualUsd: row.actual_usd !== null ? Number(row.actual_usd) : null,
            actualKhr: row.actual_khr !== null ? Number(row.actual_khr) : null,
            differenceUsd: row.difference_usd !== null ? Number(row.difference_usd) : null,
            differenceKhr: row.difference_khr !== null ? Number(row.difference_khr) : null,
            closedBy: row.closed_by,
            closedAt: row.closed_at,
            closingNotes: row.closing_notes,
            reviewedBy: row.reviewed_by,
            reviewedAt: row.reviewed_at,
            reviewNotes: row.review_notes,
          };
        });

        const limitMap = new Map((limitsRes.data ?? []).map((l) => [l.role_id, l]));
        const limits = (rolesRes.data ?? []).map((role) => {
          const lim = limitMap.get(role.id);
          return {
            roleId: role.id,
            roleKey: role.role_key,
            roleNameEn: role.name_en,
            roleNameKm: role.name_km,
            maxDiscountPct: Number(lim?.max_discount_pct ?? (role.role_key === 'admin' ? 100 : 0)),
            maxDiscountUsd: Number(lim?.max_discount_usd ?? (role.role_key === 'admin' ? 100000 : 0)),
            allowWholesalePrice: Boolean(
              lim?.allow_wholesale_price ?? ['admin', 'manager'].includes(role.role_key),
            ),
            allowCreditSale: Boolean(
              lim?.allow_credit_sale ?? ['admin', 'manager'].includes(role.role_key),
            ),
          };
        });

        const prefData = prefRes.data;
        const preference = {
          userId: actorUserId,
          layoutMode: (prefData?.layout_mode as 'GRID' | 'LIST') ?? 'GRID',
          cartPosition: (prefData?.cart_position as 'RIGHT' | 'LEFT') ?? 'RIGHT',
          defaultPriceType: (prefData?.default_price_type as 'RETAIL' | 'WHOLESALE') ?? 'RETAIL',
          quickActions: Array.isArray(prefData?.quick_actions)
            ? (prefData.quick_actions as string[])
            : ['HOLD_CART', 'RETAIL_WHOLESALE', 'OPEN_SESSION'],
        };

        const sys = settingsRes.data;
        const settings = sys
          ? {
              id: sys.id,
              storeNameEn: sys.store_name_en,
              storeNameKm: sys.store_name_km,
              storePhone: sys.store_phone,
              storeEmail: sys.store_email,
              storeAddressEn: sys.store_address_en,
              storeAddressKm: sys.store_address_km,
              logoFileId: sys.logo_file_id,
              defaultLocale: sys.default_locale,
              defaultCurrency: sys.default_currency,
              functionalCurrency: sys.functional_currency,
              exchangeRateUsdToKhr: Number(sys.exchange_rate_usd_to_khr),
              defaultTheme: sys.default_theme,
              brandPrimaryHex: sys.brand_primary_hex,
              receiptPaperWidthMm: sys.receipt_paper_width_mm,
              receiptHeaderEn: sys.receipt_header_en,
              receiptHeaderKm: sys.receipt_header_km,
              receiptFooterEn: sys.receipt_footer_en,
              receiptFooterKm: sys.receipt_footer_km,
              receiptShowLogo: sys.receipt_show_logo ?? true,
              receiptShowCustomer: sys.receipt_show_customer ?? true,
              receiptShowSeller: sys.receipt_show_seller ?? true,
              receiptDefaultLocale: sys.receipt_default_locale ?? 'km',
            }
          : null;

        res.json({
          ok: true,
          phase5SchemaReady: true,
          products: productsResult.products,
          productTotal: productsResult.total,
          categories: activeCategories,
          customers,
          couriers,
          registers,
          sessions,
          heldCarts: heldCartsRes.data ?? [],
          limits,
          preference,
          settings,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 0b. POS Product Search & Category/Barcode Lookup (WAC-free)
  // --------------------------------------------------------------------------
  router.get(
    '/pos/products',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const rawPage = req.query.page !== undefined ? Number(req.query.page) : 1;
        const rawPageSize = req.query.pageSize !== undefined ? Number(req.query.pageSize) : 60;
        if (
          !Number.isInteger(rawPage) ||
          rawPage < 1 ||
          !Number.isInteger(rawPageSize) ||
          rawPageSize < 1 ||
          rawPageSize > 60
        ) {
          throw new AppError('VALIDATION_FAILED', {
            details: { pagination: ['page must be >= 1 and pageSize must be between 1 and 60.'] },
          });
        }

        const categoryId =
          typeof req.query.categoryId === 'string' &&
          req.query.categoryId.trim() &&
          req.query.categoryId.trim() !== 'ALL'
            ? requireUuid(req.query.categoryId.trim())
            : null;
        const warehouseId =
          typeof req.query.warehouseId === 'string' && req.query.warehouseId.trim()
            ? requireUuid(req.query.warehouseId.trim())
            : null;
        const search =
          typeof req.query.search === 'string' ? sanitizePostgrestSearchTerm(req.query.search) : '';

        let variantIds: string[] | null = null;
        if (typeof req.query.variantIds === 'string' && req.query.variantIds.trim()) {
          const splitIds = req.query.variantIds
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean);
          if (splitIds.length > 50) {
            throw new AppError('VALIDATION_FAILED', {
              details: { variantIds: ['Maximum 50 variantIds allowed per request.'] },
            });
          }
          variantIds = splitIds.map((id) => requireUuid(id));
        }

        const result = await queryCatalogProducts({
          page: rawPage,
          pageSize: rawPageSize,
          categoryId,
          isActive: true,
          search: search || null,
          includeWac: false,
          compact: true,
          warehouseId,
          variantIds,
        });

        res.json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 1. Customers & Credit Management
  // --------------------------------------------------------------------------
  router.get(
    '/customers',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const rawPage = req.query.page !== undefined ? Number(req.query.page) : 1;
        const rawPageSize = req.query.pageSize !== undefined ? Number(req.query.pageSize) : 50;
        if (
          !Number.isInteger(rawPage) ||
          rawPage < 1 ||
          !Number.isInteger(rawPageSize) ||
          rawPageSize < 1 ||
          rawPageSize > 100
        ) {
          throw new AppError('VALIDATION_FAILED', {
            details: { pagination: ['page must be >= 1 and pageSize must be between 1 and 100.'] },
          });
        }

        const isActiveParam =
          typeof req.query.isActive === 'string' && req.query.isActive.trim()
            ? req.query.isActive.trim().toLowerCase()
            : '';
        if (isActiveParam && isActiveParam !== 'true' && isActiveParam !== 'false') {
          throw new AppError('VALIDATION_FAILED', {
            details: { isActive: ['isActive must be true or false.'] },
          });
        }

        const customerTypeParam =
          typeof req.query.customerType === 'string' && req.query.customerType.trim()
            ? req.query.customerType.trim().toUpperCase()
            : '';
        if (
          customerTypeParam &&
          customerTypeParam !== 'RETAIL' &&
          customerTypeParam !== 'WHOLESALE'
        ) {
          throw new AppError('VALIDATION_FAILED', {
            details: { customerType: ['customerType must be RETAIL or WHOLESALE.'] },
          });
        }

        const search =
          typeof req.query.search === 'string' ? sanitizePostgrestSearchTerm(req.query.search) : '';
        const from = (rawPage - 1) * rawPageSize;
        const to = from + rawPageSize - 1;

        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient
          .from('customers')
          .select(
            'id, customer_code, customer_type, name_en, name_km, phone, email, address_en, address_km, credit_limit_usd, outstanding_balance_usd, notes, is_active, created_at',
            { count: 'exact' },
          );

        if (isActiveParam === 'true') query = query.eq('is_active', true);
        else if (isActiveParam === 'false') query = query.eq('is_active', false);

        if (customerTypeParam) {
          query = query.eq('customer_type', customerTypeParam);
        }

        const hasOrMethod = typeof (query as { or?: unknown }).or === 'function';
        if (search && hasOrMethod) {
          query = query.or(
            `customer_code.ilike.%${search}%,name_en.ilike.%${search}%,name_km.ilike.%${search}%,phone.ilike.%${search}%`,
          );
        }

        const { data, count, error } = await query
          .order('created_at', { ascending: false })
          .range(from, to);
        if (error) throw mapPostgresError(error);

        const searchLower = search.toLowerCase();
        const filteredRows =
          search && !hasOrMethod
            ? (data ?? []).filter(
                (row) =>
                  row.customer_code.toLowerCase().includes(searchLower) ||
                  row.name_en.toLowerCase().includes(searchLower) ||
                  row.name_km.toLowerCase().includes(searchLower) ||
                  (row.phone ?? '').toLowerCase().includes(searchLower),
              )
            : (data ?? []);

        const rows = filteredRows.map((row) => {
          const creditLimitUsd = Number(row.credit_limit_usd ?? 0);
          const outstandingBalanceUsd = Number(row.outstanding_balance_usd ?? 0);
          return {
            id: row.id,
            customerCode: row.customer_code,
            customerType: row.customer_type,
            nameEn: row.name_en,
            nameKm: row.name_km,
            phone: row.phone,
            email: row.email,
            addressEn: row.address_en,
            addressKm: row.address_km,
            creditLimitUsd,
            outstandingBalanceUsd,
            availableCreditUsd: computeAvailableCreditUsd(creditLimitUsd, outstandingBalanceUsd),
            notes: row.notes,
            isActive: row.is_active,
            createdAt: row.created_at,
          };
        });

        res.json({
          ok: true,
          customers: rows,
          total: typeof count === 'number' ? count : rows.length,
          page: rawPage,
          pageSize: rawPageSize,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/customers/:id',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: customer, error: custErr }, { data: sales }, { data: ledger }] =
          await Promise.all([
            adminClient.from('customers').select('*').eq('id', id).maybeSingle(),
            adminClient
              .from('sales')
              .select('id, invoice_number, status, currency_code, total_usd, paid_usd, outstanding_usd, created_at')
              .eq('customer_id', id)
              .order('created_at', { ascending: false })
              .limit(100),
            adminClient
              .from('customer_ledger_entries')
              .select('*')
              .eq('customer_id', id)
              .order('created_at', { ascending: false })
              .limit(100),
          ]);

        if (custErr) throw mapPostgresError(custErr);
        if (!customer) throw new AppError('NOT_FOUND');

        const creditLimitUsd = Number(customer.credit_limit_usd ?? 0);
        const outstandingBalanceUsd = Number(customer.outstanding_balance_usd ?? 0);

        res.json({
          ok: true,
          customer: {
            id: customer.id,
            customerCode: customer.customer_code,
            customerType: customer.customer_type,
            nameEn: customer.name_en,
            nameKm: customer.name_km,
            phone: customer.phone,
            email: customer.email,
            addressEn: customer.address_en,
            addressKm: customer.address_km,
            creditLimitUsd,
            outstandingBalanceUsd,
            availableCreditUsd: computeAvailableCreditUsd(creditLimitUsd, outstandingBalanceUsd),
            notes: customer.notes,
            isActive: customer.is_active,
            createdAt: customer.created_at,
          },
          purchaseHistory: sales ?? [],
          ledgerHistory: ledger ?? [],
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/customers',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(customerCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('customers')
          .insert({
            customer_code: body.customerCode,
            customer_type: body.customerType,
            name_en: body.nameEn,
            name_km: body.nameKm,
            phone: body.phone || null,
            email: body.email || null,
            address_en: body.addressEn || null,
            address_km: body.addressKm || null,
            credit_limit_usd: body.creditLimitUsd,
            notes: body.notes || null,
            is_active: body.isActive,
            created_by: req.auth!.profile.id,
            updated_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'CUSTOMER_CREATED',
          module: 'sales',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, customer: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/customers/:id',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(customerUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing, error: exErr } = await adminClient
          .from('customers')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!existing) throw new AppError('NOT_FOUND');

        // Restrict credit limit changes to users with settings.manage or pos.discount / sales.void (Manager/Admin)
        const creditLimitChanging =
          body.creditLimitUsd !== undefined &&
          Number(body.creditLimitUsd) !== Number(existing.credit_limit_usd);
        if (
          creditLimitChanging &&
          !req.auth!.effectivePermissions.includes('pos.discount') &&
          !req.auth!.effectivePermissions.includes('settings.manage')
        ) {
          throw new AppError('AUTH_FORBIDDEN');
        }

        const patch: Record<string, unknown> = {
          updated_by: req.auth!.profile.id,
          updated_at: new Date().toISOString(),
        };
        if (body.customerCode !== undefined) patch.customer_code = body.customerCode;
        if (body.customerType !== undefined) patch.customer_type = body.customerType;
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.phone !== undefined) patch.phone = body.phone || null;
        if (body.email !== undefined) patch.email = body.email || null;
        if (body.addressEn !== undefined) patch.address_en = body.addressEn || null;
        if (body.addressKm !== undefined) patch.address_km = body.addressKm || null;
        if (body.creditLimitUsd !== undefined) patch.credit_limit_usd = body.creditLimitUsd;
        if (body.notes !== undefined) patch.notes = body.notes || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { data: updated, error } = await adminClient
          .from('customers')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: creditLimitChanging ? 'CREDIT_LIMIT_CHANGE' : 'CUSTOMER_UPDATED',
          module: 'sales',
          recordId: id,
          beforeValue: existing,
          afterValue: updated,
        });

        res.json({ ok: true, customer: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 2. POS Configuration (Discount Limits, Void Thresholds, User Preferences)
  // --------------------------------------------------------------------------
  router.get(
    '/pos/discount-limits',
    requireAuthAndPermission('pos.access'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: limits, error }, { data: roles }] = await Promise.all([
          adminClient.from('role_discount_limits').select('*'),
          adminClient.from('roles').select('id, role_key, name_en, name_km').eq('is_active', true),
        ]);
        if (error) throw mapPostgresError(error);

        const limitMap = new Map((limits ?? []).map((l) => [l.role_id, l]));
        const items = (roles ?? []).map((role) => {
          const lim = limitMap.get(role.id);
          return {
            roleId: role.id,
            roleKey: role.role_key,
            roleNameEn: role.name_en,
            roleNameKm: role.name_km,
            maxDiscountPct: Number(lim?.max_discount_pct ?? (role.role_key === 'admin' ? 100 : 0)),
            maxDiscountUsd: Number(lim?.max_discount_usd ?? (role.role_key === 'admin' ? 100000 : 0)),
            allowWholesalePrice: Boolean(
              lim?.allow_wholesale_price ?? ['admin', 'manager'].includes(role.role_key),
            ),
            allowCreditSale: Boolean(
              lim?.allow_credit_sale ?? ['admin', 'manager'].includes(role.role_key),
            ),
          };
        });

        res.json({ ok: true, limits: items });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/pos/discount-limits',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(roleDiscountLimitUpsertSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('role_discount_limits')
          .upsert(
            {
              role_id: body.roleId,
              max_discount_pct: body.maxDiscountPct,
              max_discount_usd: body.maxDiscountUsd,
              allow_wholesale_price: body.allowWholesalePrice,
              allow_credit_sale: body.allowCreditSale,
              updated_by: req.auth!.profile.id,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'role_id' },
          )
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'DISCOUNT_CHANGE',
          module: 'sales',
          recordId: body.roleId,
          afterValue: data,
        });

        res.json({ ok: true, limit: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/pos/void-thresholds',
    requireAuthAndPermission('pos.access'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('void_approval_thresholds')
          .select('*, roles(role_key)')
          .order('transaction_type', { ascending: true });
        if (error) throw mapPostgresError(error);

        const thresholds = (data ?? []).map((row) => ({
          id: row.id,
          transactionType: row.transaction_type,
          roleId: row.role_id,
          roleKey: (row.roles as { role_key?: string } | null)?.role_key ?? null,
          autoApproveMaxUsd: Number(row.auto_approve_max_usd),
          requiresAdminAboveUsd: Number(row.requires_admin_above_usd),
          isActive: row.is_active,
        }));

        res.json({ ok: true, thresholds });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/pos/void-thresholds',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(voidThresholdUpsertSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const roleId = body.roleId ? body.roleId : null;

        let existingQuery = adminClient
          .from('void_approval_thresholds')
          .select('id')
          .eq('transaction_type', body.transactionType);
        existingQuery = roleId ? existingQuery.eq('role_id', roleId) : existingQuery.is('role_id', null);
        const { data: existing } = await existingQuery.maybeSingle();

        const payload = {
          transaction_type: body.transactionType,
          role_id: roleId,
          auto_approve_max_usd: body.autoApproveMaxUsd,
          requires_admin_above_usd: body.requiresAdminAboveUsd,
          is_active: body.isActive,
          updated_by: req.auth!.profile.id,
          updated_at: new Date().toISOString(),
        };

        const { data, error } = existing
          ? await adminClient
              .from('void_approval_thresholds')
              .update(payload)
              .eq('id', existing.id)
              .select('*')
              .single()
          : await adminClient.from('void_approval_thresholds').insert(payload).select('*').single();

        if (error) throw mapPostgresError(error);

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'SETTINGS_CHANGE',
          module: 'sales',
          recordId: data.id,
          afterValue: data,
        });

        res.json({ ok: true, threshold: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/pos/preferences',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('pos_user_preferences')
          .select('*')
          .eq('user_id', req.auth!.profile.id)
          .maybeSingle();
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          preference: {
            userId: req.auth!.profile.id,
            layoutMode: (data?.layout_mode as 'GRID' | 'LIST') ?? 'GRID',
            cartPosition: (data?.cart_position as 'RIGHT' | 'LEFT') ?? 'RIGHT',
            defaultPriceType: (data?.default_price_type as 'RETAIL' | 'WHOLESALE') ?? 'RETAIL',
            quickActions: Array.isArray(data?.quick_actions)
              ? (data.quick_actions as string[])
              : ['HOLD_CART', 'RETAIL_WHOLESALE', 'OPEN_SESSION'],
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/pos/preferences',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(posPreferencesUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('pos_user_preferences')
          .upsert(
            {
              user_id: req.auth!.profile.id,
              layout_mode: body.layoutMode,
              cart_position: body.cartPosition,
              default_price_type: body.defaultPriceType,
              quick_actions: body.quickActions,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'user_id' },
          )
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, preference: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3. Cash Registers & Multi-Currency Cash Sessions
  // --------------------------------------------------------------------------
  router.get(
    '/cash-registers',
    requireAuthAndPermission('pos.access'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('cash_registers')
          .select('*')
          .order('code', { ascending: true });
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          registers: (data ?? []).map((r) => ({
            id: r.id,
            code: r.code,
            nameEn: r.name_en,
            nameKm: r.name_km,
            warehouseId: r.warehouse_id,
            isActive: r.is_active,
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/cash-registers',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(cashRegisterCreateSchema, req.body);
        const { warehouseId } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('cash_registers')
          .insert({
            code: body.code,
            name_en: body.nameEn,
            name_km: body.nameKm,
            warehouse_id: warehouseId,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);
        res.status(201).json({ ok: true, register: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/cash-sessions',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const actorUserId = req.auth!.profile.id;
        const canViewAll = canViewAllCashSessions(req.auth!.effectivePermissions);
        const statusParam =
          typeof req.query.status === 'string' && req.query.status.trim()
            ? req.query.status.trim().toUpperCase()
            : '';

        if (statusParam && statusParam !== 'OPEN' && statusParam !== 'CLOSED') {
          throw new AppError('VALIDATION_FAILED', {
            details: { status: ['Invalid cash session status filter.'] },
          });
        }

        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient
          .from('cash_sessions')
          .select('*, cash_registers(code, name_en, name_km), opener:user_profiles!cash_sessions_opened_by_fkey(email)');

        if (!canViewAll) {
          query = query.eq('opened_by', actorUserId);
        }
        if (statusParam) {
          query = query.eq('status', statusParam);
        }

        const { data, error } = await query
          .order('opened_at', { ascending: false })
          .limit(100);
        if (error) throw mapPostgresError(error);

        const sessions = (data ?? [])
          .filter((row) => {
            if (!canViewAll && row.opened_by !== actorUserId) return false;
            if (statusParam && row.status !== statusParam) return false;
            return true;
          })
          .map((row) => {
          const reg = row.cash_registers as { code?: string; name_en?: string; name_km?: string } | null;
          const opener = row.opener as { email?: string } | null;
          const openingUsd = Number(row.opening_usd ?? 0);
          const cashInUsd = Number(row.cash_in_usd ?? 0);
          const cashOutUsd = Number(row.cash_out_usd ?? 0);
          const openingKhr = Number(row.opening_khr ?? 0);
          const cashInKhr = Number(row.cash_in_khr ?? 0);
          const cashOutKhr = Number(row.cash_out_khr ?? 0);

          return {
            id: row.id,
            sessionNumber: row.session_number,
            registerId: row.register_id,
            registerCode: reg?.code,
            registerNameEn: reg?.name_en,
            registerNameKm: reg?.name_km,
            status: row.status,
            openedBy: row.opened_by,
            openedByEmail: opener?.email ?? null,
            openedAt: row.opened_at,
            openingUsd,
            openingKhr,
            cashInUsd,
            cashInKhr,
            cashOutUsd,
            cashOutKhr,
            expectedUsd:
              row.status === 'OPEN'
                ? round4(openingUsd + cashInUsd - cashOutUsd)
                : Number(row.expected_usd ?? 0),
            expectedKhr:
              row.status === 'OPEN'
                ? roundKhr(openingKhr + cashInKhr - cashOutKhr)
                : Number(row.expected_khr ?? 0),
            actualUsd: row.actual_usd !== null ? Number(row.actual_usd) : null,
            actualKhr: row.actual_khr !== null ? Number(row.actual_khr) : null,
            differenceUsd: row.difference_usd !== null ? Number(row.difference_usd) : null,
            differenceKhr: row.difference_khr !== null ? Number(row.difference_khr) : null,
            closedBy: row.closed_by,
            closedAt: row.closed_at,
            closingNotes: row.closing_notes,
            reviewedBy: row.reviewed_by,
            reviewedAt: row.reviewed_at,
            reviewNotes: row.review_notes,
          };
        });

        res.json({ ok: true, sessions });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/cash-sessions/open',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(cashSessionOpenSchema, req.body);
        const sessionNumber = `CS-${new Date().getUTCFullYear()}-${Date.now().toString().slice(-6)}`;
        const adminClient = createServerAdminSupabaseClient();

        const { data: sessionId, error } = await adminClient.rpc('open_cash_session', {
          p_register_id: body.registerId,
          p_session_number: sessionNumber,
          p_opening_usd: body.openingUsd,
          p_opening_khr: body.openingKhr,
          p_actor_user_id: req.auth!.profile.id,
        });
        if (error) throw mapPostgresError(error);

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'CASH_SESSION_OPENED',
          module: 'sales',
          recordId: String(sessionId),
          afterValue: { sessionNumber, ...body },
        });

        res.status(201).json({ ok: true, sessionId, sessionNumber });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/cash-sessions/:id/close',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(cashSessionCloseSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: sessionRow, error: sessErr } = await adminClient
          .from('cash_sessions')
          .select('id, status, opened_by')
          .eq('id', id)
          .maybeSingle();
        if (sessErr) throw mapPostgresError(sessErr);
        if (!sessionRow) throw new AppError('NOT_FOUND');
        if (sessionRow.status !== 'OPEN') throw new AppError('CASH_SESSION_CLOSED');

        const canCloseOthers = req.auth!.effectivePermissions.includes('sales.void');
        if (sessionRow.opened_by !== req.auth!.profile.id && !canCloseOthers) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'You can only close a cash session that you opened unless authorized to review drawers.',
              km: 'អ្នកអាចបិទបានតែវគ្គសាច់ប្រាក់ដែលអ្នកបានបើកប៉ុណ្ណោះ លើកលែងតែអ្នកមានសិទ្ធិត្រួតពិនិត្យ។',
            },
          });
        }

        const { data, error } = await adminClient.rpc('close_cash_session', {
          p_session_id: id,
          p_actual_usd: body.actualUsd,
          p_actual_khr: body.actualKhr,
          p_closing_notes: body.closingNotes || '',
          p_actor_user_id: req.auth!.profile.id,
        });
        if (error) throw mapPostgresError(error);

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'CASH_SESSION_CLOSED',
          module: 'sales',
          recordId: id,
          afterValue: { ...body, summary: data },
        });

        res.json({ ok: true, summary: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/cash-sessions/:id/review',
    requireAuthAndPermission('sales.void'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(cashSessionReviewSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('cash_sessions')
          .update({
            reviewed_by: req.auth!.profile.id,
            reviewed_at: new Date().toISOString(),
            review_notes: body.reviewNotes || null,
          })
          .eq('id', id)
          .eq('status', 'CLOSED')
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError('NOT_FOUND');

        res.json({ ok: true, session: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 4. Held Carts (No Stock Deduction)
  // --------------------------------------------------------------------------
  router.get(
    '/pos/held-carts',
    requireAuthAndPermission('pos.access'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('pos_held_carts')
          .select('*, customers(customer_code, name_en, name_km)')
          .eq('status', 'HELD')
          .order('created_at', { ascending: false })
          .limit(50);
        if (error) throw mapPostgresError(error);

        res.json({ ok: true, heldCarts: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/pos/held-carts',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(posHeldCartCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('pos_held_carts')
          .insert({
            cart_label: body.cartLabel,
            cashier_user_id: req.auth!.profile.id,
            customer_id: body.customerId || null,
            price_type: body.priceType,
            currency_code: body.currencyCode,
            discount_type: body.discountType,
            discount_value: body.discountValue,
            notes: body.notes || null,
            items: body.items,
            status: 'HELD',
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        res.status(201).json({ ok: true, heldCart: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/pos/held-carts/:id/resume',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('pos_held_carts')
          .update({ status: 'RESUMED', updated_at: new Date().toISOString() })
          .eq('id', id)
          .eq('status', 'HELD')
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError('NOT_FOUND');

        res.json({ ok: true, heldCart: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/pos/held-carts/:id',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { error } = await adminClient
          .from('pos_held_carts')
          .update({ status: 'DISCARDED', updated_at: new Date().toISOString() })
          .eq('id', id);
        if (error) throw mapPostgresError(error);

        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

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

        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;

        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient
          .from('sales')
          .select(`*, shipping_providers(id, code, name_en, name_km), sale_items(${itemSelect}), sale_payments(*)`);

        if (codStuckDays !== null) {
          query = query.eq('status', 'COD').in('delivery_status', ['FAILED', 'IN_TRANSIT']);
        } else if (statusParam) {
          query = query.eq('status', statusParam);
        }
        if (deliveryStatusParam) {
          query = query.eq('delivery_status', deliveryStatusParam);
        }
        if (searchTerm) {
          query = query.or(
            `invoice_number.ilike.%${searchTerm}%,customer_name_snapshot.ilike.%${searchTerm}%,customer_phone_snapshot.ilike.%${searchTerm}%,courier_name.ilike.%${searchTerm}%`,
          );
        }

        const [{ data, error }, { count: pendingCodCount }, { data: codAgingProbe }] =
          await Promise.all([
            query.order('created_at', { ascending: false }).limit(codStuckDays !== null ? 250 : 100),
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
          return {
            ...s,
            active_waybill: idVal ? waybillBySaleId.get(idVal) ?? null : null,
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

        res.json({
          ok: true,
          sale: stripCostSnapshotFromSale(data as Record<string, unknown>, canViewCost),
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
          res.json({
            ok: true,
            sale: stripCostSnapshotFromSale(
              existingSale as Record<string, unknown>,
              canViewCost,
            ),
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

        // Convert tender lines to USD using transaction-time FX snapshot
        const normalizedPayments = body.payments.map((p) => {
          const amountUsd =
            p.currencyCode === 'KHR'
              ? round4(p.amountOriginal / fxRateUsdToKhr)
              : round4(p.amountOriginal);
          return {
            paymentMethod: p.paymentMethod,
            currencyCode: p.currencyCode,
            amountOriginal: p.amountOriginal,
            amountUsd,
            referenceNo: p.referenceNo || '',
            notes: p.notes || '',
          };
        });

        const totalPaidUsd = round4(
          normalizedPayments.reduce((sum, p) => sum + p.amountUsd, 0),
        );
        const unpaidUsd = round4(Math.max(0, totals.totalUsd - totalPaidUsd));

        const shippingProviderId = body.shippingProviderId?.trim()
          ? body.shippingProviderId.trim()
          : null;
        let resolvedCourierName = body.courierName?.trim() || '';
        const recipientName = body.recipientName?.trim() || '';
        const recipientPhone = body.recipientPhone?.trim() || '';
        const recipientAddress = body.recipientAddress?.trim() || '';

        if (isCod) {
          const [providerRes, custPhoneRes] = await Promise.all([
            shippingProviderId
              ? adminClient
                  .from('shipping_providers')
                  .select('id, name_en, is_active')
                  .eq('id', shippingProviderId)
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
          p_discount_type: body.discountType,
          p_discount_value: body.discountValue,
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
              }
            : {}),
        };

        let { data: saleId, error: rpcErr } = await adminClient.rpc('confirm_pos_checkout', {
          p_invoice_number: null,
          ...baseCheckoutArgs,
        });

        // Backward-compatible fallback if migration 0007 has not been applied yet
        if (rpcErr && rpcErr.code === '23502' && rpcErr.message?.includes('invoice_number')) {
          const fallbackInvoiceNumber = await nextDocNumber('SALES_INVOICE');
          const retry = await adminClient.rpc('confirm_pos_checkout', {
            p_invoice_number: fallbackInvoiceNumber,
            ...baseCheckoutArgs,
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

        const { data: createdSale, error: saleFetchErr } = await fetchSaleWithFallback(
          'id',
          String(saleId),
        );
        if (saleFetchErr) throw mapPostgresError(saleFetchErr);
        if (!createdSale) {
          throw new AppError('NOT_FOUND', {
            messages: {
              en: 'Sale was created but could not be loaded. Please check Sales History.',
              km: 'ការលក់ត្រូវបានបង្កើត ប៉ុន្តែមិនអាចទាញយកទិន្នន័យបង្ហាញបានទេ។ សូមពិនិត្យក្នុងប្រវត្តិលក់។',
            },
          });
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
            deliveryStatus: createdSale?.delivery_status ?? null,
            totalUsd: roundUsd(totals.totalUsd),
            paidUsd: totalPaidUsd,
            outstandingUsd: unpaidUsd,
          },
        }).catch(() => undefined);

        res.status(201).json({
          ok: true,
          sale: createdSale
            ? stripCostSnapshotFromSale(createdSale as Record<string, unknown>, canViewCost)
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

        const remainingUsd = round4(Number(sale.outstanding_usd ?? 0));
        if (converted.amountUsd > remainingUsd + 0.01) {
          throw new AppError('OVERPAYMENT_FORBIDDEN', {
            messages: {
              en: 'Collected COD amount cannot exceed the remaining balance due.',
              km: 'ចំនួនប្រាក់ប្រមូល COD មិនអាចលើសពីទឹកប្រាក់នៅសល់ត្រូវបង់ទេ។',
            },
          });
        }

        const allocatedUsd = Math.min(converted.amountUsd, remainingUsd);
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

        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const itemSelect = canViewCost ? '*' : PUBLIC_SALE_ITEM_COLUMNS;

        const { data: afterSale } = await adminClient
          .from('sales')
          .select(`*, sale_items(${itemSelect}), sale_payments(*)`)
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

  // --------------------------------------------------------------------------
  // 6. Sales Returns
  // --------------------------------------------------------------------------
  router.get(
    '/sales-returns',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const returnItemSelect = canViewCost ? '*' : PUBLIC_SALES_RETURN_ITEM_COLUMNS;
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('sales_returns')
          .select(`*, sales(invoice_number), customers(customer_code, name_en, name_km), sales_return_items(${returnItemSelect})`)
          .order('created_at', { ascending: false })
          .limit(100);
        if (error) throw mapPostgresError(error);

        const returns = (data ?? []).map((row) =>
          stripCostSnapshotFromSale(row as Record<string, unknown>, canViewCost),
        );

        res.json({ ok: true, returns });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sales-returns',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(salesReturnCreateSchema, req.body);
        await assertNoActiveModeALock();
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();

        const returnCashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        const hasCashRefund = body.items.some((it) => Number(it.refundUsd ?? 0) > 0);
        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId: returnCashSessionId,
          actorUserId: req.auth!.profile.id,
          requireCashSession: hasCashRefund,
          missingSessionMessageEn:
            'An open cash session belonging to your account is required when issuing a cash refund.',
          missingSessionMessageKm:
            'តម្រូវឱ្យមានវគ្គសាច់ប្រាក់ដែលកំពុងបើករបស់គណនីអ្នកសម្រាប់ការសងប្រាក់វិញ។',
        });

        const baseReturnArgs = {
          p_sale_id: body.saleId,
          p_cash_session_id: returnCashSessionId,
          p_reason: body.reason,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_items: body.items,
          p_actor_user_id: req.auth!.profile.id,
        };

        let { data: returnId, error } = await adminClient.rpc('create_sales_return_atomic', {
          p_return_number: null,
          ...baseReturnArgs,
        });

        if (error && error.code === '23502' && error.message?.includes('return_number')) {
          const fallbackReturnNumber = await nextDocNumber('SALES_RETURN');
          const retry = await adminClient.rpc('create_sales_return_atomic', {
            p_return_number: fallbackReturnNumber,
            ...baseReturnArgs,
          });
          returnId = retry.data;
          error = retry.error;
        }

        if (error) throw mapPostgresError(error);

        // If a COD order had its remaining balance cleared by this return, align delivery_status -> RETURNED
        const { data: saleAfterReturn } = await adminClient
          .from('sales')
          .select('delivery_status, outstanding_usd')
          .eq('id', body.saleId)
          .maybeSingle();
        if (
          saleAfterReturn?.delivery_status &&
          saleAfterReturn.delivery_status !== 'COLLECTED' &&
          saleAfterReturn.delivery_status !== 'RETURNED' &&
          Number(saleAfterReturn.outstanding_usd ?? 0) <= 0.001
        ) {
          await adminClient
            .from('sales')
            .update({ delivery_status: 'RETURNED', updated_at: new Date().toISOString() })
            .eq('id', body.saleId);
        }

        const { data: createdReturn } = await adminClient
          .from('sales_returns')
          .select('return_number')
          .eq('id', returnId)
          .maybeSingle();
        const returnNumber = createdReturn?.return_number ?? null;

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'SALE_RETURN_CREATED',
          module: 'sales',
          recordId: String(returnId),
          afterValue: { returnNumber, ...body },
        });

        res.status(201).json({ ok: true, returnId, returnNumber });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 7. Sales Void Workflows (Threshold-based & Approval)
  // --------------------------------------------------------------------------
  router.get(
    '/sale-voids',
    requireAuthAndPermission('pos.access'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('sale_void_requests')
          .select('*, sales(invoice_number, total_usd, status)')
          .order('created_at', { ascending: false })
          .limit(100);
        if (error) throw mapPostgresError(error);

        res.json({ ok: true, voidRequests: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sales/:id/void-request',
    requireAuthAndPermission('sales.void'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const saleId = requireUuid(req.params.id);
        const body = parseWithAppError(saleVoidCreateSchema, req.body);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: sale, error: sErr }, { data: thresholds }] = await Promise.all([
          adminClient.from('sales').select('*').eq('id', saleId).maybeSingle(),
          adminClient
            .from('void_approval_thresholds')
            .select('*')
            .eq('transaction_type', 'SALE_VOID')
            .eq('is_active', true),
        ]);
        if (sErr) throw mapPostgresError(sErr);
        if (!sale) throw new AppError('NOT_FOUND');
        if (sale.status === 'VOIDED') throw new AppError('SALE_ALREADY_VOIDED');

        const roleThreshold =
          (thresholds ?? []).find((t) => t.role_id === req.auth!.profile.roleId) ??
          (thresholds ?? []).find((t) => t.role_id === null);

        const evaluation = evaluateVoidThreshold({
          saleTotalUsd: Number(sale.total_usd),
          autoApproveMaxUsd: Number(roleThreshold?.auto_approve_max_usd ?? 0),
          requiresAdminAboveUsd: Number(roleThreshold?.requires_admin_above_usd ?? 50),
          actorRoleKey: req.auth!.profile.roleKey,
        });

        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        const adminExceedsSelfApprovalThreshold =
          req.auth!.profile.roleKey === 'admin' &&
          selfApprovalThresholdUsd !== null &&
          Number(sale.total_usd) > selfApprovalThresholdUsd + 0.0001;
        const adminNeedsMfaForAutoVoid =
          req.auth!.profile.roleKey === 'admin' &&
          isAdminMfaEnforced() &&
          req.auth!.aal !== 'aal2';
        const shouldAutoExecute =
          evaluation.canAutoExecute &&
          !adminExceedsSelfApprovalThreshold &&
          !adminNeedsMfaForAutoVoid;

        const voidNumber = `VOID-${new Date().getUTCFullYear()}-${Date.now().toString().slice(-6)}`;
        const { data: voidReq, error: insErr } = await adminClient
          .from('sale_void_requests')
          .insert({
            void_number: voidNumber,
            sale_id: saleId,
            reason: body.reason,
            sale_total_usd: Number(sale.total_usd),
            status: 'PENDING_APPROVAL',
            requires_admin_approval: evaluation.requiresAdminApproval,
            requested_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (insErr) throw mapPostgresError(insErr);

        let autoExecuted = false;
        if (shouldAutoExecute) {
          const { error: execErr } = await adminClient.rpc('approve_or_execute_sale_void', {
            p_void_request_id: voidReq.id,
            p_actor_user_id: req.auth!.profile.id,
            p_allow_auto_execute: true,
          });
          if (execErr) throw mapPostgresError(execErr);
          autoExecuted = true;
        } else {
          await adminClient
            .from('sales')
            .update({ status: 'VOID_PENDING', updated_at: new Date().toISOString() })
            .eq('id', saleId);
        }

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: autoExecuted ? 'SALE_VOIDED' : 'SALE_VOID_REQUESTED',
          module: 'sales',
          recordId: voidReq.id,
          afterValue: { voidNumber, saleId, autoExecuted, ...evaluation },
        });

        res.status(201).json({
          ok: true,
          voidRequest: voidReq,
          autoExecuted,
          requiresAdminApproval: evaluation.requiresAdminApproval,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sale-voids/:id/approve',
    requireAuthAndPermission('sales.void'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();

        const { data: voidReq, error: exErr } = await adminClient
          .from('sale_void_requests')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!voidReq) throw new AppError('NOT_FOUND');

        if (voidReq.requires_admin_approval && req.auth!.profile.roleKey !== 'admin') {
          throw new AppError('AUTH_FORBIDDEN', {
            message: 'Over-threshold sale void requests require Admin approval.',
          });
        }

        if (voidReq.requested_by === req.auth!.profile.id && req.auth!.profile.roleKey === 'admin') {
          assertAal2IfEnforced(req);
        }
        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        assertSelfApprovalThresholdAllowed({
          requesterId: voidReq.requested_by,
          approverId: req.auth!.profile.id,
          approverRoleKey: req.auth!.profile.roleKey,
          amountUsd: Number(voidReq.sale_total_usd ?? 0),
          thresholdUsd: selfApprovalThresholdUsd,
        });

        const { error: rpcErr } = await adminClient.rpc('approve_or_execute_sale_void', {
          p_void_request_id: id,
          p_actor_user_id: req.auth!.profile.id,
          p_allow_auto_execute: false,
        });
        if (rpcErr) throw mapPostgresError(rpcErr);

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'SALE_VOID_APPROVED',
          module: 'sales',
          recordId: id,
          afterValue: { saleId: voidReq.sale_id },
        });

        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sale-voids/:id/reject',
    requireAuthAndPermission('sales.void'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(saleVoidDecisionSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing } = await adminClient
          .from('sale_void_requests')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');
        if (existing.requested_by === req.auth!.profile.id && req.auth!.profile.roleKey !== 'admin') {
          throw new AppError('SELF_APPROVAL_FORBIDDEN');
        }

        const { error: upErr } = await adminClient
          .from('sale_void_requests')
          .update({
            status: 'REJECTED',
            approved_by: req.auth!.profile.id,
            approved_at: new Date().toISOString(),
            rejection_reason: body.reason || null,
          })
          .eq('id', id)
          .eq('status', 'PENDING_APPROVAL');
        if (upErr) throw mapPostgresError(upErr);

        const { data: sale } = await adminClient
          .from('sales')
          .select('paid_usd, outstanding_usd, delivery_status')
          .eq('id', existing.sale_id)
          .single();

        const restoredStatus =
          Number(sale?.outstanding_usd ?? 0) <= 0.001
            ? 'COMPLETED'
            : sale?.delivery_status
              ? 'COD'
              : Number(sale?.paid_usd ?? 0) > 0
                ? 'PARTIAL_PAID'
                : 'UNPAID';

        await adminClient
          .from('sales')
          .update({ status: restoredStatus, updated_at: new Date().toISOString() })
          .eq('id', existing.sale_id);

        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.use(createCourierShipmentsRouter());

  return router;
}
