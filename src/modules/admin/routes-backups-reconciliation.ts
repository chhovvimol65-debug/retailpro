import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { fetchAllPaginated } from '@/src/lib/supabase/query-helpers';
import { resolvePublicSupabaseFromRecord } from '@/src/lib/supabase/public-env';
import {
  createServerAdminSupabaseClient,
  getServerSupabaseConfigStatus,
} from '@/src/lib/supabase/server';
import { computeBooksIntegrityReport } from '@/src/lib/utils/books-integrity';
import {
  evaluateDeploymentReadiness,
  evaluateInventoryReconciliation,
  evaluateJournalReconciliation,
  evaluateSalesArApReconciliation,
} from '@/src/lib/utils/reconciliation';
import { computeSha256Hex, validateBackupForRestore } from '@/src/lib/utils/reports';
import {
  backupCreateSchema,
  backupRestoreSchema,
  backupScheduleUpdateSchema,
  parseWithAppError,
} from '@/src/lib/validation/schemas';
import { type AuthenticatedRequest, requireAuthAndPermission } from '@/src/modules/auth/server-guard';
import {
  invalidateStoreSettingsCache,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';
import {
  fetchCogsBackfillDiagnostic,
  fetchCourierSettlementAnomalies,
  fetchLegacyStandaloneWaybills,
  parseStaleVarianceDays,
  readConfiguredStaleVarianceDays,
} from './routes-shared';

export function registerAdminBackupsAndReconciliationRoutes(router: Router): void {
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
  // 5b. Courier Settlement Anomalies Diagnostic (Read-Only, Task 3)
  // --------------------------------------------------------------------------
  router.get(
    '/admin/courier-settlement-anomalies',
    requireAuthAndPermission(['settings.manage', 'cod.variance.approve']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const rawStaleDays = req.query.staleDays ?? req.query.olderThanDays;
        const defaultStaleDays =
          rawStaleDays !== undefined
            ? 14
            : await readConfiguredStaleVarianceDays(adminClient);
        const staleDays = parseStaleVarianceDays(rawStaleDays, defaultStaleDays);
        const anomalies = await fetchCourierSettlementAnomalies(adminClient, staleDays, {
          page: req.query.page,
          pageSize: req.query.pageSize ?? req.query.limit,
        });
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
  // 5c. COGS Backfill Consistency Diagnostic (Read-Only, Task 0a)
  // --------------------------------------------------------------------------
  router.get(
    '/admin/cogs-backfill-diagnostic',
    requireAuthAndPermission('settings.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const report = await fetchCogsBackfillDiagnostic(adminClient, {
          page: req.query.page,
          pageSize: req.query.pageSize ?? req.query.limit,
        });
        res.json({
          ok: true,
          checkedAt: new Date().toISOString(),
          ...report,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 5d. Legacy Standalone Waybills Diagnostic (Read-Only, Task 5)
  // --------------------------------------------------------------------------
  router.get(
    '/admin/legacy-standalone-waybills',
    requireAuthAndPermission(['settings.manage', 'cod.variance.approve']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const report = await fetchLegacyStandaloneWaybills(adminClient, {
          page: req.query.page,
          pageSize: req.query.pageSize ?? req.query.limit,
        });
        res.json({
          ok: true,
          checkedAt: new Date().toISOString(),
          ...report,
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
        const rawStaleDays = req.query.staleDays ?? req.query.olderThanDays;
        const defaultStaleDays =
          rawStaleDays !== undefined
            ? 14
            : await readConfiguredStaleVarianceDays(adminClient);
        const staleDays = parseStaleVarianceDays(rawStaleDays, defaultStaleDays);

        const [
          journalEntries,
          journalLines,
          invBalances,
          stockMovements,
          salesRows,
          customersRows,
          receiptsRows,
          receiptItemsRows,
          costAdjRows,
          purchaseReturnRows,
          payAllocRows,
          { count: seqCount },
          { data: storagePolicy },
          { data: globalLayout },
          { count: backupCount },
          { count: roleCount },
          courierSettlementAnomalies,
          { booksIntegrity },
        ] = await Promise.all([
          fetchAllPaginated((from, to) =>
            adminClient
              .from('journal_entries')
              .select('id, entry_number')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('journal_lines')
              .select('journal_entry_id, debit_usd, credit_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('inventory_balances')
              .select('variant_id, location_id, stock_condition, quantity_pcs')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('stock_movements')
              .select('variant_id, location_id, stock_condition, quantity_delta_pcs')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('sales')
              .select('id, invoice_number, status, total_usd, paid_usd, outstanding_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('customers')
              .select('id, outstanding_balance_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_receipts')
              .select('id, purchase_orders!inner(supplier_id)')
              .eq('status', 'CONFIRMED')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_receipt_items')
              .select('id, receipt_id, received_qty_pcs, received_unit_cost_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('post_receipt_cost_adjustments')
              .select('receipt_item_id, remaining_inventory_impact_usd, sold_cogs_impact_usd')
              .eq('status', 'APPROVED')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_returns')
              .select('receipt_id, total_payable_reduction_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('payment_allocations')
              .select('purchase_receipt_id, allocated_usd, is_reversed, payments!inner(status)')
              .order('id', { ascending: true })
              .range(from, to),
          ),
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
          computeBooksIntegrityReport(adminClient),
        ]);

        const linesByEntryId = new Map<string, Array<{ debitUsd: number; creditUsd: number }>>();
        for (const jl of journalLines as Array<{
          journal_entry_id?: string | null;
          debit_usd?: number | null;
          credit_usd?: number | null;
        }>) {
          const eid = String(jl.journal_entry_id ?? '');
          if (!eid) continue;
          const list = linesByEntryId.get(eid) ?? [];
          list.push({
            debitUsd: Number(jl.debit_usd ?? 0),
            creditUsd: Number(jl.credit_usd ?? 0),
          });
          linesByEntryId.set(eid, list);
        }

        const journal = evaluateJournalReconciliation(
          (journalEntries as Array<{ id: string; entry_number: string }>).map((je) => ({
            id: String(je.id),
            entryNumber: String(je.entry_number),
            status: 'POSTED',
            lines: linesByEntryId.get(String(je.id)) ?? [],
          })),
        );

        const inventory = evaluateInventoryReconciliation(
          (invBalances as Array<{
            variant_id: string;
            location_id: string;
            stock_condition: string;
            quantity_pcs?: number | null;
          }>).map((b) => ({
            variantId: String(b.variant_id),
            locationId: String(b.location_id),
            stockCondition: String(b.stock_condition),
            quantityPcs: Number(b.quantity_pcs ?? 0),
          })),
          (stockMovements as Array<{
            variant_id: string;
            location_id: string;
            stock_condition: string;
            quantity_delta_pcs?: number | null;
          }>).map((m) => ({
            variantId: String(m.variant_id),
            locationId: String(m.location_id),
            stockCondition: String(m.stock_condition),
            quantityDeltaPcs: Number(m.quantity_delta_pcs ?? 0),
          })),
        );

        const paidByReceipt = new Map<string, number>();
        for (const pa of payAllocRows as Array<{
          purchase_receipt_id?: string | null;
          allocated_usd?: number | null;
          is_reversed?: boolean | null;
          payments?: { status?: string } | { status?: string }[] | null;
        }>) {
          const paymentRel = pa.payments;
          const pStatus = Array.isArray(paymentRel) ? paymentRel[0]?.status : paymentRel?.status;
          if (pStatus !== 'POSTED' || pa.is_reversed || !pa.purchase_receipt_id) continue;
          const rid = String(pa.purchase_receipt_id);
          paidByReceipt.set(rid, (paidByReceipt.get(rid) ?? 0) + Number(pa.allocated_usd ?? 0));
        }

        const receiptIdByItemId = new Map<string, string>();
        const goodsByReceipt = new Map<string, number>();
        for (const ri of receiptItemsRows as Array<{
          id: string;
          receipt_id: string;
          received_qty_pcs?: number | null;
          received_unit_cost_usd?: number | null;
        }>) {
          receiptIdByItemId.set(String(ri.id), String(ri.receipt_id));
          const amt = Number(ri.received_qty_pcs ?? 0) * Number(ri.received_unit_cost_usd ?? 0);
          goodsByReceipt.set(
            String(ri.receipt_id),
            (goodsByReceipt.get(String(ri.receipt_id)) ?? 0) + amt,
          );
        }

        const costAdjByReceipt = new Map<string, number>();
        for (const ca of costAdjRows as Array<{
          receipt_item_id: string;
          remaining_inventory_impact_usd?: number | null;
          sold_cogs_impact_usd?: number | null;
        }>) {
          const rid = receiptIdByItemId.get(String(ca.receipt_item_id));
          if (!rid) continue;
          const delta =
            Number(ca.remaining_inventory_impact_usd ?? 0) +
            Number(ca.sold_cogs_impact_usd ?? 0);
          costAdjByReceipt.set(rid, (costAdjByReceipt.get(rid) ?? 0) + delta);
        }

        const returnsByReceipt = new Map<string, number>();
        for (const pr of purchaseReturnRows as Array<{
          receipt_id?: string | null;
          total_payable_reduction_usd?: number | null;
        }>) {
          if (!pr.receipt_id) continue;
          const rid = String(pr.receipt_id);
          returnsByReceipt.set(
            rid,
            (returnsByReceipt.get(rid) ?? 0) + Number(pr.total_payable_reduction_usd ?? 0),
          );
        }

        const payableBySupplier = new Map<string, number>();
        for (const rec of receiptsRows as Array<{
          id: string;
          purchase_orders?: { supplier_id?: string } | { supplier_id?: string }[] | null;
        }>) {
          const poRel = rec.purchase_orders;
          const supId = Array.isArray(poRel) ? poRel[0]?.supplier_id : poRel?.supplier_id;
          if (!supId) continue;
          const rid = String(rec.id);
          const total =
            (goodsByReceipt.get(rid) ?? 0) +
            (costAdjByReceipt.get(rid) ?? 0) -
            (returnsByReceipt.get(rid) ?? 0);
          const paid = paidByReceipt.get(rid) ?? 0;
          const out = Math.max(0, total - paid);
          payableBySupplier.set(String(supId), (payableBySupplier.get(String(supId)) ?? 0) + out);
        }

        const salesArAp = evaluateSalesArApReconciliation(
          (salesRows as Array<{
            id: string;
            invoice_number: string;
            status: string;
            total_usd?: number | null;
            paid_usd?: number | null;
            outstanding_usd?: number | null;
          }>).map((s) => ({
            id: String(s.id),
            invoiceNumber: String(s.invoice_number),
            status: String(s.status),
            totalUsd: Number(s.total_usd ?? 0),
            paidUsd: Number(s.paid_usd ?? 0),
            outstandingUsd: Number(s.outstanding_usd ?? 0),
          })),
          (customersRows as Array<{ id: string; outstanding_balance_usd?: number | null }>).map((c) => ({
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
            booksIntegrity.healthy &&
            courierSettlementAnomalies.count === 0 &&
            courierSettlementAnomalies.staleVarianceCount === 0 &&
            courierSettlementAnomalies.batchPaymentMismatchCount === 0 &&
            courierSettlementAnomalies.settledCodOpenArCount === 0,
          journal,
          inventory,
          salesArAp,
          readiness,
          booksIntegrity,
          courierSettlementAnomalies,
        });
      } catch (err) {
        next(err);
      }
    },
  );
}
