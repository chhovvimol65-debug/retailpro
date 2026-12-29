import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { assertSelfApprovalThresholdAllowed } from '@/src/lib/utils/inventory';
import { convertTenderToUsd } from '@/src/lib/utils/finance';
import {
  expenseCategoryCreateSchema,
  expenseCategoryUpdateSchema,
  expenseCreateSchema,
  expenseDeleteSchema,
  expenseRejectSchema,
  expenseUpdateSchema,
  parseWithAppError,
} from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  isAdminMfaEnforced,
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  assertFinancialPeriodOpen,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
} from '@/src/modules/inventory/shared';
import type { CurrencyCode } from '@/src/types/domain';
import { assertAnyPermission, nextSequenceDoc, toIsoDate, writeFinanceAudit } from './routes-shared';

export function registerFinanceExpensesRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // 4. Expense Categories & Expenses (Separate Approval vs Payment)
  // --------------------------------------------------------------------------
  router.get(
    '/expense-categories',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['expenses.create', 'expenses.approve', 'reports.view']);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('expense_categories')
          .select('*')
          .order('code', { ascending: true });
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          categories: (data ?? []).map((row) => ({
            id: row.id,
            code: row.code,
            nameEn: row.name_en,
            nameKm: row.name_km,
            ledgerAccountCode: row.ledger_account_code,
            description: row.description,
            isActive: row.is_active,
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expense-categories',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['settings.manage', 'expenses.approve']);
        if (!req.auth!.effectivePermissions.includes('expenses.approve')) {
          assertAal2IfEnforced(req);
        }
        const body = parseWithAppError(expenseCategoryCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: acct } = await adminClient
          .from('ledger_accounts')
          .select('code')
          .eq('code', body.ledgerAccountCode)
          .eq('is_active', true)
          .maybeSingle();
        if (!acct) {
          throw new AppError('NOT_FOUND', { message: 'Ledger account code not found.' });
        }

        const { data, error } = await adminClient
          .from('expense_categories')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            ledger_account_code: body.ledgerAccountCode,
            description: body.description || null,
            is_active: body.isActive,
            created_by: req.auth!.userId,
          })
          .select('*')
          .single();
        if (error || !data) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'CREATE',
          event: 'EXPENSE_CATEGORY_CREATE',
          module: 'expenses',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, category: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/expense-categories/:id',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['settings.manage', 'expenses.approve']);
        if (!req.auth!.effectivePermissions.includes('expenses.approve')) {
          assertAal2IfEnforced(req);
        }
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(expenseCategoryUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: before } = await adminClient
          .from('expense_categories')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (!before) throw new AppError('NOT_FOUND');

        if (body.ledgerAccountCode !== undefined) {
          const { data: acct } = await adminClient
            .from('ledger_accounts')
            .select('code')
            .eq('code', body.ledgerAccountCode)
            .eq('is_active', true)
            .maybeSingle();
          if (!acct) {
            throw new AppError('NOT_FOUND', { message: 'Ledger account code not found.' });
          }
        }

        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.ledgerAccountCode !== undefined) patch.ledger_account_code = body.ledgerAccountCode;
        if (body.description !== undefined) patch.description = body.description || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { data, error } = await adminClient
          .from('expense_categories')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'UPDATE',
          event: 'EXPENSE_CATEGORY_UPDATE',
          module: 'expenses',
          recordId: id,
          beforeValue: before,
          afterValue: data,
        });

        res.json({ ok: true, category: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/expenses',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['expenses.create', 'expenses.approve', 'reports.view']);
        const status = typeof req.query.status === 'string' ? req.query.status : '';
        const adminClient = createServerAdminSupabaseClient();

        const buildExpensesQuery = (excludeCanceled: boolean) => {
          let q = adminClient
            .from('expenses')
            .select('*, expense_categories(code, name_en, name_km, ledger_account_code)')
            .order('expense_date', { ascending: false })
            .order('created_at', { ascending: false })
            .limit(150);
          if (excludeCanceled) {
            q = q.is('canceled_at', null);
          }
          if (status) q = q.eq('status', status);
          return q;
        };

        let { data, error } = await buildExpensesQuery(true);
        if (
          error &&
          (error.code === '42703' ||
            error.code === 'PGRST204' ||
            error.message?.includes('canceled_at'))
        ) {
          const fallbackRes = await buildExpensesQuery(false);
          data = fallbackRes.data;
          error = fallbackRes.error;
        }
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          expenses: (data ?? []).map((row) => {
            const catRel = row.expense_categories as
              | { code?: string; name_en?: string; name_km?: string; ledger_account_code?: string }
              | null;
            return {
              id: row.id,
              expenseNumber: row.expense_number,
              categoryId: row.category_id,
              categoryNameEn: catRel?.name_en ?? '—',
              categoryNameKm: catRel?.name_km ?? '—',
              titleEn: row.title_en,
              titleKm: row.title_km,
              expenseDate: row.expense_date,
              vendorName: row.vendor_name,
              currencyCode: row.currency_code,
              fxRateSnapshot: Number(row.fx_rate_snapshot ?? 4100),
              amountOriginal: Number(row.amount_original ?? 0),
              amountUsd: Number(row.amount_usd ?? 0),
              paidUsd: Number(row.paid_usd ?? 0),
              outstandingUsd: Number(row.outstanding_usd ?? 0),
              status: row.status,
              evidenceUrl: row.evidence_url,
              notes: row.notes,
              requestedBy: row.requested_by,
              approvedBy: row.approved_by,
              approvedAt: row.approved_at,
              rejectionReason: row.rejection_reason,
              createdAt: row.created_at,
            };
          }),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expenses',
    requireAuthAndPermission('expenses.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(expenseCreateSchema, req.body);
        const settings = await getActiveStoreSettings();
        const fx = settings.fxRateUsdToKhr;
        const converted = convertTenderToUsd(
          { currencyCode: body.currencyCode as CurrencyCode, amountOriginal: body.amountOriginal },
          fx,
        );
        const adminClient = createServerAdminSupabaseClient();
        const expenseDateIso = toIsoDate(body.expenseDate);
        await assertFinancialPeriodOpen(adminClient, expenseDateIso);
        const expenseNumber = await nextSequenceDoc('EXPENSE');

        const { data: cat } = await adminClient
          .from('expense_categories')
          .select('id, is_active')
          .eq('id', body.categoryId)
          .maybeSingle();
        if (!cat || !cat.is_active) {
          throw new AppError('NOT_FOUND', { message: 'Active expense category not found.' });
        }

        const { data, error } = await adminClient
          .from('expenses')
          .insert({
            expense_number: expenseNumber,
            category_id: body.categoryId,
            title_en: body.titleEn,
            title_km: body.titleKm,
            expense_date: expenseDateIso,
            vendor_name: body.vendorName || null,
            currency_code: converted.currencyCode,
            fx_rate_snapshot: fx,
            amount_original: converted.amountOriginal,
            amount_usd: converted.amountUsd,
            paid_usd: 0,
            outstanding_usd: converted.amountUsd,
            status: body.submitImmediately ? 'SUBMITTED' : 'DRAFT',
            evidence_url: body.evidenceUrl || null,
            notes: body.notes || null,
            requested_by: req.auth!.userId,
            submitted_at: body.submitImmediately ? new Date().toISOString() : null,
          })
          .select('*')
          .single();
        if (error || !data) throw mapPostgresError(error);

        let finalExpense = data;
        let autoApproved = false;
        let journalId: unknown = null;

        const withinAdminSelfApprovalLimit =
          settings.selfApprovalThresholdUsd === null ||
          converted.amountUsd <= settings.selfApprovalThresholdUsd + 0.0001;

        const canAutoApproveWithMfa = !isAdminMfaEnforced() || req.auth!.aal === 'aal2';
        if (
          body.submitImmediately &&
          req.auth!.profile.roleKey === 'admin' &&
          withinAdminSelfApprovalLimit &&
          canAutoApproveWithMfa
        ) {
          const { data: approvedJournalId, error: appErr } = await adminClient.rpc(
            'approve_expense_atomic',
            {
              p_expense_id: data.id,
              p_actor_user_id: req.auth!.userId,
            },
          );
          if (appErr) {
            await adminClient.from('expenses').delete().eq('id', data.id);
            throw mapPostgresError(appErr);
          }
          journalId = approvedJournalId;
          autoApproved = true;

          const { data: refreshedExp } = await adminClient
            .from('expenses')
            .select('*')
            .eq('id', data.id)
            .maybeSingle();
          finalExpense = refreshedExp ?? { ...data, status: 'APPROVED' };

          await writeFinanceAudit({
            actorUserId: req.auth!.userId,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'CREATE',
            event: 'EXPENSE_CREATE',
            module: 'expenses',
            recordId: data.id,
            afterValue: finalExpense,
          });
          await writeFinanceAudit({
            actorUserId: req.auth!.userId,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'EXPENSE_APPROVAL',
            event: 'EXPENSE_APPROVED',
            module: 'expenses',
            recordId: data.id,
            afterValue: { journalId, status: 'APPROVED', adminAutoApproved: true },
          });
        } else {
          await writeFinanceAudit({
            actorUserId: req.auth!.userId,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'CREATE',
            event: 'EXPENSE_CREATE',
            module: 'expenses',
            recordId: data.id,
            afterValue: data,
          });
        }

        res.status(201).json({ ok: true, expense: finalExpense, autoApproved, journalId });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expenses/:id/submit',
    requireAuthAndPermission('expenses.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const { data: exp } = await adminClient.from('expenses').select('*').eq('id', id).maybeSingle();
        if (!exp) throw new AppError('NOT_FOUND');
        if (exp.status !== 'DRAFT') {
          throw new AppError('VALIDATION_FAILED', { message: 'Only DRAFT expenses can be submitted.' });
        }
        await assertFinancialPeriodOpen(adminClient, exp.expense_date);

        const { data, error } = await adminClient
          .from('expenses')
          .update({
            status: 'SUBMITTED',
            submitted_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        let finalExpense = data;
        let autoApproved = false;
        let journalId: unknown = null;

        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        const withinAdminSelfApprovalLimit =
          selfApprovalThresholdUsd === null ||
          Number(exp.amount_usd ?? 0) <= selfApprovalThresholdUsd + 0.0001;

        const canAutoApproveWithMfa = !isAdminMfaEnforced() || req.auth!.aal === 'aal2';
        if (
          req.auth!.profile.roleKey === 'admin' &&
          withinAdminSelfApprovalLimit &&
          canAutoApproveWithMfa
        ) {
          const { data: approvedJournalId, error: appErr } = await adminClient.rpc(
            'approve_expense_atomic',
            {
              p_expense_id: id,
              p_actor_user_id: req.auth!.userId,
            },
          );
          if (appErr) throw mapPostgresError(appErr);
          journalId = approvedJournalId;
          autoApproved = true;

          const { data: refreshedExp } = await adminClient
            .from('expenses')
            .select('*')
            .eq('id', id)
            .maybeSingle();
          finalExpense = refreshedExp ?? { ...data, status: 'APPROVED' };

          await writeFinanceAudit({
            actorUserId: req.auth!.userId,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'EXPENSE_APPROVAL',
            event: 'EXPENSE_APPROVED',
            module: 'expenses',
            recordId: id,
            afterValue: { journalId, status: 'APPROVED', adminAutoApproved: true },
          });
        }

        res.json({ ok: true, expense: finalExpense, autoApproved, journalId });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expenses/:id/approve',
    requireAuthAndPermission('expenses.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: exp }, { selfApprovalThresholdUsd }] = await Promise.all([
          adminClient
            .from('expenses')
            .select('id, requested_by, amount_usd, expense_date')
            .eq('id', id)
            .maybeSingle(),
          getActiveStoreSettings(),
        ]);
        if (exp) {
          await assertFinancialPeriodOpen(adminClient, exp.expense_date);
          if (exp.requested_by === req.auth!.userId && req.auth!.profile.roleKey === 'admin') {
            assertAal2IfEnforced(req);
          }
          assertSelfApprovalThresholdAllowed({
            requesterId: exp.requested_by,
            approverId: req.auth!.userId,
            approverRoleKey: req.auth!.profile.roleKey,
            amountUsd: Number(exp.amount_usd ?? 0),
            thresholdUsd: selfApprovalThresholdUsd,
          });
        }

        const { data: journalId, error } = await adminClient.rpc('approve_expense_atomic', {
          p_expense_id: id,
          p_actor_user_id: req.auth!.userId,
        });
        if (error) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'EXPENSE_APPROVAL',
          event: 'EXPENSE_APPROVED',
          module: 'expenses',
          recordId: id,
          afterValue: { journalId, status: 'APPROVED' },
        });

        res.json({ ok: true, expenseId: id, journalId });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expenses/:id/reject',
    requireAuthAndPermission('expenses.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(expenseRejectSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: exp } = await adminClient.from('expenses').select('*').eq('id', id).maybeSingle();
        if (!exp) throw new AppError('NOT_FOUND');
        if (exp.requested_by === req.auth!.userId && req.auth!.profile.roleKey !== 'admin') {
          throw new AppError('SELF_APPROVAL_FORBIDDEN');
        }
        if (exp.status !== 'DRAFT' && exp.status !== 'SUBMITTED') {
          throw new AppError('VALIDATION_FAILED', { message: 'Only pending expenses can be rejected.' });
        }

        const { data, error } = await adminClient
          .from('expenses')
          .update({
            status: 'REJECTED',
            rejected_by: req.auth!.userId,
            rejected_at: new Date().toISOString(),
            rejection_reason: body.reason,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'EXPENSE_APPROVAL',
          event: 'EXPENSE_REJECTED',
          module: 'expenses',
          recordId: id,
          afterValue: { status: 'REJECTED', reason: body.reason },
        });

        res.json({ ok: true, expense: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/expenses/:id',
    requireAuthAndPermission('expenses.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(expenseUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: before, error: findErr } = await adminClient
          .from('expenses')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (findErr) throw mapPostgresError(findErr);
        if (!before || (before as { canceled_at?: string | null }).canceled_at) {
          throw new AppError('NOT_FOUND');
        }

        const isAdmin = req.auth!.profile.roleKey === 'admin';
        if (before.requested_by !== req.auth!.userId && !isAdmin) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'You may only edit your own draft or rejected expenses.',
              km: 'អ្នកអាចកែប្រែបានតែសំណើចំណាយ DRAFT ឬ REJECTED របស់ខ្លួនឯងប៉ុណ្ណោះ។',
            },
          });
        }

        if (before.status !== 'DRAFT' && before.status !== 'REJECTED') {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Only DRAFT or REJECTED expenses can be edited. Approved or paid expenses are locked.',
              km: 'អាចកែប្រែបានតែចំណាយ DRAFT ឬ REJECTED ប៉ុណ្ណោះ។ ចំណាយដែលបានអនុម័ត ឬទូទាត់រួចមិនអាចកែបានទេ។',
            },
          });
        }

        if (body.categoryId !== undefined) {
          const { data: cat } = await adminClient
            .from('expense_categories')
            .select('id, is_active')
            .eq('id', body.categoryId)
            .maybeSingle();
          if (!cat || !cat.is_active) {
            throw new AppError('NOT_FOUND', { message: 'Active expense category not found.' });
          }
        }

        const patch: Record<string, unknown> = {
          updated_at: new Date().toISOString(),
        };
        if (body.categoryId !== undefined) patch.category_id = body.categoryId;
        if (body.titleEn !== undefined) patch.title_en = body.titleEn;
        if (body.titleKm !== undefined) patch.title_km = body.titleKm;
        if (body.expenseDate !== undefined) {
          const nextExpenseDateIso = toIsoDate(body.expenseDate);
          await assertFinancialPeriodOpen(adminClient, nextExpenseDateIso);
          patch.expense_date = nextExpenseDateIso;
        }
        if (body.vendorName !== undefined) patch.vendor_name = body.vendorName || null;
        if (body.evidenceUrl !== undefined) patch.evidence_url = body.evidenceUrl || null;
        if (body.notes !== undefined) patch.notes = body.notes || null;

        if (body.currencyCode !== undefined || body.amountOriginal !== undefined) {
          const settings = await getActiveStoreSettings();
          const fx = settings.fxRateUsdToKhr;
          const nextCurrency = (body.currencyCode ?? before.currency_code) as CurrencyCode;
          const nextAmountOriginal = Number(body.amountOriginal ?? before.amount_original);
          const converted = convertTenderToUsd(
            { currencyCode: nextCurrency, amountOriginal: nextAmountOriginal },
            fx,
          );
          patch.currency_code = converted.currencyCode;
          patch.fx_rate_snapshot = fx;
          patch.amount_original = converted.amountOriginal;
          patch.amount_usd = converted.amountUsd;
          patch.outstanding_usd = converted.amountUsd;
        }

        if (before.status === 'REJECTED') {
          patch.status = 'DRAFT';
          patch.rejected_by = null;
          patch.rejected_at = null;
          patch.rejection_reason = null;
        }

        const { data: updated, error: upErr } = await adminClient
          .from('expenses')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();
        if (upErr) throw mapPostgresError(upErr);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'UPDATE',
          event: 'EXPENSE_UPDATE',
          module: 'expenses',
          recordId: id,
          beforeValue: before,
          afterValue: updated,
        });

        res.json({ ok: true, expense: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/expenses/:id',
    requireAuthAndPermission('expenses.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(expenseDeleteSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing, error: findErr } = await adminClient
          .from('expenses')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (findErr) throw mapPostgresError(findErr);
        if (!existing || (existing as { canceled_at?: string | null }).canceled_at) {
          throw new AppError('NOT_FOUND');
        }

        const isAdmin = req.auth!.profile.roleKey === 'admin';
        if (existing.requested_by !== req.auth!.userId && !isAdmin) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'You may only cancel your own draft or rejected expenses.',
              km: 'អ្នកអាចលុបបានតែចំណាយ DRAFT ឬ REJECTED របស់ខ្លួនឯងប៉ុណ្ណោះ។',
            },
          });
        }

        if (existing.status !== 'DRAFT' && existing.status !== 'REJECTED') {
          throw new AppError('REFERENCED_RECORD_PROTECTED', {
            messages: {
              en: 'Only unposted DRAFT or REJECTED expenses can be deleted. Approved expenses are locked in the ledger.',
              km: 'អាចលុបបានតែចំណាយ DRAFT ឬ REJECTED ដែលមិនទាន់ចូលគណនេយ្យប៉ុណ្ណោះ។',
            },
          });
        }

        const { count: allocCount } = await adminClient
          .from('payment_allocations')
          .select('id', { count: 'exact', head: true })
          .eq('expense_id', id);
        if ((allocCount ?? 0) > 0 || Number(existing.paid_usd ?? 0) > 0.001) {
          throw new AppError('REFERENCED_RECORD_PROTECTED');
        }

        const nowIso = new Date().toISOString();
        const { error: cancelErr } = await adminClient
          .from('expenses')
          .update({
            canceled_at: nowIso,
            canceled_by: req.auth!.userId,
            updated_at: nowIso,
          })
          .eq('id', id);

        if (cancelErr) {
          if (
            cancelErr.code === '42703' ||
            cancelErr.code === 'PGRST204' ||
            cancelErr.message?.includes('canceled_at')
          ) {
            const { error: hardDelErr } = await adminClient
              .from('expenses')
              .delete()
              .eq('id', id)
              .in('status', ['DRAFT', 'REJECTED']);
            if (hardDelErr) throw mapPostgresError(hardDelErr);
          } else {
            throw mapPostgresError(cancelErr);
          }
        }

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'DELETE',
          event: 'EXPENSE_CANCELED',
          module: 'expenses',
          recordId: id,
          beforeValue: existing,
          afterValue: { canceled_at: nowIso, reason: body.reason },
        });

        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );
}
