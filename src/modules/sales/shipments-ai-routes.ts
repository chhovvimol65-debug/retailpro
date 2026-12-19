import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { logger } from '@/src/lib/logging/logger';
import { createRateLimiter, extractClientIp } from '@/src/lib/http/rate-limit';
import { canManageAllCodOrders } from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import {
  computeExpectedCourierFeeKhr,
  computeNetPayoutKhr,
  DEFAULT_JT_FEE_RULE,
  validateWaybillScanImagePayload,
  validateWaybillTripleCheck,
} from '@/src/lib/utils/courierShipments';
import {
  parseWithAppError,
  waybillExtractRequestSchema,
  waybillMatchCandidatesQuerySchema,
} from '@/src/lib/validation/schemas';
import {
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  getActiveStoreSettings,
  mapPostgresError,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';
import {
  extractWaybillFromPhoto,
  sanitizeJsonRecordForPostgres,
} from '@/src/modules/sales/waybill-ai';
import {
  buildDailyQuotaExceededError,
  getSecondsUntilNextPhnomPenhMidnight,
  readWaybillAiDailyUsageSnapshot,
  releaseWaybillAiDailyQuota,
  reserveWaybillAiDailyQuota,
} from '@/src/modules/sales/waybill-ai-quota';
import {
  findCandidateSalesForWaybill,
  isMissingCourierSchemaError,
  mapFeeRuleRow,
  resolveActiveFeeRuleForProvider,
  resolveProviderForExtract,
} from './shipments-shared';

export function registerShipmentsAiRoutes(router: Router): void {
  const extractWaybillRateLimiter = createRateLimiter({
    keyPrefix: 'shipments:extract-waybill:user',
    windowMs: 60_000,
    maxRequests: 10,
    keyGenerator: (req) =>
      (req as AuthenticatedRequest).auth?.userId ?? extractClientIp(req),
  });

  // --------------------------------------------------------------------------
  // 1. Active Courier Fee Rules
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/fee-rules',
    requireAuthAndPermission(['pos.access', 'cod.waybill.manage', 'reports.view']),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('courier_fee_rules')
          .select('*, shipping_providers(id, code, name_en, name_km)')
          .eq('is_active', true)
          .order('effective_from', { ascending: false });

        if (error) {
          if (isMissingCourierSchemaError(error)) {
            res.json({ ok: true, feeRules: [], schemaPending: true });
            return;
          }
          throw mapPostgresError(error);
        }

        const feeRules = (data ?? []).map((row) => mapFeeRuleRow(row as Record<string, unknown>));
        res.json({ ok: true, feeRules });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 1a. Today's Gemini Waybill AI Daily Usage (Admin / Finance)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/ai-usage',
    requireAuthAndPermission(['settings.manage', 'cod.variance.approve', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const snapshot = await readWaybillAiDailyUsageSnapshot({
          actorUserId: req.auth!.profile.id,
        });
        res.json({
          ok: true,
          usage: snapshot,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 1b. Candidate Sales Matching (Phase 2)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/match-candidates',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const query = parseWithAppError(waybillMatchCandidatesQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();
        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);

        const candidates = await findCandidateSalesForWaybill(adminClient, actorId, canManageAll, {
          search: query.search || null,
          phone: query.phone || null,
          recipientName: query.name || null,
          codAmountKhr: query.codAmountKhr ?? null,
          shipDate: query.shipDate || null,
        });

        res.json({ ok: true, candidates });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 1c. AI Photo Extraction & Auto-Match (Phase 2 — Server-Side Gemini Vision)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments/extract-waybill',
    requireAuthAndPermission('cod.waybill.manage'),
    extractWaybillRateLimiter,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(waybillExtractRequestSchema, req.body);
        const validatedImage = validateWaybillScanImagePayload(
          body.imageBase64,
          body.mimeType,
        );
        const actorId = req.auth!.profile.id;

        // Enforce DB-backed per-user and global daily quota atomically BEFORE invoking Gemini.
        // Failed Gemini calls immediately release the reserved slot so only successful Gemini
        // calls remain counted toward daily spend.
        const dailyQuota = await reserveWaybillAiDailyQuota({ actorUserId: actorId });
        res.setHeader(
          'X-Waybill-AI-User-Remaining',
          String(Math.max(0, dailyQuota.userLimit - dailyQuota.userUsed)),
        );
        res.setHeader(
          'X-Waybill-AI-Global-Remaining',
          String(Math.max(0, dailyQuota.globalLimit - dailyQuota.globalUsed)),
        );

        if (!dailyQuota.allowed) {
          res.setHeader('Retry-After', String(getSecondsUntilNextPhnomPenhMidnight()));
          throw buildDailyQuotaExceededError(dailyQuota);
        }

        const adminClient = createServerAdminSupabaseClient();
        const [provider, storeSettings] = await Promise.all([
          resolveProviderForExtract(
            adminClient,
            body.shippingProviderId?.trim() || undefined,
            body.providerCode?.trim() || undefined,
          ),
          getActiveStoreSettings(),
        ]);
        const providerId = provider?.id ?? null;
        const resolvedProviderCode = (
          provider?.code ||
          body.providerCode?.trim() ||
          'JTE'
        ).toUpperCase();
        const autoLinkEnabled = (storeSettings.waybillAutoLinkProviderCodes ?? ['JTE'])
          .map((c) => c.toUpperCase())
          .includes(resolvedProviderCode);

        let draft: Awaited<ReturnType<typeof extractWaybillFromPhoto>>['draft'];
        let rawJson: Awaited<ReturnType<typeof extractWaybillFromPhoto>>['rawJson'];
        let geminiSucceeded = false;
        try {
          const extraction = await extractWaybillFromPhoto({
            imageBase64: validatedImage.cleanBase64,
            mimeType: validatedImage.mimeType,
            providerCode: resolvedProviderCode,
          });
          draft = extraction.draft;
          rawJson = extraction.rawJson;
          geminiSucceeded = true;
        } finally {
          if (!geminiSucceeded) {
            await releaseWaybillAiDailyQuota({
              actorUserId: actorId,
              usageDate: dailyQuota.usageDate,
            });
          }
        }

        const tripleCheck = validateWaybillTripleCheck({
          awbNumber: draft.awbNumber,
          barcodeTopAwb: draft.barcodeTopAwb,
          barcodeBottomAwb: draft.barcodeBottomAwb,
        });

        if (!autoLinkEnabled && !tripleCheck.normalizedTop && !tripleCheck.normalizedBottom) {
          draft.warnings.push(
            `No dual barcodes printed — ${resolvedProviderCode} waybills are saved as DRAFT_AI for manual verification before linking.`,
          );
        }

        const minAiConfidenceThreshold = storeSettings.waybillAiMinConfidence ?? 0.7;
        const feeRule = providerId
          ? await resolveActiveFeeRuleForProvider(providerId)
          : DEFAULT_JT_FEE_RULE;

        const expectedCourierFeeKhr = computeExpectedCourierFeeKhr(draft.codAmountKhr, feeRule);
        const netPayoutKhr = computeNetPayoutKhr(draft.codAmountKhr, expectedCourierFeeKhr);

        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);

        const safeAiConfidence = Number(
          Math.min(1, Math.max(0, Number(draft.confidence ?? 0) || 0)).toFixed(4),
        );
        const safeMinThreshold = Number(
          Math.min(1, Math.max(0, Number(minAiConfidenceThreshold ?? 0.7) || 0.7)).toFixed(3),
        );
        const safeRawJson = sanitizeJsonRecordForPostgres(rawJson);
        const safeDraftJson = sanitizeJsonRecordForPostgres(
          draft as unknown as Record<string, unknown>,
        );

        const { data: extractionRecord, error: extractionErr } = await adminClient
          .from('courier_waybill_extractions')
          .insert({
            shipping_provider_id: providerId,
            awb_number: tripleCheck.normalizedAwb || draft.awbNumber || '',
            barcode_top_awb: tripleCheck.normalizedTop,
            barcode_bottom_awb: tripleCheck.normalizedBottom,
            triple_check_passed: tripleCheck.tripleCheckPassed,
            ai_confidence: safeAiConfidence,
            ai_raw_json: safeRawJson,
            extracted_draft: safeDraftJson,
            min_confidence_threshold: safeMinThreshold,
            created_by: actorId,
          })
          .select('id')
          .single();

        if (extractionErr || !extractionRecord?.id) {
          if (
            extractionErr &&
            (extractionErr.code === '42P01' ||
              extractionErr.code === 'PGRST205' ||
              extractionErr.message?.includes('courier_waybill_extractions'))
          ) {
            throw new AppError('CONFIG_MISSING', {
              cause: extractionErr,
              messages: {
                en: 'Database migration 0023_courier_waybill_hardening.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0023_courier_waybill_hardening.sql នៅឡើយទេ។',
              },
            });
          }
          logger.error('waybill_ai', 'extraction_insert_failed', {
            code: extractionErr?.code ?? null,
            message: extractionErr?.message ?? null,
            details: extractionErr?.details ?? null,
          });
          const mapped = mapPostgresError(extractionErr);
          if (mapped.code !== 'INTERNAL_ERROR') {
            throw mapped;
          }
          throw new AppError('INTERNAL_ERROR', {
            cause: extractionErr,
            messages: {
              en: `Could not save AI waybill extraction record (${extractionErr?.code ?? 'DB_ERROR'}).`,
              km: `មិនអាចរក្សាទុកលទ្ធផលស្កេន AI ចូលមូលដ្ឋានទិន្នន័យបានទេ (${extractionErr?.code ?? 'DB_ERROR'})។`,
            },
          });
        }

        let candidateSales: Awaited<ReturnType<typeof findCandidateSalesForWaybill>> = [];
        try {
          candidateSales = await findCandidateSalesForWaybill(
            adminClient,
            actorId,
            canManageAll,
            {
              phone: draft.recipientPhoneWaybill,
              recipientName: draft.recipientNameWaybill,
              codAmountKhr: draft.codAmountKhr,
              shipDate: draft.shipDate,
            },
          );
        } catch (candidateErr) {
          logger.warn('waybill_ai', 'candidate_sales_lookup_failed', {
            extractionId: String(extractionRecord.id),
            error: candidateErr instanceof Error ? candidateErr.message : String(candidateErr),
          });
          candidateSales = [];
        }

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'CREATE',
          module: 'sales',
          recordId: String(extractionRecord.id),
          afterValue: {
            extractionId: String(extractionRecord.id),
            awbNumber: draft.awbNumber,
            shippingFeePaymentType: draft.shippingFeePaymentType,
            deliveryFeeKhr: draft.deliveryFeeKhr,
            codAmountKhr: draft.codAmountKhr,
            confidence: draft.confidence,
            candidateCount: candidateSales.length,
          },
          metadata: {
            event: 'WAYBILL_AI_EXTRACTED',
            mimeType: body.mimeType,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          },
        });

        const includeRawJson =
          req.auth!.profile.roleKey === 'admin' &&
          (body.includeRawJson === true || req.query.includeRawJson === 'true');

        res.json({
          ok: true,
          extractionId: String(extractionRecord.id),
          minAiConfidenceThreshold,
          dailyUsage: {
            usageDate: dailyQuota.usageDate,
            userUsed: dailyQuota.userUsed,
            userLimit: dailyQuota.userLimit,
            globalUsed: dailyQuota.globalUsed,
            globalLimit: dailyQuota.globalLimit,
          },
          extracted: draft,
          ...(includeRawJson ? { rawJson } : {}),
          tripleCheck,
          suggestedProviderId: providerId,
          suggestedProviderCode: resolvedProviderCode,
          autoLinkEnabled,
          expectedCourierFeeKhr,
          netPayoutKhr,
          candidateSales,
        });
      } catch (err) {
        next(err);
      }
    },
  );
}
