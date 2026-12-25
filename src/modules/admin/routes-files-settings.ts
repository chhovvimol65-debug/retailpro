import crypto from 'node:crypto';
import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import {
  formatDocumentSequencePreview,
  sanitizeStorageFilename,
  validateFileUploadPolicy,
  validateUploadedFileContent,
} from '@/src/lib/utils/reports';
import {
  documentSequenceUpdateSchema,
  fileConfirmUploadSchema,
  fileSignedUploadUrlSchema,
  fileUploadPayloadSchema,
  parseWithAppError,
  storageSettingsUpdateSchema,
  systemSettingsUpdateSchema,
} from '@/src/lib/validation/schemas';
import { type AuthenticatedRequest, requireAuthAndPermission } from '@/src/modules/auth/server-guard';
import {
  invalidateStoreSettingsCache,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';
import { readWaybillAiDailyUsageSnapshot } from '@/src/modules/sales/waybill-ai-quota';

export function registerAdminFilesAndSettingsRoutes(router: Router): void {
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

  async function loadUploadPolicyAndAuthorize(req: AuthenticatedRequest, entityType?: string) {
    const auth = req.auth!;
    const adminClient = createServerAdminSupabaseClient();
    const { data: policy } = await adminClient
      .from('file_storage_settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle();

    const uploadPerm = policy?.upload_permission ?? 'products.edit';
    const allowWaybillUpload =
      entityType === 'COURIER_WAYBILL' &&
      (auth.effectivePermissions.includes('cod.waybill.manage') ||
        auth.effectivePermissions.includes('pos.access'));
    const allowProductMediaUpload =
      (entityType === 'PRODUCT' || entityType === 'VARIANT') &&
      (auth.effectivePermissions.includes('products.create') ||
        auth.effectivePermissions.includes('products.edit'));
    if (
      !allowWaybillUpload &&
      !allowProductMediaUpload &&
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
          await loadUploadPolicyAndAuthorize(req, body.entityType);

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
          await loadUploadPolicyAndAuthorize(req, body.entityType);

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
          await loadUploadPolicyAndAuthorize(req, body.entityType);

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
        const allowWaybillRead =
          file.entity_type === 'COURIER_WAYBILL' &&
          (auth.effectivePermissions.includes('cod.waybill.manage') ||
            auth.effectivePermissions.includes('cod.received.confirm') ||
            auth.effectivePermissions.includes('pos.access') ||
            auth.effectivePermissions.includes('reports.view'));
        const allowProductMediaRead =
          (file.entity_type === 'PRODUCT' || file.entity_type === 'VARIANT') &&
          (auth.effectivePermissions.includes('products.view') ||
            auth.effectivePermissions.includes('pos.access'));
        if (
          !allowWaybillRead &&
          !allowProductMediaRead &&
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
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data, error }, waybillAiUsage] = await Promise.all([
          adminClient.from('system_settings').select('*').eq('id', 1).single(),
          readWaybillAiDailyUsageSnapshot({ actorUserId: req.auth?.profile.id }),
        ]);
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
            waybillAiDailyUserLimit:
              data.waybill_ai_daily_user_limit !== undefined &&
              data.waybill_ai_daily_user_limit !== null
                ? Number(data.waybill_ai_daily_user_limit)
                : 200,
            waybillAiDailyGlobalLimit:
              data.waybill_ai_daily_global_limit !== undefined &&
              data.waybill_ai_daily_global_limit !== null
                ? Number(data.waybill_ai_daily_global_limit)
                : 1000,
            courierVarianceWriteoffAccountCode:
              data.courier_variance_writeoff_account_code === undefined
                ? '6030'
                : data.courier_variance_writeoff_account_code &&
                    String(data.courier_variance_writeoff_account_code).trim().length > 0
                  ? String(data.courier_variance_writeoff_account_code).trim()
                  : null,
            courierStaleVarianceDays:
              data.courier_stale_variance_days !== undefined &&
              data.courier_stale_variance_days !== null
                ? Number(data.courier_stale_variance_days)
                : 14,
            payoutBatchMaxRows:
              data.payout_batch_max_rows !== undefined &&
              data.payout_batch_max_rows !== null
                ? Number(data.payout_batch_max_rows)
                : 500,
            payoutAutoSettleWithinTolerance:
              typeof data.payout_auto_settle_within_tolerance === 'boolean'
                ? data.payout_auto_settle_within_tolerance
                : false,
            codDeliveredUnpaidOverdueDays:
              data.cod_delivered_unpaid_overdue_days !== undefined &&
              data.cod_delivered_unpaid_overdue_days !== null
                ? Number(data.cod_delivered_unpaid_overdue_days)
                : 7,
            codInTransitOverdueDays:
              data.cod_in_transit_overdue_days !== undefined &&
              data.cod_in_transit_overdue_days !== null
                ? Number(data.cod_in_transit_overdue_days)
                : 7,
            codRequireWaybillBeforeDispatch:
              typeof data.cod_require_waybill_before_dispatch === 'boolean'
                ? data.cod_require_waybill_before_dispatch
                : true,
            codNoWaybillOverdueHours:
              data.cod_no_waybill_overdue_hours !== undefined &&
              data.cod_no_waybill_overdue_hours !== null
                ? Number(data.cod_no_waybill_overdue_hours)
                : 24,
            courierPayoutReconciliationEnabled:
              typeof data.courier_payout_reconciliation_enabled === 'boolean'
                ? data.courier_payout_reconciliation_enabled
                : false,
            waybillAutoLinkProviderCodes: Array.isArray(data.waybill_auto_link_provider_codes)
              ? Array.from(
                  new Set(
                    data.waybill_auto_link_provider_codes
                      .map((c: unknown) => String(c ?? '').trim().toUpperCase())
                      .filter((c: string) => c.length > 0),
                  ),
                )
              : ['JTE'],
          },
          ...(waybillAiUsage ? { waybillAiUsage } : {}),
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

        let validatedWriteoffAccountCode: string | undefined;
        if (body.courierVarianceWriteoffAccountCode !== undefined) {
          const candidateCode = body.courierVarianceWriteoffAccountCode.trim();
          const { data: accRow, error: accErr } = await adminClient
            .from('ledger_accounts')
            .select('code, is_active')
            .eq('code', candidateCode)
            .maybeSingle();
          if (accErr) throw mapPostgresError(accErr);
          if (!accRow || !accRow.is_active) {
            throw new AppError('VALIDATION_FAILED', {
              details: {
                courierVarianceWriteoffAccountCode: [
                  `Ledger account ${candidateCode} does not exist or is inactive.`,
                ],
              },
              messages: {
                en: `Write-off ledger account (${candidateCode}) does not exist or is inactive.`,
                km: `គណនីគណនេយ្យសម្រាប់ Write-Off (${candidateCode}) មិនមាន ឬមិនសកម្មទេ។`,
              },
            });
          }
          validatedWriteoffAccountCode = String(accRow.code);
        }

        const baseUpdatePayload: Record<string, unknown> = {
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
          ...(body.waybillAiDailyUserLimit !== undefined
            ? { waybill_ai_daily_user_limit: body.waybillAiDailyUserLimit }
            : {}),
          ...(body.waybillAiDailyGlobalLimit !== undefined
            ? { waybill_ai_daily_global_limit: body.waybillAiDailyGlobalLimit }
            : {}),
          ...(validatedWriteoffAccountCode !== undefined
            ? { courier_variance_writeoff_account_code: validatedWriteoffAccountCode }
            : {}),
          ...(body.courierStaleVarianceDays !== undefined
            ? { courier_stale_variance_days: body.courierStaleVarianceDays }
            : {}),
          ...(body.payoutBatchMaxRows !== undefined
            ? { payout_batch_max_rows: body.payoutBatchMaxRows }
            : {}),
          ...(body.payoutAutoSettleWithinTolerance !== undefined
            ? { payout_auto_settle_within_tolerance: body.payoutAutoSettleWithinTolerance }
            : {}),
          ...(body.codDeliveredUnpaidOverdueDays !== undefined
            ? { cod_delivered_unpaid_overdue_days: body.codDeliveredUnpaidOverdueDays }
            : {}),
          ...(body.codInTransitOverdueDays !== undefined
            ? { cod_in_transit_overdue_days: body.codInTransitOverdueDays }
            : {}),
          updated_by: req.auth!.userId,
        };

        const migration0037UpdateFields: Record<string, unknown> = {
          ...(body.codRequireWaybillBeforeDispatch !== undefined
            ? { cod_require_waybill_before_dispatch: body.codRequireWaybillBeforeDispatch }
            : {}),
          ...(body.codNoWaybillOverdueHours !== undefined
            ? { cod_no_waybill_overdue_hours: body.codNoWaybillOverdueHours }
            : {}),
          ...(body.courierPayoutReconciliationEnabled !== undefined
            ? {
                courier_payout_reconciliation_enabled:
                  body.courierPayoutReconciliationEnabled,
              }
            : {}),
        };

        const migration0045UpdateFields: Record<string, unknown> = {
          ...(body.waybillAutoLinkProviderCodes !== undefined
            ? {
                waybill_auto_link_provider_codes: Array.from(
                  new Set(
                    body.waybillAutoLinkProviderCodes
                      .map((c) => c.trim().toUpperCase())
                      .filter((c) => c.length > 0),
                  ),
                ),
              }
            : {}),
        };

        let { data, error } = await adminClient
          .from('system_settings')
          .update({
            ...baseUpdatePayload,
            ...migration0037UpdateFields,
            ...migration0045UpdateFields,
          })
          .eq('id', 1)
          .select('*')
          .single();

        if (
          error &&
          Object.keys(migration0045UpdateFields).length > 0 &&
          (error.code === '42703' ||
            error.code === 'PGRST204' ||
            error.message?.includes('waybill_auto_link_provider_codes'))
        ) {
          const retryWithout0045 = await adminClient
            .from('system_settings')
            .update({
              ...baseUpdatePayload,
              ...migration0037UpdateFields,
            })
            .eq('id', 1)
            .select('*')
            .single();
          data = retryWithout0045.data;
          error = retryWithout0045.error;
        }

        if (
          error &&
          Object.keys(migration0037UpdateFields).length > 0 &&
          (error.code === '42703' ||
            error.code === 'PGRST204' ||
            error.message?.includes('cod_require_waybill_before_dispatch') ||
            error.message?.includes('cod_no_waybill_overdue_hours') ||
            error.message?.includes('courier_payout_reconciliation_enabled'))
        ) {
          const fallbackRes = await adminClient
            .from('system_settings')
            .update(baseUpdatePayload)
            .eq('id', 1)
            .select('*')
            .single();
          data = fallbackRes.data;
          error = fallbackRes.error;
        }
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
}
