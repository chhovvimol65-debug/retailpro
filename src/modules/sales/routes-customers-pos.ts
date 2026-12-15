import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { round4, roundKhr } from '@/src/lib/utils/currency';
import { computeAvailableCreditUsd } from '@/src/lib/utils/sales';
import {
  customerCreateSchema,
  customerUpdateSchema,
  parseWithAppError,
  posPreferencesUpdateSchema,
  roleDiscountLimitUpsertSchema,
  voidThresholdUpsertSchema,
} from '@/src/lib/validation/schemas';
import {
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import { queryCatalogProducts } from '@/src/modules/catalog/routes';
import { mapPostgresError, requireUuid } from '@/src/modules/inventory/shared';
import { sanitizePostgrestSearchTerm, writeSalesAudit } from './routes-shared';

function isMissingFacebookColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    (error.code === '42703' || error.code === 'PGRST204') &&
    msg.includes('facebook_name')
  );
}

export function registerSalesCustomersAndPosRoutes(router: Router): void {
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

        const buildBootstrapCustomersQuery = (includeFacebookName: boolean) =>
          adminClient
            .from('customers')
            .select(
              (includeFacebookName
                ? 'id, customer_code, customer_type, name_en, name_km, phone, facebook_name, email, address_en, address_km, credit_limit_usd, outstanding_balance_usd, is_active, created_at'
                : 'id, customer_code, customer_type, name_en, name_km, phone, email, address_en, address_km, credit_limit_usd, outstanding_balance_usd, is_active, created_at') as '*',
            )
            .eq('is_active', true)
            .order('created_at', { ascending: false })
            .limit(100);

        const [
          productsResult,
          categoriesRes,
          initialCustomersRes,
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
          buildBootstrapCustomersQuery(true),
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

        let customersRes = initialCustomersRes;
        if (customersRes.error && isMissingFacebookColumnError(customersRes.error)) {
          customersRes = (await buildBootstrapCustomersQuery(false)) as typeof initialCustomersRes;
        }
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
          const rawRow = row as unknown as Record<string, unknown>;
          const creditLimitUsd = Number(row.credit_limit_usd ?? 0);
          const outstandingBalanceUsd = Number(row.outstanding_balance_usd ?? 0);
          return {
            id: row.id,
            customerCode: row.customer_code,
            customerType: row.customer_type,
            nameEn: row.name_en,
            nameKm: row.name_km,
            phone: row.phone,
            facebookName:
              typeof rawRow.facebook_name === 'string' && rawRow.facebook_name.trim()
                ? rawRow.facebook_name
                : null,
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
        const buildCustomersQuery = (includeFacebookName: boolean) => {
          let query = adminClient
            .from('customers')
            .select(
              (includeFacebookName
                ? 'id, customer_code, customer_type, name_en, name_km, phone, facebook_name, email, address_en, address_km, credit_limit_usd, outstanding_balance_usd, notes, is_active, created_at'
                : 'id, customer_code, customer_type, name_en, name_km, phone, email, address_en, address_km, credit_limit_usd, outstanding_balance_usd, notes, is_active, created_at') as '*',
              { count: 'exact' },
            );

          if (isActiveParam === 'true') query = query.eq('is_active', true);
          else if (isActiveParam === 'false') query = query.eq('is_active', false);

          if (customerTypeParam) {
            query = query.eq('customer_type', customerTypeParam);
          }

          const hasOrMethod = typeof (query as { or?: unknown }).or === 'function';
          if (search && hasOrMethod) {
            const orFields = [
              `customer_code.ilike.%${search}%`,
              `name_en.ilike.%${search}%`,
              `name_km.ilike.%${search}%`,
              `phone.ilike.%${search}%`,
            ];
            if (includeFacebookName) {
              orFields.push(`facebook_name.ilike.%${search}%`);
            }
            query = query.or(orFields.join(','));
          }

          return { query, hasOrMethod };
        };

        const primary = buildCustomersQuery(true);
        let hasOrMethod = primary.hasOrMethod;
        let { data, count, error } = await primary.query
          .order('created_at', { ascending: false })
          .range(from, to);

        if (error && isMissingFacebookColumnError(error)) {
          const fallback = buildCustomersQuery(false);
          hasOrMethod = fallback.hasOrMethod;
          const retry = await fallback.query
            .order('created_at', { ascending: false })
            .range(from, to);
          data = retry.data as typeof data;
          count = retry.count;
          error = retry.error;
        }
        if (error) throw mapPostgresError(error);

        const searchLower = search.toLowerCase();
        const filteredRows =
          search && !hasOrMethod
            ? (data ?? []).filter((row) => {
                const fbVal =
                  typeof (row as unknown as Record<string, unknown>).facebook_name === 'string'
                    ? String((row as unknown as Record<string, unknown>).facebook_name).toLowerCase()
                    : '';
                return (
                  row.customer_code.toLowerCase().includes(searchLower) ||
                  row.name_en.toLowerCase().includes(searchLower) ||
                  row.name_km.toLowerCase().includes(searchLower) ||
                  (row.phone ?? '').toLowerCase().includes(searchLower) ||
                  fbVal.includes(searchLower)
                );
              })
            : (data ?? []);

        const rows = filteredRows.map((row) => {
          const rawRow = row as unknown as Record<string, unknown>;
          const creditLimitUsd = Number(row.credit_limit_usd ?? 0);
          const outstandingBalanceUsd = Number(row.outstanding_balance_usd ?? 0);
          return {
            id: row.id,
            customerCode: row.customer_code,
            customerType: row.customer_type,
            nameEn: row.name_en,
            nameKm: row.name_km,
            phone: row.phone,
            facebookName:
              typeof rawRow.facebook_name === 'string' && rawRow.facebook_name.trim()
                ? rawRow.facebook_name
                : null,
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
            facebookName:
              typeof (customer as unknown as Record<string, unknown>).facebook_name === 'string' &&
              String((customer as unknown as Record<string, unknown>).facebook_name).trim()
                ? String((customer as unknown as Record<string, unknown>).facebook_name)
                : null,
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
        const insertPayload: Record<string, unknown> = {
          customer_code: body.customerCode,
          customer_type: body.customerType,
          name_en: body.nameEn,
          name_km: body.nameKm,
          phone: body.phone || null,
          facebook_name: body.facebookName?.trim() || null,
          email: body.email || null,
          address_en: body.addressEn || null,
          address_km: body.addressKm || null,
          credit_limit_usd: body.creditLimitUsd,
          notes: body.notes || null,
          is_active: body.isActive,
          created_by: req.auth!.profile.id,
          updated_by: req.auth!.profile.id,
        };

        let { data, error } = await adminClient
          .from('customers')
          .insert(insertPayload)
          .select('*')
          .single();
        if (error && isMissingFacebookColumnError(error)) {
          const { facebook_name: _ignoredFb, ...legacyInsert } = insertPayload;
          const retry = await adminClient
            .from('customers')
            .insert(legacyInsert)
            .select('*')
            .single();
          data = retry.data;
          error = retry.error;
        }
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
        if (body.facebookName !== undefined) patch.facebook_name = body.facebookName?.trim() || null;
        if (body.email !== undefined) patch.email = body.email || null;
        if (body.addressEn !== undefined) patch.address_en = body.addressEn || null;
        if (body.addressKm !== undefined) patch.address_km = body.addressKm || null;
        if (body.creditLimitUsd !== undefined) patch.credit_limit_usd = body.creditLimitUsd;
        if (body.notes !== undefined) patch.notes = body.notes || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        let { data: updated, error } = await adminClient
          .from('customers')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();
        if (error && isMissingFacebookColumnError(error)) {
          const { facebook_name: _ignoredFb, ...legacyPatch } = patch;
          const retry = await adminClient
            .from('customers')
            .update(legacyPatch)
            .eq('id', id)
            .select('*')
            .single();
          updated = retry.data;
          error = retry.error;
        }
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
}
