import { createHash } from 'node:crypto';
import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { assertOwnedOpenCashSession } from '@/src/lib/permissions/cash-session-guard';
import {
  canApproveCourierVariance,
  canManageAllCodOrders,
} from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { toPhnomPenhDateStr } from '@/src/lib/utils/analytics';
import {
  buildCourierTrackingWorkbookBuffer,
  classifyPayoutImportRows,
  DEFAULT_JT_FEE_RULE,
  evaluatePayoutBatchTolerance,
  parseJtPayoutWorkbookBuffer,
  type PayoutReconcileToleranceShipment,
  type ShipmentMatchForReconciliation,
  validatePayoutImportWorkbookFile,
} from '@/src/lib/utils/courierShipments';
import {
  courierPayoutBatchesQuerySchema,
  courierReconcileBatchSchema,
  courierShipmentsQuerySchema,
  courierVarianceResolveSchema,
  parseWithAppError,
  payoutImportPreviewSchema,
} from '@/src/lib/validation/schemas';
import {
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  assertNoActiveModeALock,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';
import type {
  CourierVarianceResolutionRecord,
  CourierVarianceResolutionType,
  ShipmentReconciliationStatus,
} from '@/src/types/domain';
import {
  createFilteredShipmentsQuery,
  isMissingAutoSettleToleranceColumnError,
  isMissingCourierSchemaError,
  isMissingPayoutBatchSchemaError,
  isMissingPayoutFileHashColumnError,
  mapCourierShipmentRow,
  mapPayoutBatchRow,
  matchesDerivedDisplayStatus,
  resolveActiveFeeRuleForProvider,
  resolveProviderIdForExtract,
  SHIPMENT_SELECT_FIELDS,
} from './shipments-shared';

async function assertCourierPayoutReconciliationEnabled() {
  const storeSettings = await getActiveStoreSettings();
  if (!storeSettings.courierPayoutReconciliationEnabled) {
    throw new AppError('FEATURE_DISABLED', {
      messages: {
        en: 'Courier payout reconciliation is currently disabled in System Settings.',
        km: 'មុខងារផ្ទៀងផ្ទាត់ការទូទាត់ក្រុមហ៊ុនដឹកជញ្ជូន (Payout Reconciliation) ត្រូវបានបិទនៅក្នុងការកំណត់ប្រព័ន្ធ។',
      },
    });
  }
  return storeSettings;
}

export function registerShipmentsPayoutRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // 3. Export Bilingual 14-Column Excel (.xlsx) Report
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/export',
    requireAuthAndPermission('reports.export'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const filters = parseWithAppError(courierShipmentsQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();

        const query = createFilteredShipmentsQuery(
          adminClient,
          SHIPMENT_SELECT_FIELDS,
          filters,
        );

        const { data, error } = await query
          .order('ship_date', { ascending: true })
          .order('created_at', { ascending: true })
          .limit(5000);

        if (error) throw mapPostgresError(error);

        const filteredRaw = ((data ?? []) as unknown as Array<Record<string, unknown>>).filter(
          (row) => matchesDerivedDisplayStatus(row, filters.displayStatus),
        );
        const rows = filteredRaw.map((row) => mapCourierShipmentRow(row));

        const buffer = await buildCourierTrackingWorkbookBuffer({ rows });

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'REPORT_EXPORT',
          module: 'sales',
          recordId: 'courier-shipments',
          afterValue: {
            format: 'xlsx',
            rowCount: rows.length,
            filters,
          },
          metadata: {
            event: 'COURIER_TRACKING_EXPORTED',
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          },
        });

        const dateTag = toPhnomPenhDateStr(new Date());
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="courier-cod-report-${dateTag}.xlsx"`,
        );
        res.send(buffer);
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3b. Import J&T Excel Payout Preview (Phase 3 — Match & Variance Check)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments/import-payout/preview',
    requireAuthAndPermission(['cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const storeSettings = await assertCourierPayoutReconciliationEnabled();
        const body = parseWithAppError(payoutImportPreviewSchema, req.body);
        const strippedBase64 = body.fileBase64.replace(/^data:[^;]+;base64,/i, '').trim();
        const fileBuffer = Buffer.from(strippedBase64, 'base64');

        const fileCheck = validatePayoutImportWorkbookFile({
          filename: body.filename,
          mimeType: body.mimeType,
          bytes: fileBuffer,
        });
        if (!fileCheck.ok) {
          throw new AppError(fileCheck.errorCode, {
            messages: {
              en: fileCheck.en,
              km: fileCheck.km,
            },
          });
        }

        const fileSha256 = createHash('sha256').update(fileBuffer).digest('hex');
        const maxBatchRows = storeSettings.payoutBatchMaxRows || 500;

        let excelRows;
        try {
          excelRows = await parseJtPayoutWorkbookBuffer(fileBuffer, maxBatchRows + 1);
        } catch {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Could not read the uploaded Excel (.xlsx) workbook. Please upload a valid J&T .xlsx report.',
              km: 'មិនអាចអានឯកសារ Excel (.xlsx) នេះបានទេ។ សូមផ្ទុកឡើងឯកសារ .xlsx ត្រឹមត្រូវ។',
            },
          });
        }

        if (excelRows.length === 0) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'No valid waybill/AWB rows were detected in the uploaded Excel file.',
              km: 'រកមិនឃើញទិន្នន័យលេខបាកូដ (AWB) ត្រឹមត្រូវនៅក្នុងឯកសារ Excel នេះទេ។',
            },
          });
        }

        if (excelRows.length > maxBatchRows) {
          throw new AppError('VALIDATION_FAILED', {
            details: {
              file: [
                `Uploaded Excel file has more than the configured maximum of ${maxBatchRows} rows per payout batch.`,
              ],
            },
            messages: {
              en: `Uploaded Excel file contains more than the configured limit of ${maxBatchRows} rows per batch. Split the file or raise Payout Batch Max Rows in System Settings.`,
              km: `ឯកសារ Excel នេះមានជួរទិន្នន័យលើសពីដែនកំណត់ ${maxBatchRows} ជួរក្នុងមួយបញ្ជី។ សូមបំបែកឯកសារ ឬដំឡើងដែនកំណត់នៅក្នុងការកំណត់ប្រព័ន្ធ (System Settings)។`,
            },
          });
        }

        const adminClient = createServerAdminSupabaseClient();
        const explicitProviderId = body.shippingProviderId?.trim() || undefined;
        const providerId = await resolveProviderIdForExtract(adminClient, explicitProviderId);
        const feeRule = providerId
          ? await resolveActiveFeeRuleForProvider(providerId)
          : DEFAULT_JT_FEE_RULE;

        let duplicateFileWarning: {
          alreadyImported: true;
          fileSha256: string;
          existingBatch: ReturnType<typeof mapPayoutBatchRow>;
        } | null = null;

        if (providerId) {
          const { data: dupBatch, error: dupErr } = await adminClient
            .from('courier_payout_batches')
            .select(
              '*, shipping_providers(id, code, name_en, name_km), payment_methods(id, code, name_en, name_km)',
            )
            .eq('shipping_provider_id', providerId)
            .eq('source_file_sha256', fileSha256)
            .maybeSingle();

          if (dupErr) {
            if (!isMissingPayoutBatchSchemaError(dupErr) && !isMissingPayoutFileHashColumnError(dupErr)) {
              throw mapPostgresError(dupErr);
            }
          } else if (dupBatch) {
            duplicateFileWarning = {
              alreadyImported: true,
              fileSha256,
              existingBatch: mapPayoutBatchRow(dupBatch as unknown as Record<string, unknown>),
            };
          }
        }

        const uniqueAwbs = Array.from(new Set(excelRows.map((row) => row.awbNumber)));
        const shipmentsByAwb = new Map<string, ShipmentMatchForReconciliation>();

        for (let i = 0; i < uniqueAwbs.length; i += 200) {
          const chunk = uniqueAwbs.slice(i, i + 200);
          let query = adminClient
            .from('courier_shipments')
            .select(
              'id, shipping_provider_id, awb_number, sale_id, cod_amount_khr, expected_courier_fee_khr, review_status, reconciliation_status, payout_batch_id, sales(id, invoice_number, status, delivery_status)',
            )
            .in('awb_number', chunk)
            .neq('review_status', 'REJECTED');

          if (explicitProviderId && providerId) {
            query = query.eq('shipping_provider_id', providerId);
          }

          const { data: shipmentRows, error: shipErr } = await query;
          if (shipErr) {
            if (isMissingCourierSchemaError(shipErr)) {
              throw new AppError('CONFIG_MISSING', {
                messages: {
                  en: 'Courier shipment tables are not ready yet. Please apply migrations 0020–0022.',
                  km: 'តារាងប័ណ្ណដឹកជញ្ជូនមិនទាន់រួចរាល់ទេ។ សូមដំណើរការ Migration 0020–0022 ជាមុនសិន។',
                },
              });
            }
            throw mapPostgresError(shipErr);
          }

          for (const rawRow of shipmentRows ?? []) {
            const r = rawRow as Record<string, unknown>;
            const awb = String(r.awb_number ?? '');
            if (!awb) continue;
            const sale = r.sales as
              | {
                  id?: string;
                  invoice_number?: string;
                  status?: string;
                  delivery_status?: ShipmentMatchForReconciliation['saleDeliveryStatus'];
                }
              | null
              | undefined;
            shipmentsByAwb.set(awb, {
              id: String(r.id),
              awbNumber: awb,
              saleId: r.sale_id ? String(r.sale_id) : null,
              invoiceNumber: sale?.invoice_number ?? null,
              saleStatus: sale?.status ?? null,
              saleDeliveryStatus: sale?.delivery_status ?? null,
              codAmountKhr: Number(r.cod_amount_khr ?? 0),
              expectedCourierFeeKhr: Number(r.expected_courier_fee_khr ?? 0),
              reviewStatus: r.review_status ? String(r.review_status) : null,
              reconciliationStatus: String(r.reconciliation_status ?? 'UNRECONCILED'),
              payoutBatchId: r.payout_batch_id ? String(r.payout_batch_id) : null,
            });
          }
        }

        const autoSettleWithinTolerance = Boolean(storeSettings.payoutAutoSettleWithinTolerance);
        const { rows, summary } = classifyPayoutImportRows({
          excelRows,
          shipmentsByAwb,
          feeRule,
          autoSettleWithinTolerance,
        });

        res.json({
          ok: true,
          filename: body.filename,
          fileSha256,
          maxBatchRows,
          autoSettleWithinToleranceEnabled: autoSettleWithinTolerance,
          providerId,
          feeRule,
          duplicateFileWarning,
          rows,
          summary,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3c. List Settled Courier Payout Batches (Phase 3)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/payout-batches',
    requireAuthAndPermission(['cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertCourierPayoutReconciliationEnabled();
        const query = parseWithAppError(courierPayoutBatchesQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();

        let dbQuery = adminClient
          .from('courier_payout_batches')
          .select(
            '*, shipping_providers(id, code, name_en, name_km), payment_methods(id, code, name_en, name_km)',
            { count: 'exact' },
          );

        if (query.shippingProviderId) {
          dbQuery = dbQuery.eq('shipping_provider_id', query.shippingProviderId);
        }

        const offset = (query.page - 1) * query.pageSize;
        const { data, count, error } = await dbQuery
          .order('settled_at', { ascending: false })
          .range(offset, offset + query.pageSize - 1);

        if (error) {
          if (isMissingPayoutBatchSchemaError(error)) {
            res.json({
              ok: true,
              schemaPending: true,
              batches: [],
              totalCount: 0,
              page: query.page,
              pageSize: query.pageSize,
            });
            return;
          }
          throw mapPostgresError(error);
        }

        const batches = (data ?? []).map((row) =>
          mapPayoutBatchRow(row as unknown as Record<string, unknown>),
        );

        res.json({
          ok: true,
          batches,
          totalCount: count ?? batches.length,
          page: query.page,
          pageSize: query.pageSize,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3c-ii. Payout Batch Detail + Linked Shipments (Phase C3)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/payout-batches/:id',
    requireAuthAndPermission(['cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertCourierPayoutReconciliationEnabled();
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: batchRow, error: batchErr }, { data: shipmentRows, error: shipErr }] =
          await Promise.all([
            adminClient
              .from('courier_payout_batches')
              .select(
                '*, shipping_providers(id, code, name_en, name_km), payment_methods(id, code, name_en, name_km)',
              )
              .eq('id', id)
              .maybeSingle(),
            adminClient
              .from('courier_shipments')
              .select(SHIPMENT_SELECT_FIELDS)
              .eq('payout_batch_id', id)
              .order('ship_date', { ascending: true })
              .order('created_at', { ascending: true })
              .limit(1000),
          ]);

        if (batchErr) {
          if (isMissingPayoutBatchSchemaError(batchErr)) {
            throw new AppError('CONFIG_MISSING', {
              cause: batchErr,
              messages: {
                en: 'Database migration 0022_courier_payout_batches_phase3.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0022_courier_payout_batches_phase3.sql នៅឡើយទេ។',
              },
            });
          }
          throw mapPostgresError(batchErr);
        }
        if (!batchRow) {
          throw new AppError('NOT_FOUND', {
            messages: {
              en: 'Courier payout batch could not be found.',
              km: 'រកមិនឃើញបញ្ជីទូទាត់ក្រុមហ៊ុនដឹកជញ្ជូននេះទេ។',
            },
          });
        }
        if (shipErr && !isMissingCourierSchemaError(shipErr)) {
          throw mapPostgresError(shipErr);
        }

        const batch = mapPayoutBatchRow(batchRow as unknown as Record<string, unknown>);
        const shipments = (shipmentRows ?? []).map((row) =>
          mapCourierShipmentRow(row as unknown as Record<string, unknown>),
        );

        res.json({
          ok: true,
          batch,
          shipments,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3d. Reconcile & Settle Courier Payout Batch (Phase 3 — Idempotent + Atomic)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments/reconcile-batch',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const storeSettings = await assertCourierPayoutReconciliationEnabled();
        await assertNoActiveModeALock();
        const body = parseWithAppError(courierReconcileBatchSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
        const canApproveVariance = canApproveCourierVariance(req.auth!.effectivePermissions);

        if (body.acknowledgeVariance && !canApproveVariance) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Variance approval permission is required to settle shipments with payout variance.',
              km: 'តម្រូវឱ្យមានសិទ្ធិអនុម័តដើម្បីទូទាត់ប័ណ្ណដឹកជញ្ជូនដែលមានភាពខុសគ្នា។',
            },
          });
        }

        // Deduplicate shipment IDs in payload
        const shipmentIdSet = new Set<string>();
        for (const item of body.items) {
          if (shipmentIdSet.has(item.shipmentId)) {
            throw new AppError('VALIDATION_FAILED', {
              details: { items: ['Duplicate shipmentId found in payout batch payload.'] },
              messages: {
                en: 'Duplicate shipmentId found in payout batch payload.',
                km: 'មានលេខសម្គាល់ប័ណ្ណដឹកជញ្ជូនស្ទួនគ្នានៅក្នុងបញ្ជីទូទាត់។',
              },
            });
          }
          shipmentIdSet.add(item.shipmentId);
        }

        const requestedProviderId = body.shippingProviderId?.trim() || undefined;
        const providerId = await resolveProviderIdForExtract(adminClient, requestedProviderId);
        if (!providerId) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'No active shipping provider was found.',
              km: 'រកមិនឃើញក្រុមហ៊ុនដឹកជញ្ជូនដែលសកម្មទេ។',
            },
          });
        }

        const { data: methodRow, error: methErr } = await adminClient
          .from('payment_methods')
          .select('id, code, name_en, name_km, ledger_account_code, affects_cash_session, supports_usd, supports_khr, is_active')
          .eq('id', body.paymentMethodId)
          .eq('is_active', true)
          .maybeSingle();

        if (methErr) throw mapPostgresError(methErr);
        if (!methodRow) {
          throw new AppError('VALIDATION_FAILED', {
            details: { paymentMethodId: ['Invalid or inactive payment method selected.'] },
            messages: {
              en: 'Invalid or inactive payment method selected.',
              km: 'វិធីសាស្ត្រទូទាត់ដែលបានជ្រើសរើសមិនត្រឹមត្រូវ ឬមិនសកម្មទេ។',
            },
          });
        }

        const cashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId,
          actorUserId: actorId,
          requireCashSession: Boolean(methodRow.affects_cash_session),
        });

        const maxBatchRows = storeSettings.payoutBatchMaxRows || 500;
        if (body.items.length > maxBatchRows) {
          throw new AppError('VALIDATION_FAILED', {
            details: {
              items: [
                `Payout batch cannot exceed configured limit of ${maxBatchRows} shipments.`,
              ],
            },
            messages: {
              en: `Payout batch contains ${body.items.length} shipments, exceeding the configured limit of ${maxBatchRows} rows per batch.`,
              km: `បញ្ជីទូទាត់នេះមាន ${body.items.length} ប័ណ្ណ ដែលលើសពីដែនកំណត់ ${maxBatchRows} ជួរក្នុងមួយបញ្ជី។`,
            },
          });
        }

        const { data: existingReplayBatch, error: replayLookupErr } = await adminClient
          .from('courier_payout_batches')
          .select('id')
          .eq('idempotency_key', body.idempotencyKey)
          .maybeSingle();

        if (replayLookupErr && !isMissingPayoutBatchSchemaError(replayLookupErr)) {
          throw mapPostgresError(replayLookupErr);
        }

        const sourceFileSha256 = body.sourceFileSha256?.trim().toLowerCase() || null;
        if (!existingReplayBatch && sourceFileSha256) {
          const { data: dupBatch, error: dupErr } = await adminClient
            .from('courier_payout_batches')
            .select('id, batch_number, payout_date, idempotency_key')
            .eq('shipping_provider_id', providerId)
            .eq('source_file_sha256', sourceFileSha256)
            .maybeSingle();

          if (dupErr) {
            if (!isMissingPayoutBatchSchemaError(dupErr) && !isMissingPayoutFileHashColumnError(dupErr)) {
              throw mapPostgresError(dupErr);
            }
          } else if (dupBatch && dupBatch.idempotency_key !== body.idempotencyKey) {
            throw new AppError('CONFLICT_DUPLICATE', {
              details: {
                sourceFileSha256: [
                  `This payout file has already been settled in batch ${String(dupBatch.batch_number)}.`,
                ],
              },
              messages: {
                en: `This payout file (SHA-256) has already been settled in batch ${String(dupBatch.batch_number)} (${String(dupBatch.payout_date ?? '').slice(0, 10)}). Upload a corrected file with updated content if settling remaining shipments.`,
                km: `ឯកសារទូទាត់នេះ (SHA-256) ត្រូវបានទូទាត់រួចហើយនៅក្នុងបញ្ជី ${String(dupBatch.batch_number)} (${String(dupBatch.payout_date ?? '').slice(0, 10)})។ សូមផ្ទុកឡើងឯកសារដែលបានកែតម្រូវថ្មី ប្រសិនបើត្រូវការទូទាត់ប័ណ្ណដែលនៅសល់។`,
              },
            });
          }
        }

        const defaultFxRate =
          storeSettings.fxRateUsdToKhr > 0 ? storeSettings.fxRateUsdToKhr : 4100;
        const autoSettleSettingEnabled = Boolean(storeSettings.payoutAutoSettleWithinTolerance);
        let autoSettledWithinTolerance = false;
        let autoSettleToleranceKhr = 100;
        let autoSettledShipmentIds: string[] = [];

        if (!existingReplayBatch) {
          const requestedIds = Array.from(shipmentIdSet);
          const shipmentsById = new Map<string, PayoutReconcileToleranceShipment>();
          let shipmentLookupOk = true;

          for (let i = 0; i < requestedIds.length; i += 200) {
            const chunk = requestedIds.slice(i, i + 200);
            const { data: shipRows, error: shipErr } = await adminClient
              .from('courier_shipments')
              .select(
                'id, awb_number, cod_amount_khr, expected_courier_fee_khr, sale_id, sales(id, outstanding_usd, fx_rate_snapshot)',
              )
              .in('id', chunk);

            if (shipErr) {
              if (isMissingCourierSchemaError(shipErr) || isMissingPayoutBatchSchemaError(shipErr)) {
                shipmentLookupOk = false;
                break;
              }
              throw mapPostgresError(shipErr);
            }

            for (const rawRow of shipRows ?? []) {
              const r = rawRow as Record<string, unknown>;
              const sale = r.sales as
                | { outstanding_usd?: number | string | null; fx_rate_snapshot?: number | string | null }
                | null
                | undefined;
              shipmentsById.set(String(r.id), {
                id: String(r.id),
                awbNumber: String(r.awb_number ?? ''),
                codAmountKhr: Number(r.cod_amount_khr ?? 0),
                expectedCourierFeeKhr: Number(r.expected_courier_fee_khr ?? 0),
                saleId: r.sale_id ? String(r.sale_id) : null,
                saleOutstandingUsd: Number(sale?.outstanding_usd ?? 0),
                saleFxRateSnapshot:
                  sale?.fx_rate_snapshot === null || sale?.fx_rate_snapshot === undefined
                    ? null
                    : Number(sale.fx_rate_snapshot),
              });
            }
          }

          if (shipmentLookupOk) {
            const feeRule = await resolveActiveFeeRuleForProvider(providerId);
            const toleranceEval = evaluatePayoutBatchTolerance({
              items: body.items,
              shipmentsById,
              feeRule,
              defaultFxRate,
            });
            autoSettleToleranceKhr = toleranceEval.toleranceKhr;

            if (
              !toleranceEval.hasOutOfToleranceVariance &&
              toleranceEval.hasWithinToleranceVariance
            ) {
              if (!autoSettleSettingEnabled && !body.acknowledgeVariance) {
                throw new AppError('VALIDATION_FAILED', {
                  details: {
                    items: [
                      `Within-tolerance differences (±${toleranceEval.toleranceKhr} KHR) require acknowledgeVariance with cod.variance.approve permission while Auto-Settle Within Tolerance is OFF.`,
                    ],
                  },
                  messages: {
                    en: `Payout includes within-tolerance differences (±${toleranceEval.toleranceKhr} KHR) and Auto-Settle Within Tolerance is OFF in System Settings. Provide acknowledgeVariance with cod.variance.approve permission or enable Auto-Settle Within Tolerance.`,
                    km: `បញ្ជីទូទាត់នេះមានភាពខុសគ្នាតិចតួចក្នុងដែនកំណត់ (±${toleranceEval.toleranceKhr} រៀល) ប៉ុន្តែមុខងារទូទាត់ស្វ័យប្រវត្តិ (Auto-Settle Within Tolerance) កំពុងបិទ។ ត្រូវការ acknowledgeVariance និងសិទ្ធិ cod.variance.approve ឬបើកមុខងារនេះក្នុងការកំណត់ប្រព័ន្ធ។`,
                  },
                });
              }
              if (autoSettleSettingEnabled && !body.acknowledgeVariance) {
                autoSettledWithinTolerance = true;
                autoSettledShipmentIds = toleranceEval.withinToleranceShipmentIds;
              }
            }
          }
        }

        const { data: rpcResult, error: rpcErr } = await adminClient.rpc(
          'settle_courier_payout_batch_atomic',
          {
            p_idempotency_key: body.idempotencyKey,
            p_shipping_provider_id: providerId,
            p_payout_date: body.payoutDate,
            p_payment_method_id: methodRow.id,
            p_cash_session_id: cashSessionId,
            p_courier_fx_rate: body.courierFxRate ?? null,
            p_default_fx_rate: defaultFxRate,
            p_source_filename: body.sourceFilename?.trim() || null,
            p_notes: body.notes?.trim() || null,
            // Server computes canonical variance_reason; never pass client varianceReasons
            p_items: body.items.map((item) => ({
              shipmentId: item.shipmentId,
              reportedCodKhr: Math.round(item.reportedCodKhr),
              reportedCourierFeeKhr: Math.round(item.reportedCourierFeeKhr),
              reportedNetPaidKhr: Math.round(item.reportedNetPaidKhr),
            })),
            p_actor_user_id: actorId,
            p_can_manage_all: canManageAll,
            p_acknowledge_variance: Boolean(body.acknowledgeVariance),
            p_can_approve_variance: canApproveVariance,
            p_source_file_sha256: sourceFileSha256,
          },
        );

        if (rpcErr) {
          const msg = rpcErr.message ?? '';
          if (isMissingPayoutFileHashColumnError(rpcErr) || msg.includes('p_source_file_sha256')) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Database migration 0031_courier_payout_file_hash_idempotency.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0031_courier_payout_file_hash_idempotency.sql នៅឡើយទេ។',
              },
            });
          }
          if (isMissingPayoutBatchSchemaError(rpcErr)) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Database migration 0022_courier_payout_batches_phase3.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0022_courier_payout_batches_phase3.sql នៅឡើយទេ។',
              },
            });
          }
          if (
            rpcErr.code === 'PGRST202' ||
            rpcErr.code === '42883' ||
            msg.includes('settle_courier_payout_batch_atomic')
          ) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Database migration 0023_courier_waybill_hardening.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0023_courier_waybill_hardening.sql នៅឡើយទេ។',
              },
            });
          }
          if (msg.includes('CONFIG_MISSING')) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Required active ledger accounts (6030 / payment method account) are missing or inactive for courier fee posting.',
                km: 'ខ្វះគណនីគណនេយ្យសកម្ម (6030 ឬគណនីវិធីទូទាត់) សម្រាប់កត់ត្រាថ្លៃសេវាក្រុមហ៊ុនដឹកជញ្ជូន។',
              },
            });
          }
          if (msg.includes('SELF_APPROVAL_THRESHOLD_EXCEEDED')) {
            throw new AppError('SELF_APPROVAL_THRESHOLD_EXCEEDED', { cause: rpcErr });
          }
          if (msg.includes('SELF_APPROVAL_FORBIDDEN')) {
            throw new AppError('SELF_APPROVAL_FORBIDDEN', { cause: rpcErr });
          }
          if (
            msg.includes('CONFLICT_DUPLICATE') ||
            rpcErr.code === '23505' ||
            msg.includes('idx_courier_payout_batches_provider_file_hash')
          ) {
            const isDuplicateFile =
              msg.includes('Payout file') ||
              msg.includes('source_file_sha256') ||
              msg.includes('idx_courier_payout_batches_provider_file_hash');
            const isPendingVariance = msg.includes('pending resolution');
            const isAlreadyBatchLinked = msg.includes('already linked to a payout batch');
            throw new AppError('CONFLICT_DUPLICATE', {
              cause: rpcErr,
              messages: isDuplicateFile
                ? {
                    en:
                      msg.replace(/^CONFLICT_DUPLICATE:\s*/i, '').trim() ||
                      'This payout file (SHA-256) has already been settled for this courier.',
                    km: 'ឯកសារទូទាត់នេះ (SHA-256) ត្រូវបានទូទាត់រួចហើយសម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះ។ សូមផ្ទុកឡើងឯកសារដែលបានកែតម្រូវថ្មី។',
                  }
                : isPendingVariance
                  ? {
                      en: 'One or more selected courier shipments already have a payout variance pending resolution.',
                      km: 'ប័ណ្ណដឹកជញ្ជូនមួយ ឬច្រើនមានភាពខុសគ្នាក្នុងការទូទាត់កំពុងរង់ចាំដោះស្រាយរួចហើយ។',
                    }
                  : isAlreadyBatchLinked
                    ? {
                        en: 'One or more selected courier shipments are already linked to a payout batch and cannot be settled again.',
                        km: 'ប័ណ្ណដឹកជញ្ជូនមួយ ឬច្រើនត្រូវបានភ្ជាប់ជាមួយបញ្ជីទូទាត់រួចហើយ មិនអាចទូទាត់ម្តងទៀតបានទេ។',
                      }
                    : {
                        en: 'One or more selected courier shipments are already settled.',
                        km: 'ប័ណ្ណដឹកជញ្ជូនមួយ ឬច្រើនដែលបានជ្រើសរើសត្រូវបានទូទាត់រួចហើយ។',
                      },
            });
          }
          if (msg.includes('AUTH_FORBIDDEN')) {
            const isSessionOwnership = msg.toLowerCase().includes('cash session');
            const isVariancePerm =
              msg.toLowerCase().includes('variance') ||
              msg.toLowerCase().includes('approval permission');
            throw new AppError('AUTH_FORBIDDEN', {
              cause: rpcErr,
              messages: isSessionOwnership
                ? {
                    en: 'You cannot record transactions against a cash session opened by another user.',
                    km: 'អ្នកមិនអាចកត់ត្រាប្រតិបត្តិការចូលក្នុងវគ្គសាច់ប្រាក់ដែលបើកដោយអ្នកប្រើផ្សេងបានទេ។',
                  }
                : isVariancePerm
                  ? {
                      en: 'Variance approval permission is required to acknowledge and settle shipments with payout variance.',
                      km: 'តម្រូវឱ្យមានសិទ្ធិអនុម័តដើម្បីបញ្ជាក់ និងទូទាត់ប័ណ្ណដឹកជញ្ជូនដែលមានភាពខុសគ្នា។',
                    }
                  : {
                      en: 'You may only settle shipments linked to your own sales invoices.',
                      km: 'អ្នកអាចទូទាត់ប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់របស់អ្នកប៉ុណ្ណោះ។',
                    },
            });
          }
          if (msg.includes('VALIDATION_FAILED')) {
            const cleanEn = msg.replace(/^VALIDATION_FAILED:\s*/i, '').trim() || undefined;
            const isBatchSizeCap = msg.includes('items must contain between 1 and');
            const isInvalidFileHash = msg.includes('sourceFileSha256');
            const isNetMathMismatch = msg.includes('NET_MATH_MISMATCH');
            const isUnackedVariance = msg.includes('acknowledgeVariance');
            const isUnapprovedReview = msg.includes('must be approved before payout settlement');
            const isUnlinkedSale = msg.includes('not linked to a COD invoice');
            const isNonCodInvoice = msg.includes('not an open COD invoice');
            const isFailedOrReturned =
              msg.includes('FAILED') || msg.includes('RETURNED');
            const isRejected = msg.includes('rejected');
            const isOtherProvider = msg.includes('different shipping provider');
            throw new AppError('VALIDATION_FAILED', {
              cause: rpcErr,
              messages: {
                en: cleanEn ?? 'Courier payout batch validation failed.',
                km: isBatchSizeCap
                  ? 'ចំនួនប័ណ្ណក្នុងបញ្ជីទូទាត់លើសពីដែនកំណត់ដែលបានកំណត់ក្នុង System Settings ។'
                  : isInvalidFileHash
                    ? 'កូដ SHA-256 របស់ឯកសារទូទាត់មិនត្រឹមត្រូវទេ។'
                    : isNetMathMismatch
                      ? 'ប្រាក់ទទួលបានជាក់ស្តែងមិនស្មើនឹង COD ដកថ្លៃសេវាទេ (NET_MATH_MISMATCH)។ សូមពិនិត្យតួលេខឡើងវិញ។'
                      : isUnackedVariance
                        ? 'បញ្ជីទូទាត់មានទឹកប្រាក់ខុសពីលក្ខខណ្ឌអនុញ្ញាត។ ត្រូវការការបញ្ជាក់ acknowledgeVariance និងសិទ្ធិអនុម័តជាមុនសិន។'
                        : isUnapprovedReview
                          ? 'ប័ណ្ណដឹកជញ្ជូនមានស្ថានភាព DRAFT_AI ឬ NEEDS_RESCAN ត្រូវការការអនុម័តជាមុនសិន មុនពេលទូទាត់។'
                          : isUnlinkedSale
                            ? 'ប័ណ្ណដឹកជញ្ជូនមិនទាន់ភ្ជាប់ជាមួយវិក្កយបត្រ COD ទេ។ សូមភ្ជាប់វិក្កយបត្រជាមុនសិន មុនពេលទូទាត់។'
                            : isNonCodInvoice
                              ? 'វិក្កយបត្រដែលបានភ្ជាប់មិនមែនជាវិក្កយបត្រ COD ដែលកំពុងបើកទេ ហើយមិនអាចទូទាត់ក្នុងបញ្ជីបានឡើយ។'
                              : isFailedOrReturned
                                ? 'វិក្កយបត្រ COD មានស្ថានភាព FAILED ឬ RETURNED ហើយមិនអាចទូទាត់ក្នុងបញ្ជីផ្ទៀងផ្ទាត់បានទេ។'
                                : isRejected
                                  ? 'ប័ណ្ណដឹកជញ្ជូនត្រូវបានបោះបង់ ហើយមិនអាចទូទាត់បានទេ។'
                                  : isOtherProvider
                                    ? 'ប័ណ្ណដឹកជញ្ជូនជារបស់ក្រុមហ៊ុនដឹកជញ្ជូនផ្សេង។'
                                    : 'ទិន្នន័យទូទាត់ប័ណ្ណដឹកជញ្ជូនមិនត្រឹមត្រូវតាមលក្ខខណ្ឌទេ។',
              },
            });
          }
          throw mapPostgresError(rpcErr);
        }

        const parsed = (rpcResult ?? {}) as {
          idempotentReplay?: boolean;
          batch?: Record<string, unknown>;
          settledCount?: number;
          settledShipmentCount?: number;
          varianceFlaggedCount?: number;
          paymentIds?: string[];
          itemResults?: Array<Record<string, unknown>>;
        };
        if (!parsed.batch) {
          throw new AppError('INTERNAL_ERROR', {
            messages: {
              en: 'Payout settlement RPC returned an empty batch result.',
              km: 'លទ្ធផលទូទាត់បញ្ជីដឹកជញ្ជូនមិនត្រឹមត្រូវទេ។',
            },
          });
        }

        const mappedBatch = mapPayoutBatchRow(parsed.batch);
        const paymentIds = Array.isArray(parsed.paymentIds)
          ? parsed.paymentIds.map((id) => String(id))
          : [];
        const settledShipmentCount = Number(
          parsed.settledShipmentCount ?? parsed.settledCount ?? mappedBatch.totalShipments,
        );
        const varianceFlaggedCount = Number(parsed.varianceFlaggedCount ?? 0);
        const settledCount = Number(parsed.settledCount ?? settledShipmentCount);
        const itemResults = Array.isArray(parsed.itemResults) ? parsed.itemResults : undefined;

        if (parsed.idempotentReplay) {
          res.status(200).json({
            ok: true,
            idempotentReplay: true,
            batch: mappedBatch,
            settledCount,
            settledShipmentCount,
            varianceFlaggedCount,
            paymentIds,
          });
          return;
        }

        if (autoSettledWithinTolerance) {
          const { error: autoFlagErr } = await adminClient
            .from('courier_payout_batches')
            .update({ auto_settled_within_tolerance: true })
            .eq('id', mappedBatch.id);

          if (autoFlagErr && !isMissingAutoSettleToleranceColumnError(autoFlagErr)) {
            throw mapPostgresError(autoFlagErr);
          }
          mappedBatch.autoSettledWithinTolerance = true;
        }

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'PAYMENT',
          module: 'sales',
          recordId: mappedBatch.id,
          afterValue: {
            batchNumber: mappedBatch.batchNumber,
            shippingProviderId: mappedBatch.shippingProviderId,
            payoutDate: mappedBatch.payoutDate,
            totalShipments: mappedBatch.totalShipments,
            settledShipmentCount,
            varianceFlaggedCount,
            totalCodKhr: mappedBatch.totalCodKhr,
            totalCourierFeeKhr: mappedBatch.totalCourierFeeKhr,
            totalNetPayoutKhr: mappedBatch.totalNetPayoutKhr,
            totalSettledUsd: mappedBatch.totalSettledUsd,
            autoSettledWithinTolerance,
            autoSettledWithinToleranceCount: autoSettledWithinTolerance
              ? autoSettledShipmentIds.length
              : 0,
            toleranceKhr: autoSettleToleranceKhr,
            paymentIds,
          },
          metadata: {
            event: 'COURIER_PAYOUT_BATCH_SETTLED',
            acknowledgeVariance: Boolean(body.acknowledgeVariance),
            autoSettledWithinTolerance,
            autoSettleSettingEnabled,
            toleranceKhr: autoSettleToleranceKhr,
            autoSettledShipmentIds,
            sourceFilename: body.sourceFilename?.trim() || null,
            sourceFileSha256: mappedBatch.sourceFileSha256 ?? sourceFileSha256,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          },
        });

        res.status(201).json({
          ok: true,
          batch: mappedBatch,
          autoSettledWithinTolerance,
          settledCount,
          settledShipmentCount,
          varianceFlaggedCount,
          paymentIds,
          ...(itemResults ? { itemResults } : {}),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3e-0. Variance Resolution History for a Shipment (Phase C1)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/:id/variance-resolutions',
    requireAuthAndPermission(['cod.variance.approve', 'cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertCourierPayoutReconciliationEnabled();
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const { data, error } = await adminClient
          .from('courier_variance_resolutions')
          .select('*, user_profiles(id, username, full_name_en, full_name_km)')
          .eq('shipment_id', id)
          .order('resolved_at', { ascending: false })
          .limit(50);

        if (error) {
          const msg = error.message ?? '';
          if (
            error.code === '42P01' ||
            error.code === 'PGRST205' ||
            msg.includes('courier_variance_resolutions')
          ) {
            res.json({
              ok: true,
              schemaPending: true,
              resolutions: [],
            });
            return;
          }
          throw mapPostgresError(error);
        }

        const resolutions: CourierVarianceResolutionRecord[] = (data ?? []).map((raw) => {
          const r = raw as unknown as Record<string, unknown>;
          const actor = r.user_profiles as
            | {
                username?: string | null;
                full_name_en?: string | null;
                full_name_km?: string | null;
              }
            | null
            | undefined;
          return {
            id: String(r.id ?? ''),
            idempotencyKey: String(r.idempotency_key ?? ''),
            shipmentId: String(r.shipment_id ?? id),
            saleId: String(r.sale_id ?? ''),
            resolution: (r.resolution as CourierVarianceResolutionType) ?? 'DISPUTE',
            note: String(r.note ?? ''),
            resolutionDate: String(r.resolution_date ?? '').slice(0, 10),
            fxRateSnapshot: Number(r.fx_rate_snapshot ?? 4100),
            resolvedAmountKhr: Number(r.resolved_amount_khr ?? 0),
            resolvedAmountUsd: Number(r.resolved_amount_usd ?? 0),
            remainingShortageKhr:
              r.remaining_shortage_khr === null || r.remaining_shortage_khr === undefined
                ? null
                : Number(r.remaining_shortage_khr),
            remainingOutstandingUsd: Number(r.remaining_outstanding_usd ?? 0),
            previousReconciliationStatus:
              (r.previous_reconciliation_status as ShipmentReconciliationStatus) ??
              'VARIANCE_FLAGGED',
            resultingReconciliationStatus:
              (r.resulting_reconciliation_status as ShipmentReconciliationStatus) ??
              'VARIANCE_FLAGGED',
            paymentMethodId: r.payment_method_id ? String(r.payment_method_id) : null,
            cashSessionId: r.cash_session_id ? String(r.cash_session_id) : null,
            paymentId: r.payment_id ? String(r.payment_id) : null,
            journalEntryId: r.journal_entry_id ? String(r.journal_entry_id) : null,
            resolvedBy: String(r.resolved_by ?? ''),
            resolvedAt: String(r.resolved_at ?? r.created_at ?? ''),
            resolvedByNameEn: actor?.full_name_en ?? null,
            resolvedByNameKm: actor?.full_name_km ?? null,
            resolvedByUsername: actor?.username ?? null,
          };
        });

        res.json({
          ok: true,
          resolutions,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3e. Resolve Courier Payout Variance (A2 — Atomic, Audited & Idempotent)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments/:id/resolve-variance',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertCourierPayoutReconciliationEnabled();
        await assertNoActiveModeALock();
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(courierVarianceResolveSchema, req.body);

        const canApproveVariance = canApproveCourierVariance(req.auth!.effectivePermissions);
        if (!canApproveVariance) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Permission cod.variance.approve (or settings.manage) is required to resolve courier payout variances.',
              km: 'តម្រូវឱ្យមានសិទ្ធិ cod.variance.approve (ឬ settings.manage) ដើម្បីដោះស្រាយភាពខុសគ្នានៃការទូទាត់ COD។',
            },
          });
        }

        const adminClient = createServerAdminSupabaseClient();
        const actorId = req.auth!.profile.id;
        const paymentMethodId = body.paymentMethodId?.trim() ? body.paymentMethodId.trim() : null;
        const cashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;

        if (body.resolution === 'RECEIVED_LATER') {
          if (!paymentMethodId) {
            throw new AppError('VALIDATION_FAILED', {
              details: { paymentMethodId: ['paymentMethodId is required when resolution is RECEIVED_LATER.'] },
              messages: {
                en: 'A valid payment method is required when recording late courier recovery (RECEIVED_LATER).',
                km: 'តម្រូវឱ្យជ្រើសរើសវិធីសាស្ត្រទូទាត់ នៅពេលកត់ត្រាការទទួលប្រាក់បន្ថែមពីក្រុមហ៊ុនដឹកជញ្ជូន (RECEIVED_LATER)។',
              },
            });
          }

          const { data: methodRow, error: methErr } = await adminClient
            .from('payment_methods')
            .select('id, affects_cash_session, is_active')
            .eq('id', paymentMethodId)
            .eq('is_active', true)
            .maybeSingle();

          if (methErr) throw mapPostgresError(methErr);
          if (!methodRow) {
            throw new AppError('VALIDATION_FAILED', {
              details: { paymentMethodId: ['Invalid or inactive payment method selected.'] },
              messages: {
                en: 'Invalid or inactive payment method selected.',
                km: 'វិធីសាស្ត្រទូទាត់ដែលបានជ្រើសរើសមិនត្រឹមត្រូវ ឬមិនសកម្មទេ។',
              },
            });
          }

          await assertOwnedOpenCashSession({
            adminClient,
            cashSessionId,
            actorUserId: actorId,
            requireCashSession: Boolean(methodRow.affects_cash_session),
          });
        }

        const resolutionDate = body.resolutionDate ?? toPhnomPenhDateStr(new Date());

        const { data: rpcResult, error: rpcErr } = await adminClient.rpc(
          'resolve_courier_variance_atomic',
          {
            p_shipment_id: id,
            p_resolution: body.resolution,
            p_note: body.note,
            p_actor_user_id: actorId,
            p_idempotency_key: body.idempotencyKey,
            p_payment_method_id: paymentMethodId,
            p_cash_session_id: cashSessionId,
            p_resolution_date: resolutionDate,
            p_received_amount_khr: body.receivedAmountKhr ?? null,
            p_can_approve_variance: canApproveVariance,
          },
        );

        if (rpcErr) {
          const msg = rpcErr.message ?? '';
          if (
            rpcErr.code === 'PGRST202' ||
            rpcErr.code === '42883' ||
            rpcErr.code === '42P01' ||
            rpcErr.code === 'PGRST205' ||
            msg.includes('resolve_courier_variance_atomic') ||
            msg.includes('courier_variance_resolutions')
          ) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Database migration 0025_courier_variance_resolution.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0025_courier_variance_resolution.sql នៅឡើយទេ។',
              },
            });
          }
          if (msg.includes('CONFIG_MISSING')) {
            const detail = msg.replace(/^CONFIG_MISSING:\s*/i, '').trim();
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en:
                  detail ||
                  'Configured courier variance write-off ledger account or AR account (1100) is missing or inactive.',
                km: 'គណនីគណនេយ្យសម្រាប់ Write-Off ដែលបានកំណត់ក្នុង System Settings ឬគណនី 1100 មិនទាន់បានកំណត់ ឬមិនសកម្មទេ។',
              },
            });
          }
          if (msg.includes('FINANCIAL_PERIOD_CLOSED')) {
            throw new AppError('FINANCIAL_PERIOD_CLOSED', { cause: rpcErr });
          }
          if (msg.includes('CASH_SESSION_CLOSED')) {
            throw new AppError('CASH_SESSION_CLOSED', { cause: rpcErr });
          }
          if (msg.includes('OVERPAYMENT_FORBIDDEN')) {
            throw new AppError('OVERPAYMENT_FORBIDDEN', {
              cause: rpcErr,
              messages: {
                en: msg.replace(/^OVERPAYMENT_FORBIDDEN:\s*/i, '').trim() || 'Received recovery amount exceeds remaining invoice balance.',
                km: 'ចំនួនប្រាក់ដែលទទួលបានលើសពីសមតុល្យបំណុលវិក្កយបត្រដែលនៅសល់។',
              },
            });
          }
          if (msg.includes('SELF_APPROVAL_THRESHOLD_EXCEEDED')) {
            throw new AppError('SELF_APPROVAL_THRESHOLD_EXCEEDED', { cause: rpcErr });
          }
          if (msg.includes('SELF_APPROVAL_FORBIDDEN')) {
            throw new AppError('SELF_APPROVAL_FORBIDDEN', { cause: rpcErr });
          }
          if (msg.includes('SALE_ALREADY_VOIDED')) {
            throw new AppError('SALE_ALREADY_VOIDED', { cause: rpcErr });
          }
          if (msg.includes('CONFLICT_DUPLICATE')) {
            throw new AppError('CONFLICT_DUPLICATE', {
              cause: rpcErr,
              messages: {
                en: 'This idempotencyKey has already been used for a different variance resolution.',
                km: 'លេខសម្គាល់ idempotencyKey នេះត្រូវបានប្រើសម្រាប់ការដោះស្រាយភាពខុសគ្នាផ្សេងរួចហើយ។',
              },
            });
          }
          if (msg.includes('AUTH_FORBIDDEN')) {
            const isCashSession = msg.toLowerCase().includes('cash session');
            throw new AppError('AUTH_FORBIDDEN', {
              cause: rpcErr,
              messages: isCashSession
                ? {
                    en: 'You cannot record transactions against a cash session opened by another user.',
                    km: 'អ្នកមិនអាចកត់ត្រាប្រតិបត្តិការចូលក្នុងវគ្គសាច់ប្រាក់ដែលបើកដោយអ្នកប្រើផ្សេងបានទេ។',
                  }
                : {
                    en: 'Permission cod.variance.approve (or settings.manage) is required to resolve courier payout variances.',
                    km: 'តម្រូវឱ្យមានសិទ្ធិ cod.variance.approve (ឬ settings.manage) ដើម្បីដោះស្រាយភាពខុសគ្នានៃការទូទាត់ COD។',
                  },
            });
          }
          if (msg.includes('NOT_FOUND')) {
            throw new AppError('NOT_FOUND', { cause: rpcErr });
          }
          if (msg.includes('VALIDATION_FAILED')) {
            const cleanEn = msg.replace(/^VALIDATION_FAILED:\s*/i, '').trim() || undefined;
            const isNotVariance = msg.includes('Only VARIANCE_FLAGGED or DISPUTED');
            const isNoOutstanding = msg.includes('no remaining outstanding balance');
            const isUnlinked = msg.includes('not linked to a COD invoice');
            throw new AppError('VALIDATION_FAILED', {
              cause: rpcErr,
              messages: {
                en: cleanEn ?? 'Courier variance resolution validation failed.',
                km: isNotVariance
                  ? 'មានតែប័ណ្ណដឹកជញ្ជូនដែលមានស្ថានភាព VARIANCE_FLAGGED ឬ DISPUTED ប៉ុណ្ណោះទើបអាចដោះស្រាយបាន។'
                  : isNoOutstanding
                    ? 'វិក្កយបត្រនេះមិនមានសមតុល្យនៅសល់សម្រាប់ប្រមូលបន្ថែមទេ។ សូមប្រើ WRITE_OFF ឬ DISPUTE ជំនួសវិញ។'
                    : isUnlinked
                      ? 'ប័ណ្ណដឹកជញ្ជូនមិនទាន់ភ្ជាប់ជាមួយវិក្កយបត្រ COD ទេ។'
                      : 'ទិន្នន័យដោះស្រាយភាពខុសគ្នាមិនត្រឹមត្រូវតាមលក្ខខណ្ឌទេ។',
              },
            });
          }
          throw mapPostgresError(rpcErr);
        }

        const parsed = (rpcResult ?? {}) as {
          idempotentReplay?: boolean;
          resolutionRecord?: Record<string, unknown>;
          paymentId?: string | null;
          journalEntryId?: string | null;
          remainingOutstandingUsd?: number;
          remainingShortageKhr?: number | null;
        };

        const { data: updatedRow, error: fetchUpdatedErr } = await adminClient
          .from('courier_shipments')
          .select(SHIPMENT_SELECT_FIELDS)
          .eq('id', id)
          .single();

        if (fetchUpdatedErr || !updatedRow) {
          throw mapPostgresError(fetchUpdatedErr);
        }

        const shipment = mapCourierShipmentRow(updatedRow as unknown as Record<string, unknown>);
        const rawRec = parsed.resolutionRecord ?? {};
        const resolutionRecord: CourierVarianceResolutionRecord = {
          id: String(rawRec.id ?? ''),
          idempotencyKey: String(rawRec.idempotency_key ?? body.idempotencyKey),
          shipmentId: String(rawRec.shipment_id ?? id),
          saleId: String(rawRec.sale_id ?? shipment.saleId ?? ''),
          resolution:
            (rawRec.resolution as CourierVarianceResolutionType) ?? body.resolution,
          note: String(rawRec.note ?? body.note),
          resolutionDate: String(rawRec.resolution_date ?? resolutionDate).slice(0, 10),
          fxRateSnapshot: Number(rawRec.fx_rate_snapshot ?? 4100),
          resolvedAmountKhr: Number(rawRec.resolved_amount_khr ?? 0),
          resolvedAmountUsd: Number(rawRec.resolved_amount_usd ?? 0),
          remainingShortageKhr:
            rawRec.remaining_shortage_khr === null || rawRec.remaining_shortage_khr === undefined
              ? null
              : Number(rawRec.remaining_shortage_khr),
          remainingOutstandingUsd: Number(
            rawRec.remaining_outstanding_usd ?? parsed.remainingOutstandingUsd ?? 0,
          ),
          previousReconciliationStatus:
            (rawRec.previous_reconciliation_status as ShipmentReconciliationStatus) ??
            'VARIANCE_FLAGGED',
          resultingReconciliationStatus:
            (rawRec.resulting_reconciliation_status as ShipmentReconciliationStatus) ??
            shipment.reconciliationStatus,
          paymentMethodId: rawRec.payment_method_id ? String(rawRec.payment_method_id) : null,
          cashSessionId: rawRec.cash_session_id ? String(rawRec.cash_session_id) : null,
          paymentId: rawRec.payment_id ? String(rawRec.payment_id) : parsed.paymentId ?? null,
          journalEntryId: rawRec.journal_entry_id
            ? String(rawRec.journal_entry_id)
            : parsed.journalEntryId ?? null,
          resolvedBy: String(rawRec.resolved_by ?? actorId),
          resolvedAt: String(rawRec.resolved_at ?? new Date().toISOString()),
        };

        res.status(parsed.idempotentReplay ? 200 : 201).json({
          ok: true,
          idempotentReplay: Boolean(parsed.idempotentReplay),
          resolutionRecord,
          shipment,
          paymentId: resolutionRecord.paymentId,
          journalEntryId: resolutionRecord.journalEntryId,
          remainingOutstandingUsd: resolutionRecord.remainingOutstandingUsd,
          remainingShortageKhr: resolutionRecord.remainingShortageKhr,
        });
      } catch (err) {
        next(err);
      }
    },
  );
}
