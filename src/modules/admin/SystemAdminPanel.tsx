import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  DatabaseBackup,
  Download,
  FileKey2,
  Hash,
  Link2,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { ActionConfirmDialog, type ConfirmActionSpec } from '@/src/components/common/ActionConfirmDialog';
import { Phase7SchemaNotice, usePhase7SchemaReady } from '@/src/components/common/Phase7SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { PERMISSION_CATALOG } from '@/src/lib/permissions/rbac';
import { ensureBrowserSupabaseClient } from '@/src/lib/supabase/client';
import { formatMoney } from '@/src/lib/utils/currency';
import type {
  BooksIntegrityResult,
  DeploymentReadinessResult,
  InventoryReconciliationResult,
  JournalReconciliationResult,
  SalesArApReconciliationResult,
} from '@/src/lib/utils/reconciliation';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  BackupRecordSummary,
  BackupScheduleRecord,
  DocumentSequenceRecord,
  FileMetadataRecord,
  FileStorageSettingsRecord,
  PermissionKey,
  RestoreHistoryRecord,
  SystemSettingsRecord,
} from '@/src/types/domain';

type AdminSubTab = 'settings' | 'sequences' | 'storage' | 'backups' | 'reconciliation';

interface CourierAnomaliesPayload {
  schemaReady: boolean;
  count: number;
  rows: Array<{
    id: string;
    awbNumber: string;
    saleId: string | null;
    invoiceNumber: string | null;
    saleStatus: string | null;
    saleOutstandingUsd: number | null;
    codAmountKhr: number;
    payoutDate: string | null;
    updatedAt: string;
  }>;
  staleVarianceDays?: number;
  staleVarianceCutoffAt?: string;
  staleVarianceCount?: number;
  staleVarianceRows?: Array<{
    id: string;
    awbNumber: string;
    saleId: string | null;
    invoiceNumber: string | null;
    saleStatus: string | null;
    saleOutstandingUsd: number | null;
    codAmountKhr: number;
    shortageAmountKhr: number | null;
    varianceReason: string | null;
    reconciliationStatus: string;
    payoutBatchId: string | null;
    ageDays: number;
    updatedAt: string;
  }>;
  batchPaymentMismatchCount?: number;
  batchPaymentMismatchRows?: Array<{
    batchId: string;
    batchNumber: string;
    providerCode: string | null;
    providerName: string | null;
    payoutDate: string | null;
    totalShipments: number;
    totalSettledUsd: number;
    paymentsSumUsd: number;
    varianceUsd: number;
    postedPaymentCount: number;
  }>;
  settledCodOpenArCount?: number;
  settledCodOpenArRows?: Array<{
    shipmentId: string;
    awbNumber: string;
    saleId: string;
    invoiceNumber: string | null;
    saleStatus: string;
    deliveryStatus: string | null;
    outstandingUsd: number;
    payoutDate: string | null;
    updatedAt: string;
  }>;
  totalAnomalies?: number;
  pagination?: {
    page: number;
    pageSize: number;
    orphanedSettled: { totalCount: number; totalPages: number };
    staleVariance: { totalCount: number; totalPages: number };
    batchPaymentMismatch: { totalCount: number; totalPages: number };
    settledCodOpenAr: { totalCount: number; totalPages: number };
  };
}

interface ReconciliationResponse {
  ok: true;
  checkedAt: string;
  overallHealthy: boolean;
  journal: JournalReconciliationResult;
  inventory: InventoryReconciliationResult;
  salesArAp: SalesArApReconciliationResult;
  readiness: DeploymentReadinessResult;
  booksIntegrity?: BooksIntegrityResult;
  courierSettlementAnomalies?: CourierAnomaliesPayload;
}

export function SystemAdminPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase7SchemaReady();

  const canSettings = hasPermission('settings.manage');
  const canBackups = hasPermission('backups.manage');
  const canReconcile = hasPermission('reports.view');
  const canLegacyCourierDiag =
    hasPermission('settings.manage') || hasPermission('cod.variance.approve');

  const [subTab, setSubTab] = useState<AdminSubTab>(
    canSettings ? 'settings' : canBackups ? 'backups' : 'reconciliation',
  );

  // System Settings state
  const [sysSettings, setSysSettings] = useState<SystemSettingsRecord | null>(null);
  // Document sequences
  const [sequences, setSequences] = useState<Array<DocumentSequenceRecord & { nextPreview: string }>>([]);
  // Storage
  const [storagePolicy, setStoragePolicy] = useState<FileStorageSettingsRecord | null>(null);
  const [files, setFiles] = useState<FileMetadataRecord[]>([]);
  const [signedPreview, setSignedPreview] = useState<{ filename: string; url: string; ttl: number } | null>(null);
  const [uploadEntityType, setUploadEntityType] = useState<'EVIDENCE' | 'PRODUCT' | 'VARIANT' | 'PURCHASE' | 'EXPENSE' | 'TRANSACTION' | 'LOGO'>('EVIDENCE');
  const [uploadNotes, setUploadNotes] = useState('');
  // Backups
  const [schedule, setSchedule] = useState<BackupScheduleRecord | null>(null);
  const [backups, setBackups] = useState<BackupRecordSummary[]>([]);
  const [restores, setRestores] = useState<RestoreHistoryRecord[]>([]);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);
  // Phase 8 Reconciliation & Legacy Diagnostics
  const [reconciliation, setReconciliation] = useState<ReconciliationResponse | null>(null);
  const [courierAnomalies, setCourierAnomalies] = useState<CourierAnomaliesPayload | null>(null);
  const [staleVarianceDays, setStaleVarianceDays] = useState<number>(14);
  const [anomalyPage, setAnomalyPage] = useState<number>(1);
  const [waybillAiUsage, setWaybillAiUsage] = useState<{
    usageDate: string;
    userUsed?: number;
    userLimit: number;
    globalUsed: number;
    globalLimit: number;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const tasks: Promise<void>[] = [];
      if (canSettings) {
        tasks.push(
          apiFetch<{
            ok: true;
            settings: SystemSettingsRecord;
            waybillAiUsage?: {
              usageDate: string;
              userUsed?: number;
              userLimit: number;
              globalUsed: number;
              globalLimit: number;
            };
          }>('/api/settings/system', {
            accessToken,
            locale,
          }).then((r) => {
            setSysSettings(r.settings);
            setWaybillAiUsage(r.waybillAiUsage ?? null);
          }),
        );
        tasks.push(
          apiFetch<{ ok: true; sequences: Array<DocumentSequenceRecord & { nextPreview: string }> }>(
            '/api/document-sequences',
            { accessToken, locale },
          ).then((r) => setSequences(r.sequences)),
        );
        tasks.push(
          apiFetch<{ ok: true; settings: FileStorageSettingsRecord }>('/api/files/settings', {
            accessToken,
            locale,
          }).then((r) => setStoragePolicy(r.settings)),
        );
        tasks.push(
          apiFetch<{ ok: true; files: FileMetadataRecord[] }>('/api/files', {
            accessToken,
            locale,
          }).then((r) => setFiles(r.files)),
        );
      }
      if (canBackups) {
        tasks.push(
          apiFetch<{
            ok: true;
            schedule: BackupScheduleRecord;
            backups: BackupRecordSummary[];
            restores: RestoreHistoryRecord[];
          }>('/api/backups', { accessToken, locale }).then((r) => {
            setSchedule(r.schedule);
            setBackups(r.backups);
            setRestores(r.restores);
          }),
        );
      }
      if (canReconcile) {
        const clampedDays = Math.min(365, Math.max(1, Math.trunc(staleVarianceDays || 14)));
        tasks.push(
          apiFetch<ReconciliationResponse>(
            `/api/admin/reconciliation?staleDays=${clampedDays}`,
            {
              accessToken,
              locale,
            },
          ).then((r) => setReconciliation(r)),
        );
      }
      if (canLegacyCourierDiag) {
        const clampedDays = Math.min(365, Math.max(1, Math.trunc(staleVarianceDays || 14)));
        tasks.push(
          apiFetch<{ ok: true } & CourierAnomaliesPayload>(
            `/api/admin/courier-settlement-anomalies?staleDays=${clampedDays}&page=${anomalyPage}&pageSize=25`,
            {
              accessToken,
              locale,
            },
          ).then((r) => setCourierAnomalies(r)),
        );
      }
      await Promise.all(tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    anomalyPage,
    canBackups,
    canLegacyCourierDiag,
    canReconcile,
    canSettings,
    locale,
    messages.errors.INTERNAL_ERROR,
    staleVarianceDays,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveSystemSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !sysSettings) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/settings/system', {
        method: 'PATCH',
        accessToken,
        locale,
        body: {
          storeNameEn: sysSettings.storeNameEn,
          storeNameKm: sysSettings.storeNameKm,
          storePhone: sysSettings.storePhone ?? '',
          storeEmail: sysSettings.storeEmail ?? '',
          storeAddressEn: sysSettings.storeAddressEn ?? '',
          storeAddressKm: sysSettings.storeAddressKm ?? '',
          logoFileId: sysSettings.logoFileId ?? '',
          defaultLocale: sysSettings.defaultLocale,
          defaultCurrency: sysSettings.defaultCurrency,
          exchangeRateUsdToKhr: sysSettings.exchangeRateUsdToKhr,
          defaultTheme: sysSettings.defaultTheme,
          brandPrimaryHex: sysSettings.brandPrimaryHex,
          receiptPaperWidthMm: sysSettings.receiptPaperWidthMm,
          receiptHeaderEn: sysSettings.receiptHeaderEn ?? '',
          receiptHeaderKm: sysSettings.receiptHeaderKm ?? '',
          receiptFooterEn: sysSettings.receiptFooterEn ?? '',
          receiptFooterKm: sysSettings.receiptFooterKm ?? '',
          receiptShowLogo: sysSettings.receiptShowLogo,
          receiptShowCustomer: sysSettings.receiptShowCustomer,
          receiptShowSeller: sysSettings.receiptShowSeller,
          receiptDefaultLocale: sysSettings.receiptDefaultLocale,
          selfApprovalThresholdUsd: sysSettings.selfApprovalThresholdUsd ?? null,
          autoTransitOnWaybillAttach: sysSettings.autoTransitOnWaybillAttach ?? true,
          waybillAiMinConfidence: sysSettings.waybillAiMinConfidence ?? 0.7,
          waybillAiDailyUserLimit: sysSettings.waybillAiDailyUserLimit ?? 200,
          waybillAiDailyGlobalLimit: sysSettings.waybillAiDailyGlobalLimit ?? 1000,
          courierVarianceWriteoffAccountCode:
            (sysSettings.courierVarianceWriteoffAccountCode ?? '6030').trim() || undefined,
          courierStaleVarianceDays: sysSettings.courierStaleVarianceDays ?? 14,
          payoutBatchMaxRows: sysSettings.payoutBatchMaxRows ?? 500,
          payoutAutoSettleWithinTolerance: sysSettings.payoutAutoSettleWithinTolerance ?? false,
          codDeliveredUnpaidOverdueDays: sysSettings.codDeliveredUnpaidOverdueDays ?? 7,
          codInTransitOverdueDays: sysSettings.codInTransitOverdueDays ?? 7,
          codRequireWaybillBeforeDispatch: sysSettings.codRequireWaybillBeforeDispatch ?? true,
          codNoWaybillOverdueHours: sysSettings.codNoWaybillOverdueHours ?? 24,
          courierPayoutReconciliationEnabled:
            sysSettings.courierPayoutReconciliationEnabled ?? false,
        },
      });
      setNotice(
        locale === 'km'
          ? 'បានរក្សាទុកការកំណត់ប្រព័ន្ធ និងកត់ត្រាក្នុងប្រវត្តិត្រួតពិនិត្យរួចរាល់។'
          : 'System settings saved and logged to Audit Trail.',
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSequence = async (seq: DocumentSequenceRecord) => {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/document-sequences/${seq.id}`, {
        method: 'PATCH',
        accessToken,
        locale,
        body: {
          prefix: seq.prefix,
          startingNumber: seq.startingNumber,
          digitLength: seq.digitLength,
          annualReset: seq.annualReset,
        },
      });
      setNotice(
        locale === 'km'
          ? `បានធ្វើបច្ចុប្បន្នភាពលេខរៀង ${seq.documentType} រួចរាល់។`
          : `Updated sequence ${seq.documentType}.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveStoragePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !storagePolicy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/files/settings', {
        method: 'PUT',
        accessToken,
        locale,
        body: {
          allowedMimeTypes: storagePolicy.allowedMimeTypes,
          maxFileSizeBytes: storagePolicy.maxFileSizeBytes,
          uploadPermission: storagePolicy.uploadPermission,
          viewPermission: storagePolicy.viewPermission,
          downloadPermission: storagePolicy.downloadPermission,
          signedUrlTtlSeconds: storagePolicy.signedUrlTtlSeconds,
        },
      });
      setNotice(
        locale === 'km'
          ? 'បានធ្វើបច្ចុប្បន្នភាពគោលការណ៍សុវត្ថិភាពឃ្លាំងឯកសាររួចរាល់។'
          : 'Storage security policy updated.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setBusy(false);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !accessToken) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const normalizedMime = (file.type || 'application/octet-stream').trim().toLowerCase();
      if (storagePolicy) {
        if (file.size <= 0 || file.size > storagePolicy.maxFileSizeBytes) {
          throw new Error(messages.errors.FILE_TOO_LARGE);
        }
        const allowedMimes = storagePolicy.allowedMimeTypes.map((m) => m.trim().toLowerCase());
        if (!allowedMimes.includes(normalizedMime)) {
          throw new Error(messages.errors.FILE_TYPE_NOT_ALLOWED);
        }
      }

      const presign = await apiFetch<{
        ok: true;
        bucketName: string;
        storagePath: string;
        token: string;
        signedUrl: string;
        originalFilename: string;
      }>('/api/files/signed-upload-url', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          originalFilename: file.name,
          mimeType: normalizedMime,
          sizeBytes: file.size,
          entityType: uploadEntityType,
          notes: uploadNotes,
        },
      });

      const supabase = await ensureBrowserSupabaseClient();
      if (supabase) {
        const { error: storageErr } = await supabase.storage
          .from(presign.bucketName)
          .uploadToSignedUrl(presign.storagePath, presign.token, file, {
            contentType: normalizedMime,
          });
        if (storageErr) {
          throw new Error(storageErr.message || messages.errors.INTERNAL_ERROR);
        }
      } else {
        const putRes = await fetch(presign.signedUrl, {
          method: 'PUT',
          headers: { 'Content-Type': normalizedMime },
          body: file,
        });
        if (!putRes.ok) {
          throw new Error(messages.errors.INTERNAL_ERROR);
        }
      }

      await apiFetch('/api/files/confirm-upload', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          storagePath: presign.storagePath,
          originalFilename: file.name,
          mimeType: normalizedMime,
          entityType: uploadEntityType,
          notes: uploadNotes,
        },
      });

      setUploadNotes('');
      setNotice(
        locale === 'km'
          ? `បានផ្ទុកឡើងឯកសារ ${file.name} ទៅឃ្លាំងឯកជនរួចរាល់។`
          : `Uploaded ${file.name} to private bucket.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleGenerateSignedUrl = async (file: FileMetadataRecord) => {
    if (!accessToken) return;
    setError(null);
    try {
      const res = await apiFetch<{
        ok: true;
        signedUrl: string;
        expiresInSeconds: number;
      }>(`/api/files/${file.id}/signed-url`, { accessToken, locale });
      setSignedPreview({
        filename: file.originalFilename,
        url: res.signedUrl,
        ttl: res.expiresInSeconds,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestDeleteFile = (file: FileMetadataRecord) => {
    setConfirmRequest({
      severity: 'danger',
      title: messages.confirm.deleteTitle,
      targetLabel: file.originalFilename,
      targetMeta: `${file.entityType} · ${(file.sizeBytes / 1024).toFixed(1)} KB`,
      description:
        locale === 'km'
          ? 'ឯកសារនេះនឹងត្រូវបានលុបចេញពីប្រព័ន្ធផ្ទុកឯកជនជាអចិន្ត្រៃយ៍ ប្រសិនបើមិនមានកំណត់ត្រាភ្ជាប់។'
          : 'This file will be permanently deleted from private storage if unreferenced by business records.',
      impactNotes: [
        locale === 'km'
          ? 'ឯកសារដែលភ្ជាប់ជាមួយវិក្កយបត្រ ឡូហ្គោ ឬភស្តុតាងប្រតិបត្តិការអាចត្រូវបានការពារពីការលុប។'
          : 'Files linked to active logos or transaction records are protected against accidental removal.',
      ],
      showReason: true,
      confirmLabel: messages.controls.delete,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        setNotice(null);
        try {
          await apiFetch(`/api/files/${file.id}`, {
            method: 'DELETE',
            accessToken,
            locale,
          });
          setNotice(
            locale === 'km'
              ? `បានលុបឯកសារ ${file.originalFilename}`
              : `Deleted private file ${file.originalFilename}.`,
          );
          await loadData();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const handleSaveBackupSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !schedule) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/backups/schedule', {
        method: 'PUT',
        accessToken,
        locale,
        body: {
          autoEnabled: schedule.autoEnabled,
          frequency: schedule.frequency,
          retentionDays: schedule.retentionDays,
          includeStorageManifest: schedule.includeStorageManifest,
        },
      });
      setNotice(
        locale === 'km'
          ? 'បានធ្វើបច្ចុប្បន្នភាពកាលវិភាគបម្រុងទុករួចរាល់។'
          : 'Backup schedule updated.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setBusy(false);
    }
  };

  const handleManualBackup = async (scope: 'DATABASE' | 'STORAGE') => {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/backups/manual', {
        method: 'POST',
        accessToken,
        locale,
        body: { backupScope: scope, triggerType: 'MANUAL' },
      });
      setNotice(
        locale === 'km'
          ? `បានបង្កើតច្បាប់ចម្លងបម្រុងទុក (${scope === 'DATABASE' ? 'មូលដ្ឋានទិន្នន័យ' : 'បញ្ជីឯកសារ'}) និងផ្ទៀងផ្ទាត់សុវត្ថិភាពរួចរាល់។`
          : `${scope} backup snapshot completed and checksum verified.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadBackup = async (b: BackupRecordSummary) => {
    if (!accessToken) return;
    try {
      const res = await fetch(`/api/backups/${b.id}/download`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'x-locale': locale,
        },
      });
      if (!res.ok) {
        throw new Error(
          locale === 'km'
            ? `ទាញយកបរាជ័យ (${res.status})`
            : `Download failed (${res.status})`,
        );
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${b.backupCode}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestRestoreBackup = (backup: BackupRecordSummary) => {
    setConfirmRequest({
      severity: 'danger',
      title:
        locale === 'km'
          ? `បញ្ជាក់ការស្ដារទិន្នន័យសុវត្ថិភាព ៦ ជំហាន`
          : `Confirm 6-Step Safe Restore`,
      targetLabel: backup.backupCode,
      targetMeta: `${backup.backupScope} · v${backup.schemaVersion} · ${new Date(backup.createdAt).toLocaleString()}`,
      description:
        locale === 'km'
          ? `ប្រព័ន្ធនឹងស្ដារការកំណត់ ${backup.backupScope === 'DATABASE' ? 'មូលដ្ឋានទិន្នន័យ' : 'ឃ្លាំងឯកសារ'} ពី ${backup.backupCode} ដោយបង្កើតច្បាប់ចម្លងសុវត្ថិភាពជាមុនដោយស្វ័យប្រវត្តិ។`
          : `Restores ${backup.backupScope} configuration from ${backup.backupCode} with an automatic pre-restore safety snapshot.`,
      impactNotes:
        locale === 'km'
          ? [
              '១. ផ្ទៀងផ្ទាត់ភាពត្រឹមត្រូវនៃទិន្នន័យ និង SHA-256',
              `២. ពិនិត្យភាពត្រូវគ្នានៃរចនាសម្ព័ន្ធ (${backup.schemaVersion})`,
              '៣. បង្កើតច្បាប់ចម្លងសុវត្ថិភាពមុនពេលស្ដារដោយស្វ័យប្រវត្តិ',
              '៤. ស្ដារការកំណត់ប្រព័ន្ធដោយមិនលុបប្រវត្តិប្រតិបត្តិការឡើយ',
              '៥. កត់ត្រាទុកក្នុងប្រវត្តិស្ដារទិន្នន័យ និងប្រវត្តិត្រួតពិនិត្យ',
            ]
          : [
              '1. Validate SHA-256 checksum & payload integrity',
              `2. Verify schema compatibility (${backup.schemaVersion})`,
              '3. Automatically create a pre-restore safety snapshot',
              '4. Restore configuration settings without erasing transaction history',
              '5. Record immutable Restore History & Audit Log entry',
            ],
      requireReason: true,
      minReasonLength: 3,
      confirmLabel: locale === 'km' ? 'អនុវត្តការស្ដារសុវត្ថិភាព' : 'Execute Safe Restore',
      onConfirm: async () => {
        if (!accessToken) return;
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
          await apiFetch(`/api/backups/${backup.id}/restore`, {
            method: 'POST',
            accessToken,
            locale,
            body: { confirmRestore: true },
          });
          setNotice(
            locale === 'km'
              ? `បានស្ដារទិន្នន័យសុវត្ថិភាពពី ${backup.backupCode} ដោយជោគជ័យ។`
              : `Safe restore completed from ${backup.backupCode} with pre-restore safety snapshot.`,
          );
          await loadData();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        } finally {
          setBusy(false);
        }
      },
    });
  };

  return (
    <div className="space-y-6">
      <Phase7SchemaNotice schemaReady={schemaReady} />

      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">{messages.phase7.adminTitle}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {messages.phase7.adminSubtitle}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {canSettings && (
          <>
            <button
              type="button"
              onClick={() => setSubTab('settings')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                subTab === 'settings'
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
              }`}
            >
              <Settings className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'ហាង អត្រា និងវិក្កយបត្រ' : 'Store, FX & Receipt'}</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('sequences')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                subTab === 'sequences'
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
              }`}
            >
              <Hash className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'លេខរៀងឯកសារ' : 'Document Numbering'}</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('storage')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                subTab === 'storage'
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
              }`}
            >
              <FileKey2 className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'ឃ្លាំងឯកសារឯកជន' : 'Private File Storage'}</span>
            </button>
          </>
        )}
        {canBackups && (
          <button
            type="button"
            onClick={() => setSubTab('backups')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
              subTab === 'backups'
                ? 'bg-teal-700 text-white border-teal-700'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
            }`}
          >
            <DatabaseBackup className="w-3.5 h-3.5" />
            <span>{locale === 'km' ? 'បម្រុងទុក និងស្ដារទិន្នន័យ' : 'Backup & Restore'}</span>
          </button>
        )}
        {canReconcile && (
          <button
            type="button"
            onClick={() => setSubTab('reconciliation')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
              subTab === 'reconciliation'
                ? 'bg-teal-700 text-white border-teal-700'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>
              {locale === 'km' ? 'ផ្ទៀងផ្ទាត់ទិន្នន័យ និងភាពរួចរាល់' : 'Reconciliation & Readiness'}
            </span>
          </button>
        )}
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* 1. System & Receipt Settings */}
      {subTab === 'settings' && sysSettings && (
        <form
          onSubmit={(e) => void handleSaveSystemSettings(e)}
          className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-6"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'ឈ្មោះហាង (ភាសាអង់គ្លេស)' : 'Store Name (EN)'}
              </span>
              <input
                type="text"
                required
                value={sysSettings.storeNameEn}
                onChange={(e) =>
                  setSysSettings({ ...sysSettings, storeNameEn: e.target.value })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'ឈ្មោះហាង (ភាសាខ្មែរ)' : 'Store Name (KM)'}
              </span>
              <input
                type="text"
                required
                value={sysSettings.storeNameKm}
                onChange={(e) =>
                  setSysSettings({ ...sysSettings, storeNameKm: e.target.value })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'លេខទូរស័ព្ទហាង' : 'Store Phone'}
              </span>
              <input
                type="text"
                value={sysSettings.storePhone ?? ''}
                onChange={(e) =>
                  setSysSettings({ ...sysSettings, storePhone: e.target.value })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'អ៊ីមែលហាង' : 'Store Email'}
              </span>
              <input
                type="email"
                value={sysSettings.storeEmail ?? ''}
                onChange={(e) =>
                  setSysSettings({ ...sysSettings, storeEmail: e.target.value })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'អាសយដ្ឋានហាង (ភាសាអង់គ្លេស)' : 'Store Address (EN)'}
              </span>
              <input
                type="text"
                value={sysSettings.storeAddressEn ?? ''}
                onChange={(e) =>
                  setSysSettings({ ...sysSettings, storeAddressEn: e.target.value })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'អាសយដ្ឋានហាង (ភាសាខ្មែរ)' : 'Store Address (KM)'}
              </span>
              <input
                type="text"
                value={sysSettings.storeAddressKm ?? ''}
                onChange={(e) =>
                  setSysSettings({ ...sysSettings, storeAddressKm: e.target.value })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'ភាសាលំនាំដើម' : 'Default Locale'}
              </span>
              <select
                value={sysSettings.defaultLocale}
                onChange={(e) =>
                  setSysSettings({
                    ...sysSettings,
                    defaultLocale: e.target.value as 'km' | 'en',
                  })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="km">{locale === 'km' ? 'ភាសាខ្មែរ' : 'Khmer (km)'}</option>
                <option value="en">{locale === 'km' ? 'ភាសាអង់គ្លេស' : 'English (en)'}</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'រូបិយប័ណ្ណបង្ហាញលំនាំដើម' : 'Default Display Currency'}
              </span>
              <select
                value={sysSettings.defaultCurrency}
                onChange={(e) =>
                  setSysSettings({
                    ...sysSettings,
                    defaultCurrency: e.target.value as 'USD' | 'KHR',
                  })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="USD">{locale === 'km' ? 'ដុល្លារ' : 'USD'}</option>
                <option value="KHR">{locale === 'km' ? 'រៀល' : 'KHR'}</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'អត្រាប្តូរប្រាក់ (១ ដុល្លារ → រៀល)' : 'FX Rate (1 USD → KHR)'}
              </span>
              <input
                type="number"
                step="1"
                min="100"
                required
                value={sysSettings.exchangeRateUsdToKhr}
                onChange={(e) =>
                  setSysSettings({
                    ...sysSettings,
                    exchangeRateUsdToKhr: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'ពណ៌សម្គាល់ហាង' : 'Brand Primary Color'}
              </span>
              <input
                type="color"
                value={sysSettings.brandPrimaryHex}
                onChange={(e) =>
                  setSysSettings({ ...sysSettings, brandPrimaryHex: e.target.value })
                }
                className="w-full h-9 p-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="space-y-1 sm:col-span-2 lg:col-span-2">
              <span className="font-medium">
                {locale === 'km'
                  ? 'ដែនកំណត់អនុម័តខ្លួនឯងរបស់អ្នកគ្រប់គ្រង (ដុល្លារ — ទទេ = បិទ)'
                  : 'Admin Self-Approval Threshold (USD — blank = disabled)'}
              </span>
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder={locale === 'km' ? 'គ្មានដែនកំណត់ (ទទេ)' : 'Disabled (no cap)'}
                value={sysSettings.selfApprovalThresholdUsd ?? ''}
                onChange={(e) =>
                  setSysSettings({
                    ...sysSettings,
                    selfApprovalThresholdUsd:
                      e.target.value.trim() === '' ? null : Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
              <span className="block text-[11px] text-slate-500">
                {messages.phase7.selfApprovalThresholdHelp}
              </span>
            </label>
            <div className="sm:col-span-2 lg:col-span-2 flex flex-col justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3 py-2.5">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sysSettings.autoTransitOnWaybillAttach ?? true}
                  onChange={(e) =>
                    setSysSettings({
                      ...sysSettings,
                      autoTransitOnWaybillAttach: e.target.checked,
                    })
                  }
                />
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {locale === 'km'
                    ? 'ប្តូរស្ថានភាពដឹកជញ្ជូនទៅកំពុងដឹកដោយស្វ័យប្រវត្តិពេលភ្ជាប់ប័ណ្ណដឹក'
                    : 'Auto-transition COD PENDING_DISPATCH to IN_TRANSIT when attaching a waybill'}
                </span>
              </label>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {locale === 'km'
                  ? 'នៅពេលបើក (លំនាំដើម) ការភ្ជាប់ប័ណ្ណដឹកជញ្ជូនទៅវិក្កយបត្រទូទាត់ពេលដឹកដែលរង់ចាំបញ្ជូន នឹងប្តូរស្ថានភាពទៅកំពុងដឹកជញ្ជូនដោយស្វ័យប្រវត្តិ។'
                  : 'When enabled (default), attaching or linking a courier waybill to a COD invoice in PENDING_DISPATCH automatically transitions delivery_status to IN_TRANSIT.'}
              </span>
            </div>
            <label className="space-y-1 sm:col-span-2 lg:col-span-2">
              <span className="font-medium">
                {locale === 'km'
                  ? 'កម្រិតទំនុកចិត្តស្កេនប័ណ្ណដឹកអប្បបរមា (០.០០ - ១.០០)'
                  : 'Waybill AI Minimum Confidence Threshold (0.00 - 1.00)'}
              </span>
              <input
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={sysSettings.waybillAiMinConfidence ?? 0.7}
                onChange={(e) =>
                  setSysSettings({
                    ...sysSettings,
                    waybillAiMinConfidence: Math.min(1, Math.max(0, Number(e.target.value) || 0)),
                  })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
              <span className="block text-[11px] text-slate-500">
                {locale === 'km'
                  ? 'លំនាំដើម ០.៧០ — ប្រសិនបើការស្កេនទាញយកមានទំនុកចិត្តទាបជាងតម្លៃនេះ ឬខ្វះបាកូដ ប័ណ្ណនឹងត្រូវកំណត់ឱ្យស្កេនឡើងវិញ ហើយទាមទារការអនុម័តមុនពេលទូទាត់។'
                  : 'Default 0.70 — AI extractions below this confidence, without barcodes, or failing triple-check are forced to NEEDS_RESCAN and blocked from payout until approved.'}
              </span>
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km'
                  ? 'ដែនកំណត់ស្កេនប័ណ្ណដឹកប្រចាំថ្ងៃ / ម្នាក់'
                  : 'Waybill AI Daily Cap / User'}
              </span>
              <input
                type="number"
                step="1"
                min="0"
                max="100000"
                value={sysSettings.waybillAiDailyUserLimit ?? 200}
                onChange={(e) =>
                  setSysSettings({
                    ...sysSettings,
                    waybillAiDailyUserLimit: Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                  })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
              <span className="block text-[11px] text-slate-500">
                {locale === 'km'
                  ? 'លំនាំដើម ២០០ ដង/ថ្ងៃ/បុគ្គលិក'
                  : 'Default 200 extractions/user/day'}
              </span>
            </label>
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km'
                  ? 'ដែនកំណត់ស្កេនប័ណ្ណដឹកសរុបប្រចាំថ្ងៃ'
                  : 'Waybill AI Global Daily Cap'}
              </span>
              <input
                type="number"
                step="1"
                min="0"
                max="1000000"
                value={sysSettings.waybillAiDailyGlobalLimit ?? 1000}
                onChange={(e) =>
                  setSysSettings({
                    ...sysSettings,
                    waybillAiDailyGlobalLimit: Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                  })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
              <span className="block text-[11px] text-slate-500">
                {waybillAiUsage
                  ? locale === 'km'
                    ? `ការប្រើថ្ងៃនេះ (${waybillAiUsage.usageDate}): ${waybillAiUsage.globalUsed.toLocaleString()} / ${waybillAiUsage.globalLimit.toLocaleString()} សរុប`
                    : `Today (${waybillAiUsage.usageDate}): ${waybillAiUsage.globalUsed.toLocaleString()} / ${waybillAiUsage.globalLimit.toLocaleString()} total`
                  : locale === 'km'
                    ? 'លំនាំដើម ១,០០០ ដង/ថ្ងៃ សម្រាប់ហាងទាំងមូល'
                    : 'Default 1,000 extractions/day store-wide'}
              </span>
            </label>
            <label className="space-y-1 sm:col-span-2 lg:col-span-2">
              <span className="font-medium">
                {locale === 'km'
                  ? 'កូដគណនីចំណាយលុបចោលគម្លាតដឹកជញ្ជូន'
                  : 'Courier Variance Write-Off Account Code'}
              </span>
              <input
                type="text"
                maxLength={20}
                value={sysSettings.courierVarianceWriteoffAccountCode ?? '6030'}
                onChange={(e) =>
                  setSysSettings({
                    ...sysSettings,
                    courierVarianceWriteoffAccountCode: e.target.value,
                  })
                }
                placeholder="6030"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
              <span className="block text-[11px] text-slate-500">
                {locale === 'km'
                  ? 'លំនាំដើម 6030 — ត្រូវតែជាកូដគណនីសកម្មក្នុងប្លង់គណនី ប្រើសម្រាប់កត់ត្រាឥណពន្ធពេលបិទសមតុល្យខ្វះ។'
                  : 'Default 6030 (Shipping & Delivery Expense) — must match an active Chart of Accounts code used to debit courier variance write-offs.'}
              </span>
            </label>
            <label className="space-y-1 sm:col-span-2 lg:col-span-2">
              <span className="font-medium">
                {locale === 'km'
                  ? 'ចំនួនថ្ងៃកំណត់ភាពខុសគ្នាដឹកជញ្ជូនយូរអង្វែង (ថ្ងៃ)'
                  : 'Stale Courier Variance Threshold (Days)'}
              </span>
              <input
                type="number"
                step="1"
                min="1"
                max="365"
                value={sysSettings.courierStaleVarianceDays ?? 14}
                onChange={(e) => {
                  const next = Math.min(365, Math.max(1, Math.trunc(Number(e.target.value) || 14)));
                  setSysSettings({
                    ...sysSettings,
                    courierStaleVarianceDays: next,
                  });
                  setStaleVarianceDays(next);
                  setAnomalyPage(1);
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
              <span className="block text-[11px] text-slate-500">
                {locale === 'km'
                  ? 'លំនាំដើម ១៤ ថ្ងៃ — ប័ណ្ណដែលមានគម្លាត ឬជម្លោះលើសពីចំនួនថ្ងៃនេះនឹងត្រូវបង្ហាញក្នុងការត្រួតពិនិត្យ។'
                  : 'Default 14 days — VARIANCE_FLAGGED or DISPUTED shipments older than this threshold are flagged in the read-only Admin Legacy Diagnostic.'}
              </span>
            </label>
            <label className="space-y-1 sm:col-span-2 lg:col-span-2">
              <span className="font-medium">
                {locale === 'km'
                  ? 'ចំនួនជួរអតិបរមាក្នុងបញ្ជីទូទាត់នាំចូល'
                  : 'Payout Batch Max Rows (.xlsx Import Cap)'}
              </span>
              <input
                type="number"
                step="1"
                min="1"
                max="5000"
                value={sysSettings.payoutBatchMaxRows ?? 500}
                onChange={(e) => {
                  const next = Math.min(5000, Math.max(1, Math.trunc(Number(e.target.value) || 500)));
                  setSysSettings({
                    ...sysSettings,
                    payoutBatchMaxRows: next,
                  });
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
              <span className="block text-[11px] text-slate-500">
                {locale === 'km'
                  ? 'លំនាំដើម ៥០០ ជួរ (អតិបរមា ៥,០០០) — កំណត់ចំនួនប័ណ្ណដឹកជញ្ជូនខ្ពស់បំផុតក្នុងការផ្ទុកឡើង ឬទូទាត់បញ្ជីម្តង។'
                  : 'Default 500 rows (range 1–5000) — caps the maximum number of rows accepted per .xlsx payout preview or batch settlement.'}
              </span>
            </label>
            <label className="space-y-1 sm:col-span-2 lg:col-span-2">
              <span className="font-medium">
                {locale === 'km'
                  ? 'កម្រិតថ្ងៃបញ្ញើដល់ដៃតែមិនទាន់បង់'
                  : 'COD Delivered-Unpaid Overdue Threshold (Days)'}
              </span>
              <input
                type="number"
                step="1"
                min="1"
                max="365"
                value={sysSettings.codDeliveredUnpaidOverdueDays ?? 7}
                onChange={(e) => {
                  const next = Math.min(365, Math.max(1, Math.trunc(Number(e.target.value) || 7)));
                  setSysSettings({
                    ...sysSettings,
                    codDeliveredUnpaidOverdueDays: next,
                  });
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
              <span className="block text-[11px] text-slate-500">
                {locale === 'km'
                  ? 'លំនាំដើម ៧ ថ្ងៃ — បញ្ញើដែលបានដឹកដល់លើសពីចំនួនថ្ងៃនេះដោយមិនទាន់ទូទាត់នឹងបង្ហាញក្នុងបញ្ជីបញ្ហា។'
                  : 'Default 7 days — delivered COD parcels unpaid beyond this threshold appear in the Courier Exception Queue.'}
              </span>
            </label>
            <label className="space-y-1 sm:col-span-2 lg:col-span-2">
              <span className="font-medium">
                {locale === 'km'
                  ? 'កម្រិតថ្ងៃបញ្ញើកំពុងដឹកជញ្ជូនយូរ'
                  : 'COD In-Transit Overdue Threshold (Days)'}
              </span>
              <input
                type="number"
                step="1"
                min="1"
                max="365"
                value={sysSettings.codInTransitOverdueDays ?? 7}
                onChange={(e) => {
                  const next = Math.min(365, Math.max(1, Math.trunc(Number(e.target.value) || 7)));
                  setSysSettings({
                    ...sysSettings,
                    codInTransitOverdueDays: next,
                  });
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
              <span className="block text-[11px] text-slate-500">
                {locale === 'km'
                  ? 'លំនាំដើម ៧ ថ្ងៃ — បញ្ញើដែលកំពុងដឹកជញ្ជូនលើសពីចំនួនថ្ងៃនេះនឹងបង្ហាញក្នុងបញ្ជីបញ្ហា។'
                  : 'Default 7 days — in-transit COD shipments older than this threshold appear in the Courier Exception Queue.'}
              </span>
            </label>
            <div className="sm:col-span-2 lg:col-span-2 flex flex-col justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3 py-2.5">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sysSettings.payoutAutoSettleWithinTolerance ?? false}
                  onChange={(e) =>
                    setSysSettings({
                      ...sysSettings,
                      payoutAutoSettleWithinTolerance: e.target.checked,
                    })
                  }
                />
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {locale === 'km'
                    ? 'ទូទាត់បញ្ជីដោយស្វ័យប្រវត្តិក្នុងដែនកំណត់គម្លាតអនុញ្ញាត (លំនាំដើម៖ បិទ)'
                    : 'Auto-settle payout rows within courier tolerance_khr (default: OFF)'}
                </span>
              </label>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {locale === 'km'
                  ? 'លំនាំដើម បិទ — នៅពេលបើក ជួរទូទាត់ដែលខុសគ្នាតិចតួចក្នុងដែនកំណត់អនុញ្ញាតនឹងទូទាត់ដោយស្វ័យប្រវត្តិ ហើយកត់ត្រាទុកក្នុងប្រវត្តិត្រួតពិនិត្យ។ ការខុសលើសដែនកំណត់នៅតែទាមទារការអនុម័តជានិច្ច។'
                  : 'Default OFF — when enabled, payout rows with small non-zero differences within courier_fee_rules.tolerance_khr settle without extra approval and flag the batch/audit log. Out-of-tolerance variances always require cod.variance.approve.'}
              </span>
            </div>
            <div className="sm:col-span-2 lg:col-span-2 flex flex-col justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3 py-2.5">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sysSettings.codRequireWaybillBeforeDispatch ?? true}
                  onChange={(e) =>
                    setSysSettings({
                      ...sysSettings,
                      codRequireWaybillBeforeDispatch: e.target.checked,
                    })
                  }
                />
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {messages.phase7.codRequireWaybillSettingLabel}
                </span>
              </label>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {messages.phase7.codRequireWaybillSettingDesc}
              </span>
            </div>
            <label className="space-y-1 sm:col-span-2 lg:col-span-2">
              <span className="font-medium">
                {messages.phase7.codNoWaybillOverdueHoursLabel}
              </span>
              <input
                type="number"
                step="1"
                min="1"
                max="720"
                value={sysSettings.codNoWaybillOverdueHours ?? 24}
                onChange={(e) => {
                  const next = Math.min(720, Math.max(1, Math.trunc(Number(e.target.value) || 24)));
                  setSysSettings({
                    ...sysSettings,
                    codNoWaybillOverdueHours: next,
                  });
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
              <span className="block text-[11px] text-slate-500">
                {locale === 'km'
                  ? 'លំនាំដើម ២៤ ម៉ោង (ចន្លោះ ១–៧២០ ម៉ោង) — បញ្ញើដែលគ្មានប័ណ្ណដឹកលើសចំនួនម៉ោងនេះនឹងបង្ហាញក្នុងបញ្ជីបញ្ហា និងតម្រងយឺតពេល។'
                  : 'Default 24 hours (1–720) — COD orders still missing a waybill past this age appear in the Overdue filter and Exception Queue.'}
              </span>
            </label>
            <div className="sm:col-span-2 lg:col-span-4 flex flex-col justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3 py-2.5">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sysSettings.courierPayoutReconciliationEnabled ?? false}
                  onChange={(e) =>
                    setSysSettings({
                      ...sysSettings,
                      courierPayoutReconciliationEnabled: e.target.checked,
                    })
                  }
                />
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {messages.phase7.courierPayoutReconciliationSettingLabel}
                </span>
              </label>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {messages.phase7.courierPayoutReconciliationSettingDesc}
              </span>
            </div>
          </div>
          <p className="text-[11px] text-slate-500">
            {locale === 'km'
              ? 'ការធ្វើបច្ចុប្បន្នភាពអត្រាប្តូរប្រាក់អនុវត្តចំពោះប្រតិបត្តិការថ្មីប៉ុណ្ណោះ កំណត់ត្រាចាស់ៗត្រូវបានរក្សាទុកដដែល។ ការកំណត់ដែនកំណត់អនុម័តខ្លួនឯងនឹងរារាំងអ្នកគ្រប់គ្រងមិនឱ្យអនុម័តសំណើផ្ទាល់ខ្លួនដែលលើសពីទឹកប្រាក់នោះ។'
              : 'Updating FX Rate applies to future transactions only; historical sales, purchases, and journal snapshots remain immutable. Setting an Admin Self-Approval Threshold blocks Admins from approving their own requests above that USD value.'}
          </p>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4 text-xs">
            <h3 className="font-semibold">
              {locale === 'km'
                ? 'ការកំណត់វិក្កយបត្របោះពុម្ព (៥៨ ម.ម / ៨០ ម.ម)'
                : 'Thermal Receipt Configuration (58mm / 80mm)'}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'ទទឹងក្រដាស' : 'Paper Width'}
                </span>
                <select
                  value={sysSettings.receiptPaperWidthMm}
                  onChange={(e) =>
                    setSysSettings({
                      ...sysSettings,
                      receiptPaperWidthMm: Number(e.target.value) === 58 ? 58 : 80,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value={80}>{locale === 'km' ? '៨០ ម.ម ស្តង់ដារ' : '80mm Standard'}</option>
                  <option value={58}>{locale === 'km' ? '៥៨ ម.ម តូច' : '58mm Compact'}</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'ភាសាលំនាំដើមវិក្កយបត្រ' : 'Receipt Default Language'}
                </span>
                <select
                  value={sysSettings.receiptDefaultLocale}
                  onChange={(e) =>
                    setSysSettings({
                      ...sysSettings,
                      receiptDefaultLocale: e.target.value as 'km' | 'en',
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="km">{locale === 'km' ? 'ភាសាខ្មែរ' : 'Khmer'}</option>
                  <option value="en">{locale === 'km' ? 'ភាសាអង់គ្លេស' : 'English'}</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'ឯកសារឡូហ្គោវិក្កយបត្រ' : 'Receipt Logo File'}
                </span>
                <select
                  value={sysSettings.logoFileId ?? ''}
                  onChange={(e) =>
                    setSysSettings({
                      ...sysSettings,
                      logoFileId: e.target.value || null,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">{locale === 'km' ? 'គ្មាន' : 'None'}</option>
                  {files
                    .filter((f) => f.entityType === 'LOGO')
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.originalFilename}
                      </option>
                    ))}
                </select>
              </label>
              <div className="flex flex-col justify-center gap-1.5">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={sysSettings.receiptShowLogo}
                    onChange={(e) =>
                      setSysSettings({ ...sysSettings, receiptShowLogo: e.target.checked })
                    }
                  />
                  <span>{locale === 'km' ? 'បង្ហាញឡូហ្គោហាង' : 'Show Store Logo'}</span>
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={sysSettings.receiptShowCustomer}
                    onChange={(e) =>
                      setSysSettings({ ...sysSettings, receiptShowCustomer: e.target.checked })
                    }
                  />
                  <span>{locale === 'km' ? 'បង្ហាញអតិថិជន' : 'Show Customer'}</span>
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={sysSettings.receiptShowSeller}
                    onChange={(e) =>
                      setSysSettings({ ...sysSettings, receiptShowSeller: e.target.checked })
                    }
                  />
                  <span>{locale === 'km' ? 'បង្ហាញអ្នកគិតលុយ / អ្នកលក់' : 'Show Cashier / Seller'}</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'បាតវិក្កយបត្រ (ភាសាអង់គ្លេស)' : 'Receipt Footer (EN)'}
                </span>
                <input
                  type="text"
                  value={sysSettings.receiptFooterEn ?? ''}
                  onChange={(e) =>
                    setSysSettings({ ...sysSettings, receiptFooterEn: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'បាតវិក្កយបត្រ (ភាសាខ្មែរ)' : 'Receipt Footer (KM)'}
                </span>
                <input
                  type="text"
                  value={sysSettings.receiptFooterKm ?? ''}
                  onChange={(e) =>
                    setSysSettings({ ...sysSettings, receiptFooterKm: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'រក្សាទុកការកំណត់' : 'Save Settings'}</span>
            </button>
          </div>
        </form>
      )}

      {/* 2. Document Numbering (8 Types, Separate from SKU, No Stock Transfer) */}
      {subTab === 'sequences' && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
            {locale === 'km'
              ? 'លេខរៀងឯកសារត្រូវបានបង្កើតដោយសុវត្ថិភាព មិនប្រើលេខដែលចេញរួចម្តងទៀតឡើយ ហើយបំបែកដាច់ពីលេខកូដទំនិញ។'
              : 'Document sequences are concurrency-safe, never reuse issued numbers, and remain isolated from SKU sequences.'}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'ប្រភេទឯកសារ' : 'Document Type'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'បុព្វបទ' : 'Prefix'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ឆ្នាំ' : 'Year'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'លេខចាប់ផ្តើម' : 'Start #'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'លេខបច្ចុប្បន្ន' : 'Current #'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ចំនួនខ្ទង់' : 'Digits'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'កំណត់ឡើងវិញប្រចាំឆ្នាំ' : 'Annual Reset'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'លេខបន្ទាប់' : 'Next Preview'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                {sequences.map((seq) => (
                  <tr key={seq.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{seq.documentType}</td>
                    <td className="px-4 py-3">
                      <input
                        type="text"
                        value={seq.prefix}
                        onChange={(e) =>
                          setSequences((prev) =>
                            prev.map((s) =>
                              s.id === seq.id ? { ...s, prefix: e.target.value.toUpperCase() } : s,
                            ),
                          )
                        }
                        className="w-20 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </td>
                    <td className="px-4 py-3">{seq.sequenceYear}</td>
                    <td className="px-4 py-3">
                      <input
                        type="number"
                        min={1}
                        value={seq.startingNumber}
                        onChange={(e) =>
                          setSequences((prev) =>
                            prev.map((s) =>
                              s.id === seq.id
                                ? { ...s, startingNumber: Number(e.target.value) }
                                : s,
                            ),
                          )
                        }
                        className="w-20 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </td>
                    <td className="px-4 py-3 text-slate-500">{seq.currentNumber}</td>
                    <td className="px-4 py-3">
                      <input
                        type="number"
                        min={3}
                        max={10}
                        value={seq.digitLength}
                        onChange={(e) =>
                          setSequences((prev) =>
                            prev.map((s) =>
                              s.id === seq.id ? { ...s, digitLength: Number(e.target.value) } : s,
                            ),
                          )
                        }
                        className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        checked={seq.annualReset}
                        onChange={(e) =>
                          setSequences((prev) =>
                            prev.map((s) =>
                              s.id === seq.id ? { ...s, annualReset: e.target.checked } : s,
                            ),
                          )
                        }
                      />
                    </td>
                    <td className="px-4 py-3 font-mono text-teal-700 dark:text-teal-400">
                      {seq.nextPreview}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveSequence(seq)}
                        className="px-2.5 py-1 rounded bg-teal-700 text-white font-medium cursor-pointer disabled:opacity-50"
                      >
                        {locale === 'km' ? 'រក្សាទុក' : 'Save'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. Private File Storage & Signed URLs */}
      {subTab === 'storage' && storagePolicy && (
        <div className="space-y-6">
          <form
            onSubmit={(e) => void handleSaveStoragePolicy(e)}
            className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 text-xs"
          >
            <h2 className="text-sm font-semibold">
              {locale === 'km'
                ? `គោលការណ៍ឃ្លាំងឯកសារឯកជន (${storagePolicy.privateBucketName})`
                : `Private Bucket Policy (${storagePolicy.privateBucketName})`}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'ប្រភេទឯកសារអនុញ្ញាត (បំបែកដោយក្បៀស)' : 'Allowed MIME Types (comma-separated)'}
                </span>
                <input
                  type="text"
                  value={storagePolicy.allowedMimeTypes.join(', ')}
                  onChange={(e) =>
                    setStoragePolicy({
                      ...storagePolicy,
                      allowedMimeTypes: e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'ទំហំឯកសារអតិបរមា (បៃ)' : 'Max File Size (Bytes)'}
                </span>
                <input
                  type="number"
                  min={102400}
                  max={52428800}
                  value={storagePolicy.maxFileSizeBytes}
                  onChange={(e) =>
                    setStoragePolicy({
                      ...storagePolicy,
                      maxFileSizeBytes: Number(e.target.value),
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'រយៈពេលតំណភ្ជាប់សុវត្ថិភាព (វិនាទី)' : 'Signed URL TTL (Seconds)'}
                </span>
                <input
                  type="number"
                  min={60}
                  max={3600}
                  value={storagePolicy.signedUrlTtlSeconds}
                  onChange={(e) =>
                    setStoragePolicy({
                      ...storagePolicy,
                      signedUrlTtlSeconds: Number(e.target.value),
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'សិទ្ធិផ្ទុកឯកសារឡើង' : 'Upload Permission'}
                </span>
                <select
                  value={storagePolicy.uploadPermission}
                  onChange={(e) =>
                    setStoragePolicy({
                      ...storagePolicy,
                      uploadPermission: e.target.value as PermissionKey,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {PERMISSION_CATALOG.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.key}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'សិទ្ធិមើលឯកសារ' : 'View Permission'}
                </span>
                <select
                  value={storagePolicy.viewPermission}
                  onChange={(e) =>
                    setStoragePolicy({
                      ...storagePolicy,
                      viewPermission: e.target.value as PermissionKey,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {PERMISSION_CATALOG.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.key}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-medium">
                  {locale === 'km' ? 'សិទ្ធិទាញយកឯកសារ' : 'Download Permission'}
                </span>
                <select
                  value={storagePolicy.downloadPermission}
                  onChange={(e) =>
                    setStoragePolicy({
                      ...storagePolicy,
                      downloadPermission: e.target.value as PermissionKey,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {PERMISSION_CATALOG.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.key}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy}
                className="px-3.5 py-2 rounded-lg bg-teal-700 text-white font-medium cursor-pointer disabled:opacity-60"
              >
                {locale === 'km' ? 'រក្សាទុកគោលការណ៍ឃ្លាំងឯកសារ' : 'Save Storage Policy'}
              </button>
            </div>
          </form>

          {/* Upload File */}
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-wrap items-end gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-medium">
                {locale === 'km' ? 'ប្រភេទឯកសារ' : 'Entity Type'}
              </span>
              <select
                value={uploadEntityType}
                onChange={(e) =>
                  setUploadEntityType(e.target.value as typeof uploadEntityType)
                }
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="EVIDENCE">{locale === 'km' ? 'ភស្តុតាង' : 'EVIDENCE'}</option>
                <option value="LOGO">{locale === 'km' ? 'ឡូហ្គោ' : 'LOGO'}</option>
                <option value="PRODUCT">{locale === 'km' ? 'ផលិតផល' : 'PRODUCT'}</option>
                <option value="VARIANT">{locale === 'km' ? 'ប្រភេទទំនិញ' : 'VARIANT'}</option>
                <option value="PURCHASE">{locale === 'km' ? 'ការទិញចូល' : 'PURCHASE'}</option>
                <option value="EXPENSE">{locale === 'km' ? 'ចំណាយ' : 'EXPENSE'}</option>
                <option value="TRANSACTION">{locale === 'km' ? 'ប្រតិបត្តិការ' : 'TRANSACTION'}</option>
              </select>
            </label>
            <label className="space-y-1 flex-1 min-w-[200px]">
              <span className="font-medium">
                {locale === 'km' ? 'កំណត់សម្គាល់ (ស្រេចចិត្ត)' : 'Notes (optional)'}
              </span>
              <input
                type="text"
                value={uploadNotes}
                onChange={(e) => setUploadNotes(e.target.value)}
                placeholder={
                  locale === 'km'
                    ? 'រូបវិក្កយបត្រ ឡូហ្គោហាង ឬឯកសារភ្ជាប់...'
                    : 'Receipt scan, store logo, invoice attachment...'
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-medium cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'ផ្ទុកឯកសារឯកជនឡើង' : 'Upload Private File'}</span>
              <input
                type="file"
                className="hidden"
                onChange={(e) => void handleFileSelected(e)}
              />
            </label>
          </div>

          {signedPreview && (
            <div className="p-4 rounded-xl bg-teal-50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800 text-xs space-y-1.5">
              <p className="font-semibold">
                {locale === 'km'
                  ? `តំណភ្ជាប់បណ្ដោះអាសន្ន (${signedPreview.filename} · ផុតកំណត់ក្នុង ${signedPreview.ttl} វិនាទី)`
                  : `Temporary Signed URL (${signedPreview.filename} · expires in ${signedPreview.ttl}s)`}
              </p>
              <a
                href={signedPreview.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block font-mono text-[11px] text-teal-800 dark:text-teal-300 underline break-all"
              >
                {signedPreview.url}
              </a>
            </div>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 font-semibold">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'ឈ្មោះឯកសារ' : 'Filename'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ប្រភេទ' : 'Entity'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ទម្រង់ឯកសារ' : 'MIME'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'ទំហំ' : 'Size'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                {files.map((f) => (
                  <tr key={f.id}>
                    <td className="px-4 py-3 font-medium">{f.originalFilename}</td>
                    <td className="px-4 py-3 font-mono">{f.entityType}</td>
                    <td className="px-4 py-3 font-mono text-slate-500">{f.mimeType}</td>
                    <td className="px-4 py-3 text-right">
                      {(f.sizeBytes / 1024).toFixed(1)} {locale === 'km' ? 'គីឡូបៃ' : 'KB'}
                    </td>
                    <td className="px-4 py-3 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() => void handleGenerateSignedUrl(f)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 cursor-pointer"
                      >
                        <Link2 className="w-3 h-3" />
                        <span>{locale === 'km' ? 'តំណភ្ជាប់សុវត្ថិភាព' : 'Signed URL'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDeleteFile(f)}
                        className="p-1 text-red-600 cursor-pointer"
                        aria-label={locale === 'km' ? 'លុបឯកសារ' : 'Delete file'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
                {!loading && files.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      {locale === 'km' ? 'មិនទាន់មានឯកសារឯកជនបានផ្ទុកឡើងទេ។' : 'No private files uploaded yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. Backup & 6-Step Controlled Restore */}
      {subTab === 'backups' && schedule && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <form
              onSubmit={(e) => void handleSaveBackupSchedule(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 text-xs"
            >
              <h2 className="text-sm font-semibold">
                {locale === 'km' ? 'គោលការណ៍រក្សាទុកបម្រុងតាមកាលវិភាគ' : 'Scheduled Backup Retention Policy'}
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={schedule.autoEnabled}
                    onChange={(e) =>
                      setSchedule({ ...schedule, autoEnabled: e.target.checked })
                    }
                  />
                  <span>{locale === 'km' ? 'បើកកាលវិភាគស្វ័យប្រវត្តិ' : 'Automatic Schedule Enabled'}</span>
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={schedule.includeStorageManifest}
                    onChange={(e) =>
                      setSchedule({
                        ...schedule,
                        includeStorageManifest: e.target.checked,
                      })
                    }
                  />
                  <span>{locale === 'km' ? 'រួមបញ្ចូលបញ្ជីឃ្លាំងឯកសារ' : 'Include Storage Manifest'}</span>
                </label>
                <label className="space-y-1">
                  <span className="font-medium">{locale === 'km' ? 'ភាពញឹកញាប់' : 'Frequency'}</span>
                  <select
                    value={schedule.frequency}
                    onChange={(e) =>
                      setSchedule({
                        ...schedule,
                        frequency: e.target.value as 'DAILY' | 'WEEKLY' | 'MONTHLY',
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="DAILY">{locale === 'km' ? 'ប្រចាំថ្ងៃ' : 'DAILY'}</option>
                    <option value="WEEKLY">{locale === 'km' ? 'ប្រចាំសប្ដាហ៍' : 'WEEKLY'}</option>
                    <option value="MONTHLY">{locale === 'km' ? 'ប្រចាំខែ' : 'MONTHLY'}</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-medium">
                    {locale === 'km' ? 'រយៈពេលរក្សាទុក (ថ្ងៃ)' : 'Retention (Days)'}
                  </span>
                  <input
                    type="number"
                    min={7}
                    max={365}
                    value={schedule.retentionDays}
                    onChange={(e) =>
                      setSchedule({
                        ...schedule,
                        retentionDays: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                  />
                </label>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3.5 py-2 rounded-lg bg-teal-700 text-white font-medium cursor-pointer disabled:opacity-60"
                >
                  {locale === 'km' ? 'រក្សាទុកកាលវិភាគ' : 'Save Schedule'}
                </button>
              </div>
            </form>

            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 text-xs">
              <h2 className="text-sm font-semibold">
                {locale === 'km'
                  ? 'ច្បាប់ចម្លងបម្រុងទុកដោយដៃ (មូលដ្ឋានទិន្នន័យ និងឃ្លាំងឯកសារដាច់ដោយឡែក)'
                  : 'Manual Snapshots (DB & Storage Separate)'}
              </h2>
              <p className="text-slate-500 leading-relaxed">
                {locale === 'km'
                  ? 'ច្បាប់ចម្លងមូលដ្ឋានទិន្នន័យ និងបញ្ជីឃ្លាំងឯកសារឯកជនត្រូវបានថតទុកដាច់ដោយឡែកពីគ្នា ដោយមានការផ្ទៀងផ្ទាត់សុវត្ថិភាព SHA-256។'
                  : 'Database snapshots and private Storage manifests are captured separately with SHA-256 checksum verification.'}
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleManualBackup('DATABASE')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-medium cursor-pointer disabled:opacity-60"
                >
                  <DatabaseBackup className="w-4 h-4" />
                  <span>{locale === 'km' ? 'បម្រុងទុកមូលដ្ឋានទិន្នន័យ' : 'Run Database Backup'}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleManualBackup('STORAGE')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-medium cursor-pointer disabled:opacity-60"
                >
                  <FileKey2 className="w-4 h-4" />
                  <span>{locale === 'km' ? 'បម្រុងទុកបញ្ជីឃ្លាំងឯកសារ' : 'Run Storage Manifest Backup'}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Backup Records */}
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
              {locale === 'km'
                ? 'កំណត់ត្រាបម្រុងទុក និងការផ្ទៀងផ្ទាត់សុវត្ថិភាព'
                : 'Backup Records & Integrity Checksums'}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 font-semibold">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'កូដ' : 'Code'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'វិសាលភាព' : 'Scope'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ប្រភពបង្កើត' : 'Trigger'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                    <th className="px-4 py-3">SHA-256</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'កាលបរិច្ឆេទបង្កើត' : 'Created'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                  {backups.map((b) => (
                    <tr key={b.id}>
                      <td className="px-4 py-3 font-mono font-semibold">{b.backupCode}</td>
                      <td className="px-4 py-3 font-mono">{b.backupScope}</td>
                      <td className="px-4 py-3">{b.triggerType}</td>
                      <td className="px-4 py-3">{b.status}</td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                        {b.checksumSha256.slice(0, 14)}...
                      </td>
                      <td className="px-4 py-3 text-slate-500">
                        {new Date(b.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right space-x-2">
                        <button
                          type="button"
                          onClick={() => void handleDownloadBackup(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>JSON</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => requestRestoreBackup(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{locale === 'km' ? 'ស្ដារឡើងវិញ' : 'Restore'}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!loading && backups.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        {locale === 'km' ? 'មិនទាន់មានកំណត់ត្រាបម្រុងទុកទេ។' : 'No backups recorded yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Restore History */}
          {restores.length > 0 && (
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
                {locale === 'km' ? 'ប្រវត្តិស្ដារទិន្នន័យ' : 'Restore History'}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 font-semibold">
                    <tr>
                      <th className="px-4 py-3">{locale === 'km' ? 'កាលបរិច្ឆេទ' : 'Timestamp'}</th>
                      <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                      <th className="px-4 py-3">{locale === 'km' ? 'សេចក្ដីសង្ខេប' : 'Summary'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {restores.map((rh) => (
                      <tr key={rh.id}>
                        <td className="px-4 py-2.5 tabular-nums text-slate-500">
                          {new Date(rh.createdAt).toLocaleString()}
                        </td>
                        <td className="px-4 py-2.5 font-mono font-semibold">{rh.status}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px]">
                          {JSON.stringify(rh.summary)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 5. Phase 8 Data Reconciliation & Production Readiness */}
      {subTab === 'reconciliation' && (
        <div className="space-y-4">
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">
                {locale === 'km'
                  ? 'ការផ្ទៀងផ្ទាត់គណនេយ្យ ស្តុក និងភាពរួចរាល់ប្រព័ន្ធ'
                  : 'Financial Ledger, Inventory & Deployment Reconciliation'}
              </h3>
              <p className="text-xs text-slate-500">
                {reconciliation
                  ? locale === 'km'
                    ? `ពិនិត្យចុងក្រោយ៖ ${new Date(reconciliation.checkedAt).toLocaleString()}`
                    : `Last checked: ${new Date(reconciliation.checkedAt).toLocaleString()}`
                  : locale === 'km'
                    ? 'កំពុងផ្ទុកការត្រួតពិនិត្យប្រព័ន្ធ...'
                    : 'Loading system diagnostics...'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {reconciliation && (
                <span
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold ${
                    reconciliation.overallHealthy
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  }`}
                >
                  {reconciliation.overallHealthy
                    ? locale === 'km'
                      ? 'ត្រឹមត្រូវ និងមានតុល្យភាព'
                      : 'HEALTHY & BALANCED'
                    : locale === 'km'
                      ? 'ត្រូវការត្រួតពិនិត្យ'
                      : 'REVIEW NEEDED'}
                </span>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadData()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>{locale === 'km' ? 'ពិនិត្យឡើងវិញ' : 'Re-Run Check'}</span>
              </button>
            </div>
          </div>

          {reconciliation && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">
                      {locale === 'km' ? 'សៀវភៅធំគណនេយ្យទ្វេភាគី' : 'Double-Entry Ledger'}
                    </span>
                    <span
                      className={`font-semibold ${
                        reconciliation.journal.balanced ? 'text-emerald-600' : 'text-red-600'
                      }`}
                    >
                      {reconciliation.journal.balanced
                        ? locale === 'km'
                          ? 'មានតុល្យភាព'
                          : 'BALANCED'
                        : locale === 'km'
                          ? 'មានគម្លាត'
                          : 'VARIANCE'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-500">
                    <span>{locale === 'km' ? 'ទិនានុប្បវត្តិបានកត់ត្រា' : 'Posted Entries'}</span>
                    <span>{reconciliation.journal.postedEntries}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>{locale === 'km' ? 'ឥណពន្ធសរុប' : 'Total Debit'}</span>
                    <span>{formatMoney(reconciliation.journal.totalDebitUsd, 'USD')}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>{locale === 'km' ? 'ឥណទានសរុប' : 'Total Credit'}</span>
                    <span>{formatMoney(reconciliation.journal.totalCreditUsd, 'USD')}</span>
                  </div>
                  <div className="flex justify-between font-semibold border-t border-slate-100 dark:border-slate-800 pt-2">
                    <span>{locale === 'km' ? 'គម្លាត' : 'Variance'}</span>
                    <span>{formatMoney(reconciliation.journal.varianceUsd, 'USD')}</span>
                  </div>
                </div>

                <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">
                      {locale === 'km' ? 'ភាពត្រឹមត្រូវនៃស្តុកទំនិញ' : 'Inventory Integrity'}
                    </span>
                    <span
                      className={`font-semibold ${
                        reconciliation.inventory.healthy ? 'text-emerald-600' : 'text-red-600'
                      }`}
                    >
                      {reconciliation.inventory.healthy
                        ? locale === 'km'
                          ? 'ស៊ីគ្នាត្រឹមត្រូវ'
                          : 'SYNCED'
                        : locale === 'km'
                          ? 'មិនស៊ីគ្នា'
                          : 'MISMATCH'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-500">
                    <span>
                      {locale === 'km' ? 'ជួរសមតុល្យ / ចលនាស្តុក' : 'Balance / Movement Rows'}
                    </span>
                    <span>
                      {reconciliation.inventory.balanceRows} / {reconciliation.inventory.movementRows}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>{locale === 'km' ? 'ចំនួនទំនិញមាន' : 'Available PCS'}</span>
                    <span>{reconciliation.inventory.totalAvailablePcs}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>{locale === 'km' ? 'ចំនួនទំនិញខូច' : 'Damaged PCS'}</span>
                    <span>{reconciliation.inventory.totalDamagedPcs}</span>
                  </div>
                  <div className="flex justify-between font-semibold border-t border-slate-100 dark:border-slate-800 pt-2">
                    <span>
                      {locale === 'km' ? 'តម្លៃអវិជ្ជមាន / មិនស៊ីគ្នា' : 'Negatives / Mismatches'}
                    </span>
                    <span>
                      {reconciliation.inventory.negativeBalanceCount} /{' '}
                      {reconciliation.inventory.movementMismatchCount}
                    </span>
                  </div>
                </div>

                <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">
                      {locale === 'km'
                        ? 'ការលក់ បំណុលត្រូវទទួល និងត្រូវសង'
                        : 'Sales, AR & AP'}
                    </span>
                    <span
                      className={`font-semibold ${
                        reconciliation.salesArAp.healthy ? 'text-emerald-600' : 'text-red-600'
                      }`}
                    >
                      {reconciliation.salesArAp.healthy
                        ? locale === 'km'
                          ? 'ត្រឹមត្រូវ'
                          : 'VALID'
                        : locale === 'km'
                          ? 'ត្រូវពិនិត្យ'
                          : 'CHECK'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-500">
                    <span>{locale === 'km' ? 'វិក្កយបត្របានពិនិត្យ' : 'Checked Invoices'}</span>
                    <span>{reconciliation.salesArAp.checkedSales}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>
                      {locale === 'km' ? 'បំណុលអតិថិជនត្រូវទទួល' : 'Customer Receivables (AR)'}
                    </span>
                    <span>{formatMoney(reconciliation.salesArAp.totalCustomerReceivableUsd, 'USD')}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>
                      {locale === 'km' ? 'បំណុលអ្នកផ្គត់ផ្គង់ត្រូវសង' : 'Supplier Payables (AP)'}
                    </span>
                    <span>{formatMoney(reconciliation.salesArAp.totalSupplierPayableUsd, 'USD')}</span>
                  </div>
                  <div className="flex justify-between font-semibold border-t border-slate-100 dark:border-slate-800 pt-2">
                    <span>{locale === 'km' ? 'វិក្កយបត្រមិនត្រឹមត្រូវ' : 'Invalid Invoices'}</span>
                    <span>{reconciliation.salesArAp.invalidSaleInvoices.length}</span>
                  </div>
                </div>
              </div>

              {reconciliation.booksIntegrity && (
                <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 font-semibold">
                      <ShieldCheck className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                      <span>
                        {messages.booksIntegrity.title} ({reconciliation.booksIntegrity.passCount} /{' '}
                        {reconciliation.booksIntegrity.checks.length})
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {reconciliation.booksIntegrity.pendingSync.totalPendingCount > 0 && (
                        <span className="px-2.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 font-medium tabular-nums">
                          {messages.booksIntegrity.pendingSyncBanner}:{' '}
                          {reconciliation.booksIntegrity.pendingSync.totalPendingCount}
                        </span>
                      )}
                      <span
                        className={`font-semibold ${
                          reconciliation.booksIntegrity.healthy
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {reconciliation.booksIntegrity.healthy
                          ? messages.booksIntegrity.healthyBadge
                          : messages.booksIntegrity.reviewBadge}
                      </span>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800">
                        <tr>
                          <th className="px-5 py-2.5">{messages.booksIntegrity.colCheck}</th>
                          <th className="px-4 py-2.5 text-right">{messages.booksIntegrity.colExpected}</th>
                          <th className="px-4 py-2.5 text-right">{messages.booksIntegrity.colActual}</th>
                          <th className="px-4 py-2.5 text-right">{messages.booksIntegrity.colVariance}</th>
                          <th className="px-5 py-2.5 text-right">{messages.booksIntegrity.colStatus}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {reconciliation.booksIntegrity.checks.map((chk) => (
                          <tr key={chk.key}>
                            <td className="px-5 py-3">
                              <p className="font-medium">
                                {locale === 'km' ? chk.titleKm : chk.titleEn}
                              </p>
                              {(locale === 'km' ? chk.noteKm : chk.noteEn) && (
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  {locale === 'km' ? chk.noteKm : chk.noteEn}
                                </p>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">
                              {formatMoney(chk.expectedUsd, 'USD')}
                            </td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">
                              {formatMoney(chk.actualUsd, 'USD')}
                            </td>
                            <td
                              className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                                chk.status === 'FAIL'
                                  ? 'text-red-600 dark:text-red-400'
                                  : chk.status === 'WARN'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {formatMoney(chk.varianceUsd, 'USD')}
                            </td>
                            <td className="px-5 py-3 text-right">
                              <span
                                className={`font-semibold ${
                                  chk.status === 'PASS'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : chk.status === 'WARN'
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-red-600 dark:text-red-400'
                                }`}
                              >
                                {chk.status === 'PASS'
                                  ? messages.booksIntegrity.statusPass
                                  : chk.status === 'WARN'
                                    ? messages.booksIntegrity.statusWarn
                                    : messages.booksIntegrity.statusFail}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-semibold">
                  <span>
                    {locale === 'km'
                      ? `បញ្ជីត្រួតពិនិត្យភាពរួចរាល់ដំណើរការ (${reconciliation.readiness.passedCount} / ${reconciliation.readiness.totalCount})`
                      : `Production Readiness Checklist (${reconciliation.readiness.passedCount} / ${reconciliation.readiness.totalCount})`}
                  </span>
                </div>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {reconciliation.readiness.checks.map((chk) => (
                    <div key={chk.key} className="px-5 py-3 flex items-center justify-between gap-4">
                      <div>
                        <p className="font-medium">{locale === 'km' ? chk.labelKm : chk.labelEn}</p>
                        <p className="text-[11px] text-slate-500">{chk.detail}</p>
                      </div>
                      <span
                        className={`font-semibold shrink-0 ${
                          chk.passed
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {chk.passed
                          ? locale === 'km'
                            ? 'ឆ្លងកាត់'
                            : 'PASS'
                          : locale === 'km'
                            ? 'រង់ចាំ'
                            : 'PENDING'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {canLegacyCourierDiag && (courierAnomalies ?? reconciliation.courierSettlementAnomalies) && (() => {
                const diag = courierAnomalies ?? reconciliation.courierSettlementAnomalies!;
                const maxPages = Math.max(
                  diag.pagination?.orphanedSettled.totalPages ?? 1,
                  diag.pagination?.staleVariance.totalPages ?? 1,
                  diag.pagination?.batchPaymentMismatch.totalPages ?? 1,
                  diag.pagination?.settledCodOpenAr.totalPages ?? 1,
                );
                return (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      {locale === 'km'
                        ? 'ការត្រួតពិនិត្យទិន្នន័យចាស់ការដឹកជញ្ជូន និងទូទាត់ពេលដឹក (សម្រាប់អានប៉ុណ្ណោះ)'
                        : 'Legacy COD & Courier Integrity Diagnostics (Read-Only)'}
                    </span>
                    <div className="flex items-center gap-2 tabular-nums">
                      <span className="text-slate-500">
                        {locale === 'km'
                          ? `ទំព័រ ${diag.pagination?.page ?? anomalyPage} / ${maxPages}`
                          : `Page ${diag.pagination?.page ?? anomalyPage} / ${maxPages}`}
                      </span>
                      <button
                        type="button"
                        disabled={loading || anomalyPage <= 1}
                        onClick={() => setAnomalyPage((p) => Math.max(1, p - 1))}
                        className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                      >
                        {locale === 'km' ? 'មុន' : 'Prev'}
                      </button>
                      <button
                        type="button"
                        disabled={loading || anomalyPage >= maxPages}
                        onClick={() => setAnomalyPage((p) => Math.min(maxPages, p + 1))}
                        className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                      >
                        {locale === 'km' ? 'បន្ទាប់' : 'Next'}
                      </button>
                    </div>
                  </div>

                  {/* 1. SETTLED shipments with payout_batch_id IS NULL */}
                  <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                    <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-semibold">
                      <span>
                        {locale === 'km'
                          ? '១. ប័ណ្ណដឹកជញ្ជូនបានទូទាត់រួចដែលគ្មានលេខបញ្ជីទូទាត់ (សម្រាប់អានប៉ុណ្ណោះ)'
                          : '1. Courier Shipments Marked SETTLED Without Payout Batch (Read-Only)'}
                      </span>
                      <span
                        className={
                          diag.count === 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }
                      >
                        {diag.count}
                      </span>
                    </div>
                    {diag.count === 0 ? (
                      <div className="px-5 py-3 text-xs text-slate-500">
                        {locale === 'km'
                          ? 'មិនមានប័ណ្ណបានទូទាត់រួចដែលគ្មានលេខបញ្ជីទូទាត់ទេ។'
                          : 'No orphaned SETTLED courier shipments found (all SETTLED rows have a payout batch).'}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs tabular-nums">
                        {diag.rows.map((row) => (
                          <div
                            key={row.id}
                            className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div>
                              <span className="font-mono font-semibold">{row.awbNumber}</span>
                              {row.invoiceNumber && (
                                <span className="ml-2 text-slate-500 font-mono">
                                  ({row.invoiceNumber} · {row.saleStatus ?? 'UNKNOWN'})
                                </span>
                              )}
                            </div>
                            <div className="text-slate-600 dark:text-slate-300">
                              {locale === 'km' ? 'ទូទាត់ពេលដឹក៖' : 'COD:'}{' '}
                              {Math.round(row.codAmountKhr).toLocaleString()}{' '}
                              {locale === 'km' ? 'រៀល' : 'KHR'}
                              {row.saleOutstandingUsd !== null &&
                                ` · ${locale === 'km' ? 'នៅសល់៖' : 'Open:'} $${row.saleOutstandingUsd.toFixed(2)}`}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 2. Stale VARIANCE_FLAGGED / DISPUTED older than N days */}
                  <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                    <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
                      <span>
                        {locale === 'km'
                          ? `២. ប័ណ្ណមានគម្លាត ឬជម្លោះលើសពី ${diag.staleVarianceDays ?? staleVarianceDays} ថ្ងៃ (សម្រាប់អានប៉ុណ្ណោះ)`
                          : `2. Stale VARIANCE_FLAGGED / DISPUTED Shipments Older Than ${diag.staleVarianceDays ?? staleVarianceDays} Days (Read-Only)`}
                      </span>
                      <div className="flex items-center gap-2 font-normal">
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
                          <span>{locale === 'km' ? 'ថ្ងៃ៖' : 'Days:'}</span>
                          <input
                            type="number"
                            min={1}
                            max={365}
                            value={staleVarianceDays}
                            onChange={(e) => {
                              setStaleVarianceDays(
                                Math.min(365, Math.max(1, Number(e.target.value) || 14)),
                              );
                              setAnomalyPage(1);
                            }}
                            className="w-16 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-xs tabular-nums"
                          />
                        </label>
                        <span
                          className={`font-semibold ${
                            (diag.staleVarianceCount ?? 0) === 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {diag.staleVarianceCount ?? 0}
                        </span>
                      </div>
                    </div>
                    {(diag.staleVarianceCount ?? 0) === 0 ? (
                      <div className="px-5 py-3 text-xs text-slate-500">
                        {locale === 'km'
                          ? 'មិនមានប័ណ្ណមានគម្លាត ឬជម្លោះដែលហួសកាលកំណត់ទេ។'
                          : 'No stale VARIANCE_FLAGGED or DISPUTED shipments older than the selected threshold.'}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs tabular-nums">
                        {(diag.staleVarianceRows ?? []).map((row) => (
                          <div
                            key={row.id}
                            className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div>
                              <span className="font-mono font-semibold">{row.awbNumber}</span>
                              <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 text-[10px] font-semibold">
                                {row.reconciliationStatus}
                              </span>
                              {row.invoiceNumber && (
                                <span className="ml-2 text-slate-500 font-mono">
                                  ({row.invoiceNumber} · {row.saleStatus ?? 'UNKNOWN'})
                                </span>
                              )}
                              {row.varianceReason && (
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  {row.varianceReason}
                                </p>
                              )}
                            </div>
                            <div className="text-right text-slate-600 dark:text-slate-300">
                              <div>
                                {row.ageDays}{locale === 'km' ? ' ថ្ងៃ' : 'd'}{' '}
                                {row.shortageAmountKhr !== null
                                  ? `· ${locale === 'km' ? 'ខ្វះ៖' : 'Shortage:'} ${Math.round(row.shortageAmountKhr).toLocaleString()} ${locale === 'km' ? 'រៀល' : 'KHR'}`
                                  : `· ${locale === 'km' ? 'ទូទាត់ពេលដឹក៖' : 'COD:'} ${Math.round(row.codAmountKhr).toLocaleString()} ${locale === 'km' ? 'រៀល' : 'KHR'}`}
                              </div>
                              {row.saleOutstandingUsd !== null && (
                                <div className="text-[11px] text-slate-500">
                                  {locale === 'km' ? 'បំណុលនៅសល់៖' : 'Open AR:'} ${row.saleOutstandingUsd.toFixed(2)}
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 3. Payout batches where total_settled_usd != sum of payments */}
                  <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                    <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-semibold">
                      <span>
                        {locale === 'km'
                          ? '៣. បញ្ជីទូទាត់ដែលទឹកប្រាក់ទូទាត់សរុបមិនស្មើនឹងផលបូកការបង់ប្រាក់ (សម្រាប់អានប៉ុណ្ណោះ)'
                          : '3. Payout Batches With total_settled_usd != Payments Sum (Read-Only)'}
                      </span>
                      <span
                        className={
                          (diag.batchPaymentMismatchCount ?? 0) === 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }
                      >
                        {diag.batchPaymentMismatchCount ?? 0}
                      </span>
                    </div>
                    {(diag.batchPaymentMismatchCount ?? 0) === 0 ? (
                      <div className="px-5 py-3 text-xs text-slate-500">
                        {locale === 'km'
                          ? 'រាល់បញ្ជីទូទាត់ទាំងអស់មានទឹកប្រាក់សរុបត្រូវគ្នានឹងផលបូកការទូទាត់ដែលបានកត់ត្រា។'
                          : 'All payout batches match the exact sum of their posted payments.'}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs tabular-nums">
                        {(diag.batchPaymentMismatchRows ?? []).map((row) => (
                          <div
                            key={row.batchId}
                            className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div>
                              <span className="font-mono font-semibold">{row.batchNumber}</span>
                              {row.providerName && (
                                <span className="ml-2 text-slate-500">
                                  ({row.providerName} · {row.payoutDate ?? '—'})
                                </span>
                              )}
                            </div>
                            <div className="text-right text-slate-600 dark:text-slate-300">
                              <div>
                                {locale === 'km' ? 'បញ្ជី៖' : 'Batch:'} ${row.totalSettledUsd.toFixed(2)} ·{' '}
                                {locale === 'km'
                                  ? `ការទូទាត់ (${row.postedPaymentCount})៖`
                                  : `Payments (${row.postedPaymentCount}):`}{' '}
                                ${row.paymentsSumUsd.toFixed(2)}
                              </div>
                              <div className="text-[11px] font-semibold text-red-600 dark:text-red-400">
                                {locale === 'km' ? 'គម្លាត៖' : 'Diff:'} {row.varianceUsd >= 0 ? '+' : ''}
                                ${row.varianceUsd.toFixed(4)}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 4. COD sales with outstanding_usd > 0 whose linked shipment is SETTLED */}
                  <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                    <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-semibold">
                      <span>
                        {locale === 'km'
                          ? '៤. វិក្កយបត្រទូទាត់ពេលដឹកនៅមានបំណុល ប៉ុន្តែប័ណ្ណដឹកជញ្ជូនបានទូទាត់រួច (សម្រាប់អានប៉ុណ្ណោះ)'
                          : '4. COD Sales With Open Balance (outstanding_usd > 0) Linked to SETTLED Shipment (Read-Only)'}
                      </span>
                      <span
                        className={
                          (diag.settledCodOpenArCount ?? 0) === 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }
                      >
                        {diag.settledCodOpenArCount ?? 0}
                      </span>
                    </div>
                    {(diag.settledCodOpenArCount ?? 0) === 0 ? (
                      <div className="px-5 py-3 text-xs text-slate-500">
                        {locale === 'km'
                          ? 'មិនមានវិក្កយបត្រទូទាត់ពេលដឹកដែលនៅជំពាក់ប្រាក់ជាមួយប័ណ្ណទូទាត់រួចទេ។'
                          : 'No COD sales with open outstanding balances linked to SETTLED shipments.'}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs tabular-nums">
                        {(diag.settledCodOpenArRows ?? []).map((row) => (
                          <div
                            key={row.shipmentId}
                            className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div>
                              <span className="font-mono font-semibold">
                                {row.invoiceNumber ?? row.saleId}
                              </span>
                              <span className="ml-2 text-slate-500 font-mono">
                                ({row.awbNumber} · {row.deliveryStatus ?? 'COD'})
                              </span>
                            </div>
                            <div className="text-right text-red-600 dark:text-red-400 font-semibold">
                              {locale === 'km' ? 'បំណុលនៅសល់៖' : 'Open AR:'} ${row.outstandingUsd.toFixed(2)}
                              {row.payoutDate && (
                                <span className="ml-2 text-slate-500 font-normal">
                                  ({row.payoutDate})
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                );
              })()}
            </>
          )}
        </div>
      )}

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
