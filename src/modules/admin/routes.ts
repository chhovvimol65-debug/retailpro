import crypto from 'node:crypto';
import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { resolvePublicSupabaseFromRecord } from '@/src/lib/supabase/public-env';
import { assertSelfApprovalThresholdAllowed } from '@/src/lib/utils/inventory';
import {
  createServerAdminSupabaseClient,
  getServerSupabaseConfigStatus,
} from '@/src/lib/supabase/server';
import {
  evaluateDeploymentReadiness,
  evaluateInventoryReconciliation,
  evaluateJournalReconciliation,
  evaluateSalesArApReconciliation,
} from '@/src/lib/utils/reconciliation';
import {
  computeSha256Hex,
  formatDocumentSequencePreview,
  sanitizeStorageFilename,
  validateBackupForRestore,
  validateFileUploadPolicy,
  validateUploadedFileContent,
} from '@/src/lib/utils/reports';
import {
  backupCreateSchema,
  backupRestoreSchema,
  backupScheduleUpdateSchema,
  documentSequenceUpdateSchema,
  fileConfirmUploadSchema,
  fileSignedUploadUrlSchema,
  fileUploadPayloadSchema,
  notificationActionSchema,
  notificationPreferencesSchema,
  notificationUpdateSchema,
  parseWithAppError,
  savedSearchFilterCreateSchema,
  storageSettingsUpdateSchema,
  systemSettingsUpdateSchema,
} from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  approveStockAdjustmentById,
  getActiveStoreSettings,
  invalidateStoreSettingsCache,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';

function mapNotificationRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    recipientUserId: (row.recipient_user_id as string | null) ?? null,
    targetPermission: (row.target_permission as string | null) ?? null,
    notificationType: String(row.notification_type),
    priority: String(row.priority),
    groupKey: String(row.group_key),
    titleEn: String(row.title_en),
    titleKm: String(row.title_km),
    bodyEn: String(row.body_en),
    bodyKm: String(row.body_km),
    entityType: (row.entity_type as string | null) ?? null,
    entityId: (row.entity_id as string | null) ?? null,
    actionStatus: String(row.action_status ?? 'NONE'),
    actionedBy: (row.actioned_by as string | null) ?? null,
    actionedAt: (row.actioned_at as string | null) ?? null,
    emailRequested: Boolean(row.email_requested),
    deliveryStatus: String(row.delivery_status ?? 'IN_APP_ONLY'),
    retryCount: Number(row.retry_count ?? 0),
    lastError: (row.last_error as string | null) ?? null,
    isRead: Boolean(row.is_read),
    readAt: (row.read_at as string | null) ?? null,
    isArchived: Boolean(row.is_archived),
    createdAt: String(row.created_at),
  };
}

export function createPhase7AdminRouter(): Router {
  const router = Router();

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

        res.json({ ok: true, syncedCount: created, checkedCount: candidates.length });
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

  // --------------------------------------------------------------------------
  // 3. Private File Management & Signed URLs
  // --------------------------------------------------------------------------
  router.get(
    '/files/settings',
    requireAuthAndPermission(),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('file_storage_settings')
          .select('*')
          .eq('id', 1)
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          settings: data
            ? {
                privateBucketName: data.private_bucket_name,
                allowedMimeTypes: data.allowed_mime_types,
                maxFileSizeBytes: Number(data.max_file_size_bytes),
                uploadPermission: data.upload_permission,
                viewPermission: data.view_permission,
                downloadPermission: data.download_permission,
                signedUrlTtlSeconds: Number(data.signed_url_ttl_seconds),
              }
            : {
                privateBucketName: 'retailpro-private',
                allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
                maxFileSizeBytes: 5_242_880,
                uploadPermission: 'products.edit',
                viewPermission: 'products.view',
                downloadPermission: 'reports.export',
                signedUrlTtlSeconds: 300,
              },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/files/settings',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(storageSettingsUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('file_storage_settings')
          .upsert(
            {
              id: 1,
              private_bucket_name: 'retailpro-private',
              allowed_mime_types: body.allowedMimeTypes,
              max_file_size_bytes: body.maxFileSizeBytes,
              upload_permission: body.uploadPermission,
              view_permission: body.viewPermission,
              download_permission: body.downloadPermission,
              signed_url_ttl_seconds: body.signedUrlTtlSeconds,
              updated_by: req.auth!.userId,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'id' },
          )
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'SETTINGS_CHANGE',
          module: 'storage',
          recordId: 'file_storage_settings',
          afterValue: body,
        });

        res.json({ ok: true, settings: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/files',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const adminClient = createServerAdminSupabaseClient();
        const { data: policy } = await adminClient.from('file_storage_settings').select('view_permission').eq('id', 1).maybeSingle();
        const requiredPerm = policy?.view_permission ?? 'products.view';
        if (
          !auth.effectivePermissions.includes(requiredPerm as never) &&
          !auth.effectivePermissions.includes('settings.manage')
        ) {
          throw new AppError('AUTH_FORBIDDEN');
        }

        const { data, error } = await adminClient
          .from('file_metadata')
          .select('*')
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(100);
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          files: (data ?? []).map((f) => ({
            id: f.id,
            bucketName: f.bucket_name,
            storagePath: f.storage_path,
            originalFilename: f.original_filename,
            mimeType: f.mime_type,
            sizeBytes: Number(f.size_bytes),
            entityType: f.entity_type,
            entityId: f.entity_id,
            notes: f.notes ?? null,
            isPrivate: f.is_private,
            uploadedBy: f.uploaded_by,
            createdAt: f.created_at,
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  const DEFAULT_ALLOWED_MIMES = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/pdf',
  ];

  async function loadUploadPolicyAndAuthorize(req: AuthenticatedRequest) {
    const auth = req.auth!;
    const adminClient = createServerAdminSupabaseClient();
    const { data: policy } = await adminClient
      .from('file_storage_settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle();

    const uploadPerm = policy?.upload_permission ?? 'products.edit';
    if (
      !auth.effectivePermissions.includes(uploadPerm as never) &&
      !auth.effectivePermissions.includes('settings.manage')
    ) {
      throw new AppError('AUTH_FORBIDDEN');
    }

    const allowedMimeTypes = policy?.allowed_mime_types ?? DEFAULT_ALLOWED_MIMES;
    const maxFileSizeBytes = Number(policy?.max_file_size_bytes ?? 5_242_880);
    const bucketName = policy?.private_bucket_name ?? 'retailpro-private';

    return { auth, adminClient, allowedMimeTypes, maxFileSizeBytes, bucketName };
  }

  async function ensurePrivateStorageBucket(
    adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
    bucketName: string,
  ) {
    const { data: buckets } = await adminClient.storage.listBuckets();
    if (!buckets?.some((b) => b.name === bucketName)) {
      await adminClient.storage.createBucket(bucketName, { public: false });
    }
  }

  router.post(
    '/files/signed-upload-url',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(fileSignedUploadUrlSchema, req.body);
        const { adminClient, allowedMimeTypes, maxFileSizeBytes, bucketName } =
          await loadUploadPolicyAndAuthorize(req);

        const policyCheck = validateFileUploadPolicy({
          mimeType: body.mimeType,
          sizeBytes: body.sizeBytes,
          allowedMimeTypes,
          maxFileSizeBytes,
        });
        if (!policyCheck.ok) {
          throw new AppError(policyCheck.reason ?? 'VALIDATION_FAILED');
        }

        await ensurePrivateStorageBucket(adminClient, bucketName);

        const safeName = sanitizeStorageFilename(body.originalFilename);
        const storagePath = `${body.entityType.toLowerCase()}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${safeName}`;

        const { data: signed, error: signedErr } = await adminClient.storage
          .from(bucketName)
          .createSignedUploadUrl(storagePath);

        if (signedErr || !signed?.signedUrl || !signed?.token) {
          throw new AppError('INTERNAL_ERROR', {
            message: signedErr?.message ?? 'Signed upload URL generation failed.',
            cause: signedErr,
          });
        }

        res.json({
          ok: true,
          bucketName,
          storagePath: signed.path || storagePath,
          token: signed.token,
          signedUrl: signed.signedUrl,
          originalFilename: safeName,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/files/confirm-upload',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(fileConfirmUploadSchema, req.body);
        const { auth, adminClient, allowedMimeTypes, maxFileSizeBytes, bucketName } =
          await loadUploadPolicyAndAuthorize(req);

        const expectedPrefix = `${body.entityType.toLowerCase()}/`;
        if (
          !body.storagePath.startsWith(expectedPrefix) ||
          body.storagePath.includes('..') ||
          body.storagePath.includes('\\') ||
          body.storagePath.startsWith('/')
        ) {
          throw new AppError('VALIDATION_FAILED', {
            message: 'Invalid storage object path.',
          });
        }

        const { data: downloadedBlob, error: downloadErr } = await adminClient.storage
          .from(bucketName)
          .download(body.storagePath);

        if (downloadErr || !downloadedBlob) {
          throw new AppError('NOT_FOUND', {
            message: downloadErr?.message ?? 'Uploaded file object was not found in storage.',
          });
        }

        const fileBuffer = Buffer.from(await downloadedBlob.arrayBuffer());
        const contentCheck = validateUploadedFileContent({
          buffer: fileBuffer,
          declaredMimeType: body.mimeType,
          allowedMimeTypes,
          maxFileSizeBytes,
        });

        if (!contentCheck.ok || !contentCheck.detectedMimeType) {
          await adminClient.storage.from(bucketName).remove([body.storagePath]);
          throw new AppError(contentCheck.reason ?? 'FILE_TYPE_NOT_ALLOWED');
        }

        const safeName = sanitizeStorageFilename(body.originalFilename);
        const { data: meta, error: metaErr } = await adminClient
          .from('file_metadata')
          .insert({
            bucket_name: bucketName,
            storage_path: body.storagePath,
            original_filename: safeName,
            mime_type: contentCheck.detectedMimeType,
            size_bytes: fileBuffer.byteLength,
            entity_type: body.entityType,
            entity_id: body.entityId || null,
            notes: body.notes || null,
            is_private: true,
            uploaded_by: auth.userId,
          })
          .select('*')
          .single();
        if (metaErr || !meta) {
          await adminClient.storage.from(bucketName).remove([body.storagePath]);
          throw mapPostgresError(metaErr);
        }

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'FILE_UPLOAD',
          module: 'storage',
          recordId: meta.id,
          afterValue: {
            filename: safeName,
            mimeType: contentCheck.detectedMimeType,
            sizeBytes: fileBuffer.byteLength,
            entityType: body.entityType,
            signedDirectUpload: true,
          },
        });

        res.status(201).json({ ok: true, file: meta });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/files/upload',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        res.setHeader('Deprecation', 'true');
        res.setHeader('Link', '</api/files/signed-upload-url>; rel="successor-version"');
        const body = parseWithAppError(fileUploadPayloadSchema, req.body);
        const { auth, adminClient, allowedMimeTypes, maxFileSizeBytes, bucketName } =
          await loadUploadPolicyAndAuthorize(req);

        const cleanBase64 = body.base64Content.includes(',')
          ? body.base64Content.split(',')[1] ?? ''
          : body.base64Content;
        const fileBuffer = Buffer.from(cleanBase64, 'base64');

        const contentCheck = validateUploadedFileContent({
          buffer: fileBuffer,
          declaredMimeType: body.mimeType,
          allowedMimeTypes,
          maxFileSizeBytes,
        });

        if (!contentCheck.ok || !contentCheck.detectedMimeType) {
          throw new AppError(contentCheck.reason ?? 'VALIDATION_FAILED');
        }

        await ensurePrivateStorageBucket(adminClient, bucketName);

        const safeName = sanitizeStorageFilename(body.originalFilename);
        const storagePath = `${body.entityType.toLowerCase()}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${safeName}`;

        const { error: uploadErr } = await adminClient.storage
          .from(bucketName)
          .upload(storagePath, fileBuffer, {
            contentType: contentCheck.detectedMimeType,
            upsert: false,
          });
        if (uploadErr) {
          throw new AppError('INTERNAL_ERROR', { message: uploadErr.message, cause: uploadErr });
        }

        const { data: meta, error: metaErr } = await adminClient
          .from('file_metadata')
          .insert({
            bucket_name: bucketName,
            storage_path: storagePath,
            original_filename: safeName,
            mime_type: contentCheck.detectedMimeType,
            size_bytes: fileBuffer.byteLength,
            entity_type: body.entityType,
            entity_id: body.entityId || null,
            notes: body.notes || null,
            is_private: true,
            uploaded_by: auth.userId,
          })
          .select('*')
          .single();
        if (metaErr || !meta) throw mapPostgresError(metaErr);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'FILE_UPLOAD',
          module: 'storage',
          recordId: meta.id,
          afterValue: {
            filename: safeName,
            mimeType: contentCheck.detectedMimeType,
            sizeBytes: fileBuffer.byteLength,
            entityType: body.entityType,
          },
        });

        res.status(201).json({ ok: true, file: meta });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/files/:id/signed-url',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: file }, { data: policy }] = await Promise.all([
          adminClient.from('file_metadata').select('*').eq('id', id).is('deleted_at', null).maybeSingle(),
          adminClient.from('file_storage_settings').select('*').eq('id', 1).maybeSingle(),
        ]);

        if (!file) throw new AppError('NOT_FOUND');

        const viewPerm = policy?.view_permission ?? 'products.view';
        const downloadPerm = policy?.download_permission ?? 'reports.export';
        if (
          !auth.effectivePermissions.includes(viewPerm as never) &&
          !auth.effectivePermissions.includes(downloadPerm as never) &&
          !auth.effectivePermissions.includes('settings.manage')
        ) {
          throw new AppError('AUTH_FORBIDDEN');
        }

        const ttl = Number(policy?.signed_url_ttl_seconds ?? 300);
        const { data: signed, error } = await adminClient.storage
          .from(file.bucket_name)
          .createSignedUrl(file.storage_path, ttl);
        if (error || !signed?.signedUrl) {
          throw new AppError('INTERNAL_ERROR', { message: error?.message ?? 'Signed URL generation failed.' });
        }

        res.json({ ok: true, signedUrl: signed.signedUrl, expiresInSeconds: ttl });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/files/:id',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing } = await adminClient.from('file_metadata').select('*').eq('id', id).maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');

        await adminClient.storage.from(existing.bucket_name).remove([existing.storage_path]);
        await adminClient
          .from('file_metadata')
          .update({ deleted_at: new Date().toISOString() })
          .eq('id', id);

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'SOFT_DELETE',
          module: 'storage',
          recordId: id,
          beforeValue: { filename: existing.original_filename, storagePath: existing.storage_path },
        });

        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 4. System Settings & Document Numbering
  // --------------------------------------------------------------------------
  router.get(
    '/settings/system',
    requireAuthAndPermission(),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from('system_settings').select('*').eq('id', 1).single();
        if (error || !data) throw mapPostgresError(error);

        res.json({
          ok: true,
          settings: {
            id: data.id,
            storeNameEn: data.store_name_en,
            storeNameKm: data.store_name_km,
            storePhone: data.store_phone,
            storeEmail: data.store_email,
            storeAddressEn: data.store_address_en,
            storeAddressKm: data.store_address_km,
            logoFileId: data.logo_file_id,
            defaultLocale: data.default_locale,
            defaultCurrency: data.default_currency,
            functionalCurrency: data.functional_currency,
            exchangeRateUsdToKhr: Number(data.exchange_rate_usd_to_khr),
            defaultTheme: data.default_theme,
            brandPrimaryHex: data.brand_primary_hex,
            receiptPaperWidthMm: data.receipt_paper_width_mm,
            receiptHeaderEn: data.receipt_header_en,
            receiptHeaderKm: data.receipt_header_km,
            receiptFooterEn: data.receipt_footer_en,
            receiptFooterKm: data.receipt_footer_km,
            receiptShowLogo: data.receipt_show_logo ?? true,
            receiptShowCustomer: data.receipt_show_customer ?? true,
            receiptShowSeller: data.receipt_show_seller ?? true,
            receiptDefaultLocale: data.receipt_default_locale ?? 'km',
            selfApprovalThresholdUsd:
              data.self_approval_threshold_usd !== null &&
              data.self_approval_threshold_usd !== undefined
                ? Number(data.self_approval_threshold_usd)
                : null,
            autoTransitOnWaybillAttach: data.auto_transit_on_waybill_attach ?? true,
            waybillAiMinConfidence:
              data.waybill_ai_min_confidence !== undefined &&
              data.waybill_ai_min_confidence !== null
                ? Number(data.waybill_ai_min_confidence)
                : 0.7,
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/settings/system',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(systemSettingsUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: before } = await adminClient.from('system_settings').select('*').eq('id', 1).single();

        const { data, error } = await adminClient
          .from('system_settings')
          .update({
            store_name_en: body.storeNameEn,
            store_name_km: body.storeNameKm,
            store_phone: body.storePhone || null,
            store_email: body.storeEmail || null,
            store_address_en: body.storeAddressEn || null,
            store_address_km: body.storeAddressKm || null,
            logo_file_id: body.logoFileId || null,
            default_locale: body.defaultLocale,
            default_currency: body.defaultCurrency,
            exchange_rate_usd_to_khr: body.exchangeRateUsdToKhr,
            default_theme: body.defaultTheme,
            brand_primary_hex: body.brandPrimaryHex,
            receipt_paper_width_mm: body.receiptPaperWidthMm,
            receipt_header_en: body.receiptHeaderEn || null,
            receipt_header_km: body.receiptHeaderKm || null,
            receipt_footer_en: body.receiptFooterEn || null,
            receipt_footer_km: body.receiptFooterKm || null,
            receipt_show_logo: body.receiptShowLogo,
            receipt_show_customer: body.receiptShowCustomer,
            receipt_show_seller: body.receiptShowSeller,
            receipt_default_locale: body.receiptDefaultLocale,
            ...(body.selfApprovalThresholdUsd !== undefined
              ? { self_approval_threshold_usd: body.selfApprovalThresholdUsd }
              : {}),
            ...(body.autoTransitOnWaybillAttach !== undefined
              ? { auto_transit_on_waybill_attach: body.autoTransitOnWaybillAttach }
              : {}),
            ...(body.waybillAiMinConfidence !== undefined
              ? { waybill_ai_min_confidence: body.waybillAiMinConfidence }
              : {}),
            updated_by: req.auth!.userId,
          })
          .eq('id', 1)
          .select('*')
          .single();
        if (error || !data) throw mapPostgresError(error);

        const fxChanged = Number(before?.exchange_rate_usd_to_khr ?? 0) !== body.exchangeRateUsdToKhr;
        if (fxChanged) {
          await writePhase3Audit({
            actorUserId: req.auth!.userId,
            action: 'FX_CHANGE',
            module: 'settings',
            recordId: 'exchange_rate',
            beforeValue: { exchangeRateUsdToKhr: before?.exchange_rate_usd_to_khr },
            afterValue: { exchangeRateUsdToKhr: body.exchangeRateUsdToKhr },
          });
        }

        if (body.selfApprovalThresholdUsd !== undefined) {
          const oldThreshold =
            before?.self_approval_threshold_usd !== null &&
            before?.self_approval_threshold_usd !== undefined
              ? Number(before.self_approval_threshold_usd)
              : null;
          const newThreshold = body.selfApprovalThresholdUsd ?? null;
          if (oldThreshold !== newThreshold) {
            const actorEmail = req.auth!.profile.email ?? req.auth!.profile.username;
            await writePhase3Audit({
              actorUserId: req.auth!.userId,
              action: 'SETTINGS_CHANGE',
              module: 'settings',
              recordId: 'self_approval_threshold',
              beforeValue: {
                selfApprovalThresholdUsd: oldThreshold,
                actorUserId: req.auth!.userId,
                actorEmail,
              },
              afterValue: {
                selfApprovalThresholdUsd: newThreshold,
                actorUserId: req.auth!.userId,
                actorEmail,
              },
              metadata: {
                event: 'SELF_APPROVAL_THRESHOLD_CHANGE',
                actorEmail,
              },
            });
          }
        }

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'SETTINGS_CHANGE',
          module: 'settings',
          recordId: 'system_settings',
          beforeValue: before,
          afterValue: data,
        });

        invalidateStoreSettingsCache();
        res.json({ ok: true, settings: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/document-sequences',
    requireAuthAndPermission('settings.manage'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('document_sequences')
          .select('*')
          .order('sequence_year', { ascending: false })
          .order('document_type', { ascending: true });
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          sequences: (data ?? []).map((row) => {
            const seq = {
              id: row.id,
              documentType: row.document_type,
              prefix: row.prefix,
              sequenceYear: Number(row.sequence_year),
              startingNumber: Number(row.starting_number),
              currentNumber: Number(row.current_number),
              digitLength: Number(row.digit_length),
              annualReset: Boolean(row.annual_reset),
            };
            return {
              ...seq,
              nextPreview: formatDocumentSequencePreview(seq),
            };
          }),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/document-sequences/:id',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(documentSequenceUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing } = await adminClient
          .from('document_sequences')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');

        if (body.startingNumber <= Number(existing.current_number)) {
          // Never reuse already-issued document numbers
          const safeCurrent = Number(existing.current_number);
          if (body.startingNumber < 1) throw new AppError('VALIDATION_FAILED');
          if (safeCurrent > 0 && body.startingNumber <= safeCurrent) {
            // Keep current_number intact so next number continues strictly forward
          }
        }

        const { data, error } = await adminClient
          .from('document_sequences')
          .update({
            prefix: body.prefix.toUpperCase(),
            starting_number: body.startingNumber,
            digit_length: body.digitLength,
            annual_reset: body.annualReset,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'SETTINGS_CHANGE',
          module: 'documents',
          recordId: id,
          beforeValue: existing,
          afterValue: data,
        });

        res.json({ ok: true, sequence: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 5. Backup & Safe 6-Step Restore Management (DB & Storage Separate)
  // --------------------------------------------------------------------------
  router.get(
    '/backups',
    requireAuthAndPermission('backups.manage'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: schedule }, { data: records, error: recErr }, { data: restores, error: resErr }] =
          await Promise.all([
            adminClient.from('backup_schedules').select('*').eq('id', 1).maybeSingle(),
            adminClient
              .from('backup_records')
              .select('id, backup_code, backup_scope, trigger_type, status, checksum_sha256, schema_version, size_bytes, record_counts, error_message, expires_at, created_at')
              .order('created_at', { ascending: false })
              .limit(50),
            adminClient
              .from('restore_history')
              .select('*')
              .order('created_at', { ascending: false })
              .limit(30),
          ]);

        if (recErr) throw mapPostgresError(recErr);
        if (resErr) throw mapPostgresError(resErr);

        res.json({
          ok: true,
          schedule: schedule
            ? {
                autoEnabled: schedule.auto_enabled,
                frequency: schedule.frequency,
                retentionDays: Number(schedule.retention_days),
                includeStorageManifest: schedule.include_storage_manifest,
                lastRunAt: schedule.last_run_at,
              }
            : {
                autoEnabled: false,
                frequency: 'DAILY',
                retentionDays: 30,
                includeStorageManifest: true,
                lastRunAt: null,
              },
          backups: (records ?? []).map((r) => ({
            id: r.id,
            backupCode: r.backup_code,
            backupScope: r.backup_scope,
            triggerType: r.trigger_type,
            status: r.status,
            checksumSha256: r.checksum_sha256,
            schemaVersion: r.schema_version,
            sizeBytes: Number(r.size_bytes),
            recordCounts: r.record_counts ?? {},
            errorMessage: r.error_message,
            expiresAt: r.expires_at,
            createdAt: r.created_at,
          })),
          restores: (restores ?? []).map((rh) => ({
            id: rh.id,
            backupId: rh.backup_id,
            preRestoreBackupId: rh.pre_restore_backup_id,
            validationPassed: rh.validation_passed,
            compatibilityChecked: rh.compatibility_checked,
            adminConfirmed: rh.admin_confirmed,
            status: rh.status,
            summary: rh.summary ?? {},
            errorMessage: rh.error_message,
            restoredBy: rh.restored_by,
            createdAt: rh.created_at,
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/backups/schedule',
    requireAuthAndPermission('backups.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(backupScheduleUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('backup_schedules')
          .upsert(
            {
              id: 1,
              auto_enabled: body.autoEnabled,
              frequency: body.frequency,
              retention_days: body.retentionDays,
              include_storage_manifest: body.includeStorageManifest,
              updated_by: req.auth!.userId,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'id' },
          )
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'SETTINGS_CHANGE',
          module: 'backups',
          recordId: 'backup_schedules',
          afterValue: body,
        });

        res.json({ ok: true, schedule: data });
      } catch (err) {
        next(err);
      }
    },
  );

  async function executeBackupSnapshot(params: {
    scope: 'DATABASE' | 'STORAGE';
    triggerType: 'MANUAL' | 'SCHEDULED' | 'PRE_RESTORE';
    actorUserId: string;
  }) {
    const adminClient = createServerAdminSupabaseClient();
    const { data: codeData, error: codeErr } = await adminClient.rpc('next_backup_code', {
      p_prefix: params.scope === 'DATABASE' ? 'DBKP' : 'SBKP',
    });
    if (codeErr || !codeData) throw mapPostgresError(codeErr);
    const backupCode = String(codeData);

    const { data: schedule } = await adminClient.from('backup_schedules').select('retention_days').eq('id', 1).maybeSingle();
    const retentionDays = Number(schedule?.retention_days ?? 30);
    const expiresAt = new Date(Date.now() + retentionDays * 86_400_000).toISOString();

    let snapshotPayload: Record<string, unknown> = {};
    let recordCounts: Record<string, number> = {};

    if (params.scope === 'DATABASE') {
      const [
        { data: settings },
        { data: sequences },
        { data: layouts },
        { data: products },
        { data: customers },
        { data: suppliers },
        { data: sales },
        { data: expenses },
        { data: journals },
      ] = await Promise.all([
        adminClient.from('system_settings').select('*').eq('id', 1),
        adminClient.from('document_sequences').select('*'),
        adminClient.from('dashboard_layouts').select('*'),
        adminClient.from('products').select('id, sku, name_en, name_km, is_active'),
        adminClient.from('customers').select('id, customer_code, name_en, outstanding_balance_usd'),
        adminClient.from('suppliers').select('id, code, name_en'),
        adminClient.from('sales').select('id, invoice_number, total_usd, status').limit(500),
        adminClient.from('expenses').select('id, expense_number, amount_usd, status').limit(500),
        adminClient.from('journal_entries').select('id, entry_number, total_debit_usd, total_credit_usd').limit(500),
      ]);

      snapshotPayload = {
        schemaVersion: 'phase-7',
        capturedAt: new Date().toISOString(),
        system_settings: settings ?? [],
        document_sequences: sequences ?? [],
        dashboard_layouts: layouts ?? [],
        catalog_summary: products ?? [],
        customers_summary: customers ?? [],
        suppliers_summary: suppliers ?? [],
      };
      recordCounts = {
        system_settings: settings?.length ?? 0,
        document_sequences: sequences?.length ?? 0,
        dashboard_layouts: layouts?.length ?? 0,
        products: products?.length ?? 0,
        customers: customers?.length ?? 0,
        suppliers: suppliers?.length ?? 0,
        sales: sales?.length ?? 0,
        expenses: expenses?.length ?? 0,
        journal_entries: journals?.length ?? 0,
      };
    } else {
      const [{ data: files }, { data: policy }] = await Promise.all([
        adminClient.from('file_metadata').select('*').is('deleted_at', null),
        adminClient.from('file_storage_settings').select('*').eq('id', 1),
      ]);
      snapshotPayload = {
        schemaVersion: 'phase-7',
        capturedAt: new Date().toISOString(),
        file_storage_settings: policy ?? [],
        files_manifest: files ?? [],
      };
      recordCounts = {
        files: files?.length ?? 0,
      };
    }

    const serialized = JSON.stringify(snapshotPayload);
    const checksum = computeSha256Hex(snapshotPayload);
    const sizeBytes = Buffer.byteLength(serialized, 'utf8');

    const { data: created, error } = await adminClient
      .from('backup_records')
      .insert({
        backup_code: backupCode,
        backup_scope: params.scope,
        trigger_type: params.triggerType,
        status: 'COMPLETED',
        checksum_sha256: checksum,
        schema_version: 'phase-7',
        size_bytes: sizeBytes,
        record_counts: recordCounts,
        snapshot_payload: snapshotPayload,
        expires_at: expiresAt,
        created_by: params.actorUserId,
      })
      .select('*')
      .single();

    if (error || !created) throw mapPostgresError(error);
    return created;
  }

  router.post(
    '/backups/manual',
    requireAuthAndPermission('backups.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(backupCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        try {
          const created = await executeBackupSnapshot({
            scope: body.backupScope,
            triggerType: body.triggerType,
            actorUserId: auth.userId,
          });

          await adminClient.from('notifications').insert({
            target_permission: 'backups.manage',
            notification_type: 'BACKUP_SUCCESS',
            priority: 'NORMAL',
            group_key: 'BACKUPS',
            title_en: `Backup Completed: ${created.backup_code}`,
            title_km: `បម្រុងទុកជោគជ័យ៖ ${created.backup_code}`,
            body_en: `${body.backupScope} snapshot (${created.size_bytes} bytes) verified.`,
            body_km: `ឯកសារបម្រុងទុក ${body.backupScope} (${created.size_bytes} bytes) បានបង្កើតជោគជ័យ។`,
            entity_type: 'BACKUP',
            entity_id: created.id,
          });

          await writePhase3Audit({
            actorUserId: auth.userId,
            action: 'BACKUP_CREATE',
            module: 'backups',
            recordId: created.id,
            afterValue: { backupCode: created.backup_code, scope: body.backupScope, checksum: created.checksum_sha256 },
          });

          res.status(201).json({ ok: true, backup: created });
        } catch (innerErr) {
          await adminClient.from('notifications').insert({
            target_permission: 'backups.manage',
            notification_type: 'BACKUP_FAILURE',
            priority: 'CRITICAL',
            group_key: 'BACKUPS',
            title_en: `Backup Failed (${body.backupScope})`,
            title_km: `បម្រុងទុកបរាជ័យ (${body.backupScope})`,
            body_en: innerErr instanceof Error ? innerErr.message : 'Backup execution failed.',
            body_km: 'ការបង្កើតឯកសារបម្រុងទុកមិនជោគជ័យទេ។',
          });
          throw innerErr;
        }
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/backups/:id/download',
    requireAuthAndPermission('backups.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('backup_records')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError('NOT_FOUND');

        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${data.backup_code}.json"`,
        );
        res.send(
          JSON.stringify(
            {
              backupCode: data.backup_code,
              backupScope: data.backup_scope,
              checksumSha256: data.checksum_sha256,
              schemaVersion: data.schema_version,
              createdAt: data.created_at,
              snapshotPayload: data.snapshot_payload,
            },
            null,
            2,
          ),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  // 6-Step Controlled Restore Procedure:
  // 1. Validate backup  2. Confirm compatibility  3. Create pre-restore backup
  // 4. Require Admin confirmation  5. Execute recovery  6. Record restore history
  router.post(
    '/backups/:id/restore',
    requireAuthAndPermission('backups.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const id = requireUuid(req.params.id);
        parseWithAppError(backupRestoreSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: backup } = await adminClient
          .from('backup_records')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (!backup) throw new AppError('NOT_FOUND');

        const validation = validateBackupForRestore({
          status: backup.status,
          checksumSha256: backup.checksum_sha256,
          schemaVersion: backup.schema_version,
          snapshotPayload: backup.snapshot_payload,
        });

        if (!validation.ok) {
          await adminClient.from('restore_history').insert({
            backup_id: backup.id,
            validation_passed: false,
            compatibility_checked: false,
            admin_confirmed: true,
            status: 'REJECTED',
            error_message: validation.reason,
            restored_by: auth.userId,
          });
          throw new AppError('BACKUP_INVALID', { message: validation.reason });
        }

        // Step 3: Create pre-restore safety backup before touching configuration
        const preRestore = await executeBackupSnapshot({
          scope: backup.backup_scope,
          triggerType: 'PRE_RESTORE',
          actorUserId: auth.userId,
        });

        // Step 5: Safe non-destructive configuration & layout recovery (never wipes operational ledger history)
        const payload = backup.snapshot_payload as Record<string, unknown>;
        const restoredSections: string[] = [];

        if (backup.backup_scope === 'DATABASE') {
          const settingsList = Array.isArray(payload.system_settings) ? payload.system_settings : [];
          const snapSetting = settingsList[0] as Record<string, unknown> | undefined;
          if (snapSetting) {
            await adminClient
              .from('system_settings')
              .update({
                store_name_en: snapSetting.store_name_en,
                store_name_km: snapSetting.store_name_km,
                store_phone: snapSetting.store_phone ?? null,
                store_email: snapSetting.store_email ?? null,
                store_address_en: snapSetting.store_address_en ?? null,
                store_address_km: snapSetting.store_address_km ?? null,
                brand_primary_hex: snapSetting.brand_primary_hex ?? '#0F766E',
                receipt_paper_width_mm: snapSetting.receipt_paper_width_mm ?? 80,
                receipt_header_en: snapSetting.receipt_header_en ?? null,
                receipt_header_km: snapSetting.receipt_header_km ?? null,
                receipt_footer_en: snapSetting.receipt_footer_en ?? null,
                receipt_footer_km: snapSetting.receipt_footer_km ?? null,
                updated_by: auth.userId,
              })
              .eq('id', 1);
            invalidateStoreSettingsCache();
            restoredSections.push('system_settings');
          }
        } else {
          const policyList = Array.isArray(payload.file_storage_settings) ? payload.file_storage_settings : [];
          const snapPolicy = policyList[0] as Record<string, unknown> | undefined;
          if (snapPolicy) {
            await adminClient
              .from('file_storage_settings')
              .update({
                allowed_mime_types: snapPolicy.allowed_mime_types,
                max_file_size_bytes: snapPolicy.max_file_size_bytes,
                signed_url_ttl_seconds: snapPolicy.signed_url_ttl_seconds,
                updated_by: auth.userId,
              })
              .eq('id', 1);
            restoredSections.push('file_storage_settings');
          }
        }

        // Step 6: Record restore history + audit log
        const { data: restoreLog, error: rhErr } = await adminClient
          .from('restore_history')
          .insert({
            backup_id: backup.id,
            pre_restore_backup_id: preRestore.id,
            validation_passed: true,
            compatibility_checked: true,
            admin_confirmed: true,
            status: 'COMPLETED',
            summary: { restoredSections, backupCode: backup.backup_code, preRestoreCode: preRestore.backup_code },
            restored_by: auth.userId,
          })
          .select('*')
          .single();
        if (rhErr) throw mapPostgresError(rhErr);

        await writePhase3Audit({
          actorUserId: auth.userId,
          action: 'BACKUP_RESTORE',
          module: 'backups',
          recordId: backup.id,
          afterValue: {
            backupCode: backup.backup_code,
            preRestoreBackupId: preRestore.id,
            restoredSections,
          },
        });

        res.json({ ok: true, restore: restoreLog, preRestoreBackup: preRestore });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 5b. Courier Settlement Anomalies Diagnostic (Read-Only, Task 1d + Phase A5)
  // --------------------------------------------------------------------------
  function parseStaleVarianceDays(rawValue: unknown, fallback = 7): number {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return fallback;
    }
    return Math.min(365, Math.trunc(parsed));
  }

  function isCourierSchemaMissingError(error: {
    code?: string | null;
    message?: string | null;
  }): boolean {
    const msg = error.message ?? '';
    return (
      error.code === '42P01' ||
      error.code === '42703' ||
      error.code === 'PGRST204' ||
      error.code === 'PGRST205' ||
      msg.includes('courier_shipments') ||
      msg.includes('payout_batch_id') ||
      msg.includes('variance_reason') ||
      msg.includes('shortage_amount_khr')
    );
  }

  async function fetchCourierSettlementAnomalies(
    adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
    staleVarianceDaysInput = 7,
  ) {
    const staleVarianceDays = parseStaleVarianceDays(staleVarianceDaysInput, 7);
    const staleVarianceCutoffAt = new Date(
      Date.now() - staleVarianceDays * 86_400_000,
    ).toISOString();

    const { data, count, error } = await adminClient
      .from('courier_shipments')
      .select(
        'id, awb_number, shipping_provider_id, sale_id, cod_amount_khr, expected_courier_fee_khr, actual_courier_fee_khr, net_payout_khr, payout_date, reconciliation_status, payout_batch_id, created_at, updated_at, sales(invoice_number, status, outstanding_usd)',
        { count: 'exact' },
      )
      .eq('reconciliation_status', 'SETTLED')
      .is('payout_batch_id', null)
      .order('updated_at', { ascending: false })
      .limit(200);

    if (error) {
      if (isCourierSchemaMissingError(error)) {
        return {
          schemaReady: false,
          count: 0,
          rows: [] as Array<Record<string, unknown>>,
          staleVarianceDays,
          staleVarianceCutoffAt,
          staleVarianceCount: 0,
          staleVarianceRows: [] as Array<Record<string, unknown>>,
        };
      }
      throw mapPostgresError(error);
    }

    const {
      data: staleData,
      count: staleCount,
      error: staleError,
    } = await adminClient
      .from('courier_shipments')
      .select(
        'id, awb_number, shipping_provider_id, sale_id, cod_amount_khr, expected_courier_fee_khr, actual_courier_fee_khr, net_payout_khr, reported_cod_khr, reported_net_paid_khr, variance_reason, shortage_amount_khr, payout_date, reconciliation_status, payout_batch_id, created_at, updated_at, sales(invoice_number, status, outstanding_usd)',
        { count: 'exact' },
      )
      .in('reconciliation_status', ['VARIANCE_FLAGGED', 'DISPUTED'])
      .lt('updated_at', staleVarianceCutoffAt)
      .order('updated_at', { ascending: true })
      .limit(200);

    if (staleError && !isCourierSchemaMissingError(staleError)) {
      throw mapPostgresError(staleError);
    }

    const rows = (data ?? []).map((raw) => {
      const r = raw as Record<string, unknown>;
      const sale = r.sales as
        | { invoice_number?: string; status?: string; outstanding_usd?: number }
        | null
        | undefined;
      return {
        id: String(r.id),
        awbNumber: String(r.awb_number ?? ''),
        shippingProviderId: String(r.shipping_provider_id ?? ''),
        saleId: r.sale_id ? String(r.sale_id) : null,
        invoiceNumber: sale?.invoice_number ?? null,
        saleStatus: sale?.status ?? null,
        saleOutstandingUsd:
          sale?.outstanding_usd !== undefined && sale?.outstanding_usd !== null
            ? Number(sale.outstanding_usd)
            : null,
        codAmountKhr: Number(r.cod_amount_khr ?? 0),
        expectedCourierFeeKhr: Number(r.expected_courier_fee_khr ?? 0),
        actualCourierFeeKhr:
          r.actual_courier_fee_khr !== null && r.actual_courier_fee_khr !== undefined
            ? Number(r.actual_courier_fee_khr)
            : null,
        netPayoutKhr: Number(r.net_payout_khr ?? 0),
        payoutDate: r.payout_date ? String(r.payout_date).slice(0, 10) : null,
        reconciliationStatus: String(r.reconciliation_status ?? 'SETTLED'),
        payoutBatchId: r.payout_batch_id ? String(r.payout_batch_id) : null,
        createdAt: String(r.created_at ?? ''),
        updatedAt: String(r.updated_at ?? ''),
      };
    });

    const nowMs = Date.now();
    const staleVarianceRows = staleError
      ? []
      : (staleData ?? []).map((raw) => {
          const r = raw as Record<string, unknown>;
          const sale = r.sales as
            | { invoice_number?: string; status?: string; outstanding_usd?: number }
            | null
            | undefined;
          const updatedAtStr = String(r.updated_at ?? r.created_at ?? '');
          const updatedAtMs = Date.parse(updatedAtStr);
          const ageDays = Number.isFinite(updatedAtMs)
            ? Math.max(0, Math.floor((nowMs - updatedAtMs) / 86_400_000))
            : 0;
          return {
            id: String(r.id),
            awbNumber: String(r.awb_number ?? ''),
            shippingProviderId: String(r.shipping_provider_id ?? ''),
            saleId: r.sale_id ? String(r.sale_id) : null,
            invoiceNumber: sale?.invoice_number ?? null,
            saleStatus: sale?.status ?? null,
            saleOutstandingUsd:
              sale?.outstanding_usd !== undefined && sale?.outstanding_usd !== null
                ? Number(sale.outstanding_usd)
                : null,
            codAmountKhr: Number(r.cod_amount_khr ?? 0),
            reportedCodKhr:
              r.reported_cod_khr !== null && r.reported_cod_khr !== undefined
                ? Number(r.reported_cod_khr)
                : null,
            reportedNetPaidKhr:
              r.reported_net_paid_khr !== null && r.reported_net_paid_khr !== undefined
                ? Number(r.reported_net_paid_khr)
                : null,
            shortageAmountKhr:
              r.shortage_amount_khr !== null && r.shortage_amount_khr !== undefined
                ? Number(r.shortage_amount_khr)
                : null,
            varianceReason: r.variance_reason ? String(r.variance_reason) : null,
            payoutDate: r.payout_date ? String(r.payout_date).slice(0, 10) : null,
            reconciliationStatus: String(r.reconciliation_status ?? 'VARIANCE_FLAGGED'),
            payoutBatchId: r.payout_batch_id ? String(r.payout_batch_id) : null,
            ageDays,
            createdAt: String(r.created_at ?? ''),
            updatedAt: updatedAtStr,
          };
        });

    return {
      schemaReady: true,
      count: count ?? rows.length,
      rows,
      staleVarianceDays,
      staleVarianceCutoffAt,
      staleVarianceCount: staleError ? 0 : (staleCount ?? staleVarianceRows.length),
      staleVarianceRows,
    };
  }

  router.get(
    '/admin/courier-settlement-anomalies',
    requireAuthAndPermission(['settings.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const staleDays = parseStaleVarianceDays(
          req.query.staleDays ?? req.query.olderThanDays,
          7,
        );
        const anomalies = await fetchCourierSettlementAnomalies(adminClient, staleDays);
        res.json({
          ok: true,
          checkedAt: new Date().toISOString(),
          ...anomalies,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 6. Phase 8 Production Reconciliation & System Integrity Diagnostics
  // --------------------------------------------------------------------------
  router.get(
    '/admin/reconciliation',
    requireAuthAndPermission('reports.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const staleDays = parseStaleVarianceDays(
          req.query.staleDays ?? req.query.olderThanDays,
          7,
        );

        const [
          { data: journalEntries, error: jeErr },
          { data: invBalances, error: ibErr },
          { data: stockMovements, error: smErr },
          { data: salesRows, error: saleErr },
          { data: customersRows, error: custErr },
          { data: receiptsRows, error: recErr },
          { data: payAllocRows, error: paErr },
          { count: seqCount },
          { data: storagePolicy },
          { data: globalLayout },
          { count: backupCount },
          { count: roleCount },
          courierSettlementAnomalies,
        ] = await Promise.all([
          adminClient
            .from('journal_entries')
            .select('id, entry_number, journal_lines(debit_usd, credit_usd)')
            .order('created_at', { ascending: false })
            .limit(1000),
          adminClient
            .from('inventory_balances')
            .select('variant_id, location_id, stock_condition, quantity_pcs'),
          adminClient
            .from('stock_movements')
            .select('variant_id, location_id, stock_condition, quantity_delta_pcs'),
          adminClient
            .from('sales')
            .select('id, invoice_number, status, total_usd, paid_usd, outstanding_usd'),
          adminClient.from('customers').select('id, outstanding_balance_usd'),
          adminClient
            .from('purchase_receipts')
            .select(
              'id, purchase_orders!inner(supplier_id), purchase_receipt_items(received_qty_pcs, received_unit_cost_usd)',
            )
            .eq('status', 'CONFIRMED'),
          adminClient
            .from('payment_allocations')
            .select('purchase_receipt_id, allocated_usd, payments!inner(status)')
            .not('purchase_receipt_id', 'is', null),
          adminClient.from('document_sequences').select('id', { count: 'exact', head: true }),
          adminClient.from('file_storage_settings').select('id').eq('id', 1).maybeSingle(),
          adminClient
            .from('dashboard_layouts')
            .select('id')
            .eq('scope_type', 'GLOBAL')
            .maybeSingle(),
          adminClient.from('backup_records').select('id', { count: 'exact', head: true }),
          adminClient.from('roles').select('id', { count: 'exact', head: true }),
          fetchCourierSettlementAnomalies(adminClient, staleDays),
        ]);

        if (jeErr) throw mapPostgresError(jeErr);
        if (ibErr) throw mapPostgresError(ibErr);
        if (smErr) throw mapPostgresError(smErr);
        if (saleErr) throw mapPostgresError(saleErr);
        if (custErr) throw mapPostgresError(custErr);
        if (recErr) throw mapPostgresError(recErr);
        if (paErr) throw mapPostgresError(paErr);

        const journal = evaluateJournalReconciliation(
          (journalEntries ?? []).map((je) => {
            const lines = Array.isArray(je.journal_lines)
              ? (je.journal_lines as Array<{ debit_usd?: number; credit_usd?: number }>)
              : [];
            return {
              id: String(je.id),
              entryNumber: String(je.entry_number),
              status: 'POSTED',
              lines: lines.map((l) => ({
                debitUsd: Number(l.debit_usd ?? 0),
                creditUsd: Number(l.credit_usd ?? 0),
              })),
            };
          }),
        );

        const inventory = evaluateInventoryReconciliation(
          (invBalances ?? []).map((b) => ({
            variantId: String(b.variant_id),
            locationId: String(b.location_id),
            stockCondition: String(b.stock_condition),
            quantityPcs: Number(b.quantity_pcs ?? 0),
          })),
          (stockMovements ?? []).map((m) => ({
            variantId: String(m.variant_id),
            locationId: String(m.location_id),
            stockCondition: String(m.stock_condition),
            quantityDeltaPcs: Number(m.quantity_delta_pcs ?? 0),
          })),
        );

        const paidByReceipt = new Map<string, number>();
        for (const pa of payAllocRows ?? []) {
          const paymentRel = pa.payments as { status?: string } | { status?: string }[] | null;
          const pStatus = Array.isArray(paymentRel) ? paymentRel[0]?.status : paymentRel?.status;
          if (pStatus !== 'POSTED' || !pa.purchase_receipt_id) continue;
          const rid = String(pa.purchase_receipt_id);
          paidByReceipt.set(rid, (paidByReceipt.get(rid) ?? 0) + Number(pa.allocated_usd ?? 0));
        }

        const payableBySupplier = new Map<string, number>();
        for (const rec of receiptsRows ?? []) {
          const poRel = rec.purchase_orders as
            | { supplier_id?: string }
            | { supplier_id?: string }[]
            | null;
          const supId = Array.isArray(poRel) ? poRel[0]?.supplier_id : poRel?.supplier_id;
          if (!supId) continue;
          const items = Array.isArray(rec.purchase_receipt_items)
            ? (rec.purchase_receipt_items as Array<{
                received_qty_pcs?: number;
                received_unit_cost_usd?: number;
              }>)
            : [];
          const total = items.reduce(
            (sum, item) =>
              sum + Number(item.received_qty_pcs ?? 0) * Number(item.received_unit_cost_usd ?? 0),
            0,
          );
          const paid = paidByReceipt.get(String(rec.id)) ?? 0;
          const out = Math.max(0, total - paid);
          payableBySupplier.set(String(supId), (payableBySupplier.get(String(supId)) ?? 0) + out);
        }

        const salesArAp = evaluateSalesArApReconciliation(
          (salesRows ?? []).map((s) => ({
            id: String(s.id),
            invoiceNumber: String(s.invoice_number),
            status: String(s.status),
            totalUsd: Number(s.total_usd ?? 0),
            paidUsd: Number(s.paid_usd ?? 0),
            outstandingUsd: Number(s.outstanding_usd ?? 0),
          })),
          (customersRows ?? []).map((c) => ({
            id: String(c.id),
            balanceUsd: Number(c.outstanding_balance_usd ?? 0),
          })),
          Array.from(payableBySupplier.entries()).map(([id, balanceUsd]) => ({
            id,
            balanceUsd,
          })),
        );

        const publicCfg = resolvePublicSupabaseFromRecord(process.env);
        const serverCfg = getServerSupabaseConfigStatus();
        const readiness = evaluateDeploymentReadiness({
          supabase: {
            browserConfigured: Boolean(publicCfg.supabaseUrl && publicCfg.supabaseAnonKey),
            serverConfigured: serverCfg.urlConfigured && serverCfg.anonKeyConfigured,
            serviceRoleConfigured: serverCfg.serviceRoleConfigured,
            connected: true,
            schemaReady: true,
            phase3SchemaReady: true,
            phase4SchemaReady: true,
            phase5SchemaReady: true,
            phase6SchemaReady: true,
            phase7SchemaReady: true,
            seeded: (roleCount ?? 0) >= 4,
          },
          documentSequenceCount: seqCount ?? 0,
          storagePolicyConfigured: Boolean(storagePolicy),
          defaultDashboardConfigured: Boolean(globalLayout),
          activeBackupCount: backupCount ?? 0,
        });

        res.json({
          ok: true,
          checkedAt: new Date().toISOString(),
          overallHealthy:
            journal.balanced &&
            inventory.healthy &&
            salesArAp.healthy &&
            readiness.ready &&
            courierSettlementAnomalies.count === 0 &&
            courierSettlementAnomalies.staleVarianceCount === 0,
          journal,
          inventory,
          salesArAp,
          readiness,
          courierSettlementAnomalies,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
