import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { assertSelfApprovalThresholdAllowed } from '@/src/lib/utils/inventory';
import {
  notificationActionSchema,
  notificationPreferencesSchema,
  notificationUpdateSchema,
  parseWithAppError,
  savedSearchFilterCreateSchema,
} from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  approveStockAdjustmentById,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';
import { mapNotificationRow } from './routes-shared';
import { runStuckCodDailyDigest } from './stuck-cod-digest';

export function registerAdminNotificationsAndSearchRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // 1. Notification Center & Real Workflow Actions
  // --------------------------------------------------------------------------
  router.get(
    '/notifications',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const typeFilter = typeof req.query.type === 'string' ? req.query.type.trim() : '';
        const priorityFilter = typeof req.query.priority === 'string' ? req.query.priority.trim() : '';
        const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
        const includeArchived = req.query.archived === 'true';
        const unreadOnly = req.query.unreadOnly === 'true';

        const adminClient = createServerAdminSupabaseClient();
        const [{ data, error }, { data: pref }] = await Promise.all([
          adminClient
            .from('notifications')
            .select('*')
            .is('deleted_at', null)
            .order('created_at', { ascending: false })
            .limit(150),
          adminClient
            .from('notification_preferences')
            .select('*')
            .eq('user_id', auth.userId)
            .maybeSingle(),
        ]);

        if (error) throw mapPostgresError(error);

        const perms = new Set(auth.effectivePermissions);
        const visible = (data ?? [])
          .filter((row) => !row.recipient_user_id || row.recipient_user_id === auth.userId)
          .filter(
            (row) =>
              !row.target_permission ||
              perms.has(row.target_permission as never) ||
              perms.has('settings.manage'),
          )
          .filter((row) => (includeArchived ? true : !row.is_archived))
          .filter((row) => (unreadOnly ? !row.is_read : true))
          .filter((row) => (typeFilter ? row.notification_type === typeFilter : true))
          .filter((row) => (priorityFilter ? row.priority === priorityFilter : true))
          .filter((row) => {
            if (!q) return true;
            return (
              String(row.title_en).toLowerCase().includes(q) ||
              String(row.title_km).toLowerCase().includes(q) ||
              String(row.body_en).toLowerCase().includes(q) ||
              String(row.body_km).toLowerCase().includes(q)
            );
          })
          .map((row) => mapNotificationRow(row as Record<string, unknown>));

        res.json({
          ok: true,
          notifications: visible,
          preferences: pref
            ? {
                userId: pref.user_id,
                inAppEnabled: pref.in_app_enabled,
                emailEnabled: pref.email_enabled,
                enabledTypes: pref.enabled_types,
                minPriority: pref.min_priority,
              }
            : {
                userId: auth.userId,
                inAppEnabled: true,
                emailEnabled: false,
                enabledTypes: [
                  'LOW_STOCK',
                  'OUT_OF_STOCK',
                  'PURCHASE',
                  'STOCK_ADJUSTMENT',
                  'PENDING_EXPENSE_APPROVAL',
                  'SALES',
                  'CUSTOMER_DEBT',
                  'SUPPLIER_PAYMENT',
                  'BACKUP_SUCCESS',
                  'BACKUP_FAILURE',
                  'COD_STUCK_SUMMARY',
                ],
                minPriority: 'LOW',
              },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/notifications/sync-alerts',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const adminClient = createServerAdminSupabaseClient();

        const [
          { data: balances },
          { data: pendingExpenses },
          { data: pendingPos },
          { data: pendingStockAdj },
          { data: overdueCustomers },
          { data: pref },
        ] = await Promise.all([
          adminClient
            .from('inventory_balances')
            .select('id, variant_id, quantity_pcs, stock_condition, product_variants(sku, min_stock_pcs)')
            .eq('stock_condition', 'AVAILABLE'),
          adminClient
            .from('expenses')
            .select('id, expense_number, title_en, title_km, amount_usd')
            .eq('status', 'SUBMITTED')
            .limit(30),
          adminClient
            .from('purchase_orders')
            .select('id, po_number, subtotal_usd')
            .eq('status', 'SUBMITTED')
            .limit(30),
          adminClient
            .from('stock_adjustments')
            .select('id, adjustment_number, notes, reason_snapshot')
            .eq('status', 'PENDING_APPROVAL')
            .limit(30),
          adminClient
            .from('customers')
            .select('id, customer_code, name_en, name_km, outstanding_balance_usd')
            .gt('outstanding_balance_usd', 0)
            .limit(30),
          adminClient
            .from('notification_preferences')
            .select('email_enabled')
            .eq('user_id', auth.userId)
            .maybeSingle(),
        ]);

        const emailRequested = Boolean(pref?.email_enabled);
        const deliveryStatus = emailRequested ? 'PENDING' : 'IN_APP_ONLY';
        const candidates: Array<Record<string, unknown>> = [];

        for (const b of balances ?? []) {
          const qty = Number(b.quantity_pcs ?? 0);
          const vRel = b.product_variants as { sku?: string; min_stock_pcs?: number } | null;
          const threshold = Number(vRel?.min_stock_pcs ?? 5);
          const sku = vRel?.sku ?? b.variant_id.slice(0, 8);
          if (qty === 0) {
            candidates.push({
              target_permission: 'inventory.view',
              notification_type: 'OUT_OF_STOCK',
              priority: 'CRITICAL',
              group_key: 'STOCK',
              dedupe_key: `OUT_OF_STOCK:${b.id}`,
              title_en: `Out of Stock: ${sku}`,
              title_km: `អស់ស្តុក៖ ${sku}`,
              body_en: `Variant ${sku} has 0 PCS available in WH-MAIN.`,
              body_km: `ទំនិញ ${sku} មានស្តុក 0 PCS នៅ WH-MAIN។`,
              entity_type: 'INVENTORY_BALANCE',
              entity_id: b.id,
              action_status: 'NONE',
              email_requested: emailRequested,
              delivery_status: deliveryStatus,
            });
          } else if (qty <= threshold) {
            candidates.push({
              target_permission: 'inventory.view',
              notification_type: 'LOW_STOCK',
              priority: 'HIGH',
              group_key: 'STOCK',
              dedupe_key: `LOW_STOCK:${b.id}`,
              title_en: `Low Stock Alert: ${sku}`,
              title_km: `ស្តុកទាប៖ ${sku}`,
              body_en: `Variant ${sku} has ${qty} PCS left (threshold: ${threshold}).`,
              body_km: `ទំនិញ ${sku} នៅសល់ ${qty} PCS (កម្រិតកំណត់ ${threshold})។`,
              entity_type: 'INVENTORY_BALANCE',
              entity_id: b.id,
              action_status: 'NONE',
              email_requested: emailRequested,
              delivery_status: deliveryStatus,
            });
          }
        }

        for (const ex of pendingExpenses ?? []) {
          candidates.push({
            target_permission: 'expenses.approve',
            notification_type: 'PENDING_EXPENSE_APPROVAL',
            priority: 'HIGH',
            group_key: 'EXPENSE_APPROVALS',
            dedupe_key: `EXPENSE_PENDING:${ex.id}`,
            title_en: `Expense Approval Needed: ${ex.expense_number}`,
            title_km: `រង់ចាំអនុម័តចំណាយ៖ ${ex.expense_number}`,
            body_en: `${ex.title_en} ($${Number(ex.amount_usd ?? 0).toFixed(2)})`,
            body_km: `${ex.title_km} ($${Number(ex.amount_usd ?? 0).toFixed(2)})`,
            entity_type: 'EXPENSE',
            entity_id: ex.id,
            action_status: 'PENDING',
            email_requested: emailRequested,
            delivery_status: deliveryStatus,
          });
        }

        for (const po of pendingPos ?? []) {
          candidates.push({
            target_permission: 'purchases.approve',
            notification_type: 'PURCHASE',
            priority: 'NORMAL',
            group_key: 'PURCHASING',
            dedupe_key: `PO_PENDING:${po.id}`,
            title_en: `PO Pending Approval: ${po.po_number}`,
            title_km: `PO រង់ចាំអនុម័ត៖ ${po.po_number}`,
            body_en: `Purchase Order ${po.po_number} ($${Number(po.subtotal_usd ?? 0).toFixed(2)}) awaiting approval.`,
            body_km: `ការបញ្ជាទិញ ${po.po_number} ($${Number(po.subtotal_usd ?? 0).toFixed(2)}) រង់ចាំការអនុម័ត។`,
            entity_type: 'PURCHASE_ORDER',
            entity_id: po.id,
            action_status: 'PENDING',
            email_requested: emailRequested,
            delivery_status: deliveryStatus,
          });
        }

        for (const sa of pendingStockAdj ?? []) {
          const reasonSnap = (sa.reason_snapshot ?? null) as {
            name_en?: string;
            name_km?: string;
          } | null;
          const bodyEn = sa.notes || reasonSnap?.name_en || 'Pending manager approval.';
          const bodyKm = sa.notes || reasonSnap?.name_km || 'រង់ចាំការអនុម័តពីអ្នកគ្រប់គ្រង។';
          candidates.push({
            target_permission: 'inventory.approve',
            notification_type: 'STOCK_ADJUSTMENT',
            priority: 'NORMAL',
            group_key: 'STOCK',
            dedupe_key: `STOCK_ADJ_PENDING:${sa.id}`,
            title_en: `Stock Adjustment Pending: ${sa.adjustment_number}`,
            title_km: `កែតម្រូវស្តុករង់ចាំអនុម័ត៖ ${sa.adjustment_number}`,
            body_en: bodyEn,
            body_km: bodyKm,
            entity_type: 'STOCK_ADJUSTMENT',
            entity_id: sa.id,
            action_status: 'PENDING',
            email_requested: emailRequested,
            delivery_status: deliveryStatus,
          });
        }

        for (const cu of overdueCustomers ?? []) {
          candidates.push({
            target_permission: 'pos.access',
            notification_type: 'CUSTOMER_DEBT',
            priority: 'NORMAL',
            group_key: 'RECEIVABLES',
            dedupe_key: `CUSTOMER_DEBT:${cu.id}`,
            title_en: `Outstanding Debt: ${cu.name_en}`,
            title_km: `បំណុលអតិថិជន៖ ${cu.name_km}`,
            body_en: `${cu.customer_code} owes $${Number(cu.outstanding_balance_usd ?? 0).toFixed(2)}.`,
            body_km: `${cu.customer_code} ជំពាក់ $${Number(cu.outstanding_balance_usd ?? 0).toFixed(2)}។`,
            entity_type: 'CUSTOMER',
            entity_id: cu.id,
            action_status: 'NONE',
            email_requested: false,
            delivery_status: 'IN_APP_ONLY',
          });
        }

        let created = 0;
        if (candidates.length > 0) {
          const { data: upserted } = await adminClient
            .from('notifications')
            .upsert(candidates, { onConflict: 'dedupe_key', ignoreDuplicates: true })
            .select('id');
          created = upserted?.length ?? 0;
        }

        const stuckCodResult = await runStuckCodDailyDigest({
          adminClient,
          emailRequested,
          dispatchExternal: false,
        });
        const checkedCount =
          candidates.length + (stuckCodResult.summary.totalCount > 0 ? 1 : 0);
        const syncedCount = created + (stuckCodResult.notificationCreated ? 1 : 0);

        res.json({
          ok: true,
          syncedCount,
          checkedCount,
          stuckCodSummary: stuckCodResult.summary,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/notifications/:id',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(notificationUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing } = await adminClient
          .from('notifications')
          .select('id, recipient_user_id, target_permission')
          .eq('id', id)
          .is('deleted_at', null)
          .maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');

        const perms = new Set(auth.effectivePermissions);
        const isAllowedRecipient =
          !existing.recipient_user_id || existing.recipient_user_id === auth.userId;
        const hasPerm =
          !existing.target_permission ||
          perms.has(existing.target_permission as never) ||
          perms.has('settings.manage');
        if (!isAllowedRecipient || !hasPerm) {
          throw new AppError('AUTH_FORBIDDEN');
        }

        const updates: Record<string, unknown> = {};
        if (body.isRead !== undefined) {
          updates.is_read = body.isRead;
          updates.read_at = body.isRead ? new Date().toISOString() : null;
        }
        if (body.isArchived !== undefined) {
          updates.is_archived = body.isArchived;
        }
        if (body.softDelete) {
          updates.deleted_at = new Date().toISOString();
        }

        const { data, error } = await adminClient
          .from('notifications')
          .update(updates)
          .eq('id', id)
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError('NOT_FOUND');

        res.json({ ok: true, notification: mapNotificationRow(data as Record<string, unknown>) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/notifications/mark-all-read',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const adminClient = createServerAdminSupabaseClient();
        const { error } = await adminClient
          .from('notifications')
          .update({ is_read: true, read_at: new Date().toISOString() })
          .is('deleted_at', null)
          .eq('is_read', false)
          .or(`recipient_user_id.is.null,recipient_user_id.eq.${auth.userId}`);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/notifications/preferences',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(notificationPreferencesSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { error } = await adminClient.from('notification_preferences').upsert(
          {
            user_id: auth.userId,
            in_app_enabled: body.inAppEnabled,
            email_enabled: body.emailEnabled,
            enabled_types: body.enabledTypes,
            min_priority: body.minPriority,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'user_id' },
        );
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, preferences: { userId: auth.userId, ...body } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/notifications/:id/retry-email',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: notif } = await adminClient
          .from('notifications')
          .select('*')
          .eq('id', id)
          .is('deleted_at', null)
          .maybeSingle();
        if (!notif) throw new AppError('NOT_FOUND');

        const perms = new Set(auth.effectivePermissions);
        const isAllowedRecipient =
          !notif.recipient_user_id || notif.recipient_user_id === auth.userId;
        const hasPerm =
          !notif.target_permission ||
          perms.has(notif.target_permission as never) ||
          perms.has('settings.manage');
        if (!isAllowedRecipient || !hasPerm) {
          throw new AppError('AUTH_FORBIDDEN');
        }

        const webhookUrl = process.env.NOTIFICATION_EMAIL_WEBHOOK_URL?.trim();
        let nextStatus: 'SENT' | 'FAILED' = 'FAILED';
        let lastError: string | null = 'No external email provider configured (NOTIFICATION_EMAIL_WEBHOOK_URL unset).';

        if (webhookUrl) {
          try {
            const resp = await fetch(webhookUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                notificationId: notif.id,
                titleEn: notif.title_en,
                bodyEn: notif.body_en,
                priority: notif.priority,
              }),
            });
            if (resp.ok) {
              nextStatus = 'SENT';
              lastError = null;
            } else {
              lastError = `Webhook returned HTTP ${resp.status}`;
            }
          } catch (err) {
            lastError = err instanceof Error ? err.message : 'Email dispatch failed';
          }
        }

        const { data: updated, error } = await adminClient
          .from('notifications')
          .update({
            email_requested: true,
            delivery_status: nextStatus,
            retry_count: Number(notif.retry_count ?? 0) + 1,
            last_error: lastError,
          })
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        res.json({ ok: true, notification: mapNotificationRow(updated as Record<string, unknown>) });
      } catch (err) {
        next(err);
      }
    },
  );

  // Notification Approve / Reject Action Buttons — invokes real business workflows without bypassing rules
  router.post(
    '/notifications/:id/action',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(notificationActionSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: notif } = await adminClient
          .from('notifications')
          .select('*')
          .eq('id', id)
          .is('deleted_at', null)
          .maybeSingle();

        if (!notif) throw new AppError('NOT_FOUND');
        if (notif.action_status !== 'PENDING' || !notif.entity_id || !notif.entity_type) {
          throw new AppError('CONFLICT_DUPLICATE', {
            message: 'This notification has already been actioned or has no pending workflow.',
          });
        }

        const perms = new Set(auth.effectivePermissions);
        const isAdmin = auth.profile.roleKey === 'admin';
        const targetId = String(notif.entity_id);

        if (notif.entity_type === 'EXPENSE') {
          if (!perms.has('expenses.approve')) throw new AppError('AUTH_FORBIDDEN');
          if (body.decision === 'APPROVE') {
            const [{ data: exp }, { selfApprovalThresholdUsd }] = await Promise.all([
              adminClient.from('expenses').select('id, requested_by, amount_usd').eq('id', targetId).maybeSingle(),
              getActiveStoreSettings(),
            ]);
            if (exp) {
              if (exp.requested_by === auth.userId && isAdmin) {
                assertAal2IfEnforced(req);
              }
              assertSelfApprovalThresholdAllowed({
                requesterId: exp.requested_by,
                approverId: auth.userId,
                approverRoleKey: auth.profile.roleKey,
                amountUsd: Number(exp.amount_usd ?? 0),
                thresholdUsd: selfApprovalThresholdUsd,
              });
            }
            const { error } = await adminClient.rpc('approve_expense_atomic', {
              p_expense_id: targetId,
              p_actor_user_id: auth.userId,
            });
            if (error) throw mapPostgresError(error);
          } else {
            const { data: exp } = await adminClient.from('expenses').select('*').eq('id', targetId).maybeSingle();
            if (!exp) throw new AppError('NOT_FOUND');
            if (exp.requested_by === auth.userId && !isAdmin) throw new AppError('SELF_APPROVAL_FORBIDDEN');
            if (exp.status !== 'DRAFT' && exp.status !== 'SUBMITTED') {
              throw new AppError('CONFLICT_DUPLICATE', { message: 'Expense already processed.' });
            }
            const { error } = await adminClient
              .from('expenses')
              .update({
                status: 'REJECTED',
                rejected_by: auth.userId,
                rejected_at: new Date().toISOString(),
                rejection_reason: body.reason || 'Rejected from Notification Center',
              })
              .eq('id', targetId);
            if (error) throw mapPostgresError(error);
          }
          await writePhase3Audit({
            actorUserId: auth.userId,
            action: 'EXPENSE_APPROVAL',
            module: 'expenses',
            recordId: targetId,
            afterValue: { decision: body.decision, via: 'notification_center' },
          });
        } else if (notif.entity_type === 'PURCHASE_ORDER') {
          if (!perms.has('purchases.approve')) throw new AppError('AUTH_FORBIDDEN');
          if (body.decision === 'APPROVE') {
            const [{ data: po }, { selfApprovalThresholdUsd }] = await Promise.all([
              adminClient.from('purchase_orders').select('id, created_by, subtotal_usd').eq('id', targetId).maybeSingle(),
              getActiveStoreSettings(),
            ]);
            if (po) {
              if (po.created_by === auth.userId && isAdmin) {
                assertAal2IfEnforced(req);
              }
              assertSelfApprovalThresholdAllowed({
                requesterId: po.created_by,
                approverId: auth.userId,
                approverRoleKey: auth.profile.roleKey,
                amountUsd: Number(po.subtotal_usd ?? 0),
                thresholdUsd: selfApprovalThresholdUsd,
              });
            }
            const { error } = await adminClient.rpc('approve_purchase_order', {
              p_po_id: targetId,
              p_actor_user_id: auth.userId,
            });
            if (error) throw mapPostgresError(error);
          } else {
            const { data: po } = await adminClient.from('purchase_orders').select('*').eq('id', targetId).maybeSingle();
            if (!po) throw new AppError('NOT_FOUND');
            if (po.created_by === auth.userId && !isAdmin) throw new AppError('SELF_APPROVAL_FORBIDDEN');
            if (po.status !== 'SUBMITTED' && po.status !== 'DRAFT') {
              throw new AppError('CONFLICT_DUPLICATE', { message: 'PO already processed.' });
            }
            const { error } = await adminClient
              .from('purchase_orders')
              .update({
                status: 'REJECTED',
                rejected_by: auth.userId,
                rejected_at: new Date().toISOString(),
                rejection_reason: body.reason || 'Rejected via Notification Center',
                notes: body.reason || po.notes,
              })
              .eq('id', targetId);
            if (error) throw mapPostgresError(error);
          }
          await writePhase3Audit({
            actorUserId: auth.userId,
            action: 'PURCHASE',
            module: 'purchasing',
            recordId: targetId,
            afterValue: { decision: body.decision, via: 'notification_center' },
          });
        } else if (notif.entity_type === 'STOCK_ADJUSTMENT') {
          if (!perms.has('inventory.approve')) throw new AppError('AUTH_FORBIDDEN');
          if (body.decision === 'APPROVE') {
            if (isAdmin) {
              const { data: adjMeta } = await adminClient
                .from('stock_adjustments')
                .select('requested_by')
                .eq('id', targetId)
                .maybeSingle();
              if (adjMeta?.requested_by === auth.userId) {
                assertAal2IfEnforced(req);
              }
            }
            await approveStockAdjustmentById({
              adjustmentId: targetId,
              approverUserId: auth.userId,
              approverRoleKey: auth.profile.roleKey,
              via: 'notification_center',
            });
          } else {
            const { data: adj } = await adminClient.from('stock_adjustments').select('*').eq('id', targetId).maybeSingle();
            if (!adj) throw new AppError('NOT_FOUND');
            if (adj.requested_by === auth.userId && !isAdmin) throw new AppError('SELF_APPROVAL_FORBIDDEN');
            if (adj.status !== 'PENDING_APPROVAL') {
              throw new AppError('CONFLICT_DUPLICATE', { message: 'Stock adjustment already processed.' });
            }
            const { error } = await adminClient
              .from('stock_adjustments')
              .update({
                status: 'REJECTED',
                rejected_by: auth.userId,
                rejected_at: new Date().toISOString(),
                rejection_reason: body.reason || 'Rejected via Notification Center',
              })
              .eq('id', targetId);
            if (error) throw mapPostgresError(error);
            await writePhase3Audit({
              actorUserId: auth.userId,
              action: 'STOCK_ADJUSTMENT',
              module: 'inventory',
              recordId: targetId,
              afterValue: { decision: body.decision, via: 'notification_center' },
            });
          }
        } else {
          throw new AppError('VALIDATION_FAILED', { message: 'Unsupported workflow notification type.' });
        }

        const nextStatus = body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        const { data: updated, error: updErr } = await adminClient
          .from('notifications')
          .update({
            action_status: nextStatus,
            actioned_by: auth.userId,
            actioned_at: new Date().toISOString(),
            is_read: true,
            read_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select('*')
          .single();
        if (updErr) throw mapPostgresError(updErr);

        res.json({ ok: true, notification: mapNotificationRow(updated as Record<string, unknown>) });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 2. Global Search + History + Saved Filters (Permission-Filtered)
  // --------------------------------------------------------------------------
  router.get(
    '/search',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
        const scope = typeof req.query.scope === 'string' ? req.query.scope.trim().toUpperCase() : 'ALL';
        const recordHistory = req.query.saveHistory !== 'false' && q.length >= 2;
        if (!q) {
          res.json({ ok: true, results: [] });
          return;
        }

        const term = q.toLowerCase();
        const perms = new Set(auth.effectivePermissions);
        const adminClient = createServerAdminSupabaseClient();
        const results: Array<{
          category: string;
          id: string;
          code: string;
          titleEn: string;
          titleKm: string;
          subtitle: string;
        }> = [];

        if ((scope === 'ALL' || scope === 'PRODUCTS') && perms.has('products.view')) {
          const [{ data: prods }, { data: vars }] = await Promise.all([
            adminClient.from('products').select('id, sku, barcode, name_en, name_km').limit(300),
            adminClient.from('product_variants').select('id, product_id, sku').limit(500),
          ]);
          for (const p of prods ?? []) {
            if (
              p.sku.toLowerCase().includes(term) ||
              (p.barcode ?? '').toLowerCase().includes(term) ||
              p.name_en.toLowerCase().includes(term) ||
              p.name_km.toLowerCase().includes(term)
            ) {
              results.push({
                category: 'PRODUCT',
                id: p.id,
                code: p.sku,
                titleEn: p.name_en,
                titleKm: p.name_km,
                subtitle: p.barcode ? `Barcode: ${p.barcode}` : 'Product',
              });
            }
          }
          for (const v of vars ?? []) {
            if (v.sku.toLowerCase().includes(term)) {
              results.push({
                category: 'VARIANT',
                id: v.id,
                code: v.sku,
                titleEn: `Variant ${v.sku}`,
                titleKm: `Variant ${v.sku}`,
                subtitle: 'SKU Variant',
              });
            }
          }
        }

        if ((scope === 'ALL' || scope === 'CUSTOMERS') && perms.has('pos.access')) {
          const { data: custs } = await adminClient
            .from('customers')
            .select('id, customer_code, name_en, name_km, phone')
            .limit(300);
          for (const c of custs ?? []) {
            if (
              c.customer_code.toLowerCase().includes(term) ||
              c.name_en.toLowerCase().includes(term) ||
              c.name_km.toLowerCase().includes(term) ||
              (c.phone ?? '').toLowerCase().includes(term)
            ) {
              results.push({
                category: 'CUSTOMER',
                id: c.id,
                code: c.customer_code,
                titleEn: c.name_en,
                titleKm: c.name_km,
                subtitle: c.phone ?? 'Customer',
              });
            }
          }
        }

        if ((scope === 'ALL' || scope === 'SUPPLIERS') && perms.has('purchases.view')) {
          const { data: sups } = await adminClient
            .from('suppliers')
            .select('id, code, name_en, name_km, phone')
            .limit(300);
          for (const s of sups ?? []) {
            if (
              s.code.toLowerCase().includes(term) ||
              s.name_en.toLowerCase().includes(term) ||
              s.name_km.toLowerCase().includes(term) ||
              (s.phone ?? '').toLowerCase().includes(term)
            ) {
              results.push({
                category: 'SUPPLIER',
                id: s.id,
                code: s.code,
                titleEn: s.name_en,
                titleKm: s.name_km,
                subtitle: s.phone ?? 'Supplier',
              });
            }
          }
        }

        if ((scope === 'ALL' || scope === 'SALES' || scope === 'DOCUMENTS') && perms.has('pos.access')) {
          const { data: sales } = await adminClient
            .from('sales')
            .select('id, invoice_number, seller_name_snapshot, total_usd, status')
            .order('created_at', { ascending: false })
            .limit(300);
          for (const s of sales ?? []) {
            if (s.invoice_number.toLowerCase().includes(term)) {
              results.push({
                category: 'SALE_INVOICE',
                id: s.id,
                code: s.invoice_number,
                titleEn: `Invoice ${s.invoice_number} ($${Number(s.total_usd).toFixed(2)})`,
                titleKm: `វិក្កយបត្រ ${s.invoice_number} ($${Number(s.total_usd).toFixed(2)})`,
                subtitle: `${s.status} · ${s.seller_name_snapshot ?? 'Staff'}`,
              });
            }
          }
        }

        if ((scope === 'ALL' || scope === 'PURCHASES' || scope === 'DOCUMENTS') && perms.has('purchases.view')) {
          const { data: pos } = await adminClient
            .from('purchase_orders')
            .select('id, po_number, subtotal_usd, status')
            .order('created_at', { ascending: false })
            .limit(300);
          for (const po of pos ?? []) {
            if (po.po_number.toLowerCase().includes(term)) {
              results.push({
                category: 'PURCHASE_ORDER',
                id: po.id,
                code: po.po_number,
                titleEn: `PO ${po.po_number} ($${Number(po.subtotal_usd).toFixed(2)})`,
                titleKm: `PO ${po.po_number} ($${Number(po.subtotal_usd).toFixed(2)})`,
                subtitle: po.status,
              });
            }
          }
        }

        if ((scope === 'ALL' || scope === 'DOCUMENTS') && (perms.has('expenses.create') || perms.has('expenses.approve'))) {
          const { data: exps } = await adminClient
            .from('expenses')
            .select('id, expense_number, title_en, title_km, amount_usd, status')
            .order('created_at', { ascending: false })
            .limit(200);
          for (const ex of exps ?? []) {
            if (
              ex.expense_number.toLowerCase().includes(term) ||
              ex.title_en.toLowerCase().includes(term) ||
              ex.title_km.toLowerCase().includes(term)
            ) {
              results.push({
                category: 'EXPENSE',
                id: ex.id,
                code: ex.expense_number,
                titleEn: `${ex.expense_number} — ${ex.title_en}`,
                titleKm: `${ex.expense_number} — ${ex.title_km}`,
                subtitle: `${ex.status} · $${Number(ex.amount_usd).toFixed(2)}`,
              });
            }
          }
        }

        if (recordHistory) {
          await adminClient.from('search_history').insert({
            user_id: auth.userId,
            query_text: q,
            entity_scope: scope,
            result_count: results.length,
          });
        }

        res.json({ ok: true, results: results.slice(0, 80) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/search/history',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: history }, { data: saved }] = await Promise.all([
          adminClient
            .from('search_history')
            .select('*')
            .eq('user_id', auth.userId)
            .order('created_at', { ascending: false })
            .limit(25),
          adminClient
            .from('saved_search_filters')
            .select('*')
            .eq('user_id', auth.userId)
            .order('created_at', { ascending: false }),
        ]);
        res.json({ ok: true, history: history ?? [], savedFilters: saved ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/search/history',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        await adminClient.from('search_history').delete().eq('user_id', req.auth!.userId);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/search/saved-filters',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(savedSearchFilterCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('saved_search_filters')
          .upsert(
            {
              user_id: req.auth!.userId,
              filter_name: body.filterName,
              query_text: body.queryText,
              entity_scope: body.entityScope,
              filters: body.filters,
            },
            { onConflict: 'user_id,filter_name' },
          )
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);
        res.status(201).json({ ok: true, savedFilter: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/search/saved-filters/:id',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        await adminClient
          .from('saved_search_filters')
          .delete()
          .eq('id', id)
          .eq('user_id', req.auth!.userId);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );
}
