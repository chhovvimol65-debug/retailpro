import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { canViewAllCashSessions } from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { fetchCashSessionXZReport } from '@/src/lib/utils/accounting-data';
import { round4, roundKhr } from '@/src/lib/utils/currency';
import {
  cashRegisterCreateSchema,
  cashSessionCloseSchema,
  cashSessionOpenSchema,
  cashSessionReviewSchema,
  parseWithAppError,
  posHeldCartCreateSchema,
} from '@/src/lib/validation/schemas';
import {
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
} from '@/src/modules/inventory/shared';
import { writeSalesAudit } from './routes-shared';

export function registerSalesCashSessionRoutes(router: Router): void {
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

  router.get(
    '/cash-sessions/:id/xz-report',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const report = await fetchCashSessionXZReport({
          adminClient,
          sessionId: id,
          actorUserId: req.auth!.profile.id,
          effectivePermissions: req.auth!.effectivePermissions,
        });
        res.json({ ok: true, report });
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
}
