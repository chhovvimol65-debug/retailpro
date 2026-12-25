import { type NextFunction, type Response, type Router } from 'express';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { fetchAllPaginated } from '@/src/lib/supabase/query-helpers';
import { deriveCourierDisplayStatus } from '@/src/lib/utils/courierDisplayStatus';
import {
  buildExceptionNextAction,
  computeExceptionAgeDays,
  COURIER_EXCEPTION_REASON_CODES,
  COURIER_EXCEPTION_REASON_META,
  type CourierExceptionItem,
  type CourierExceptionReasonCode,
  evaluateShipmentForExceptionQueue,
  evaluateUnshippedCodSaleForExceptionQueue,
  hasWaybillBarcodeMismatch,
} from '@/src/lib/utils/courierExceptionQueue';
import { roundUsd } from '@/src/lib/utils/currency';
import {
  courierExceptionsQuerySchema,
  parseWithAppError,
} from '@/src/lib/validation/schemas';
import {
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import { getActiveStoreSettings, mapPostgresError } from '@/src/modules/inventory/shared';
import type { CodDeliveryStatus, CourierShipmentRecord } from '@/src/types/domain';
import {
  isMissingCourierSchemaError,
  mapCourierShipmentRow,
} from './shipments-shared';

const EXCEPTION_SHIPMENT_SELECT =
  '*, shipping_providers(id, code, name_en, name_km), sales(id, invoice_number, seller_id, status, delivery_status, customer_name_snapshot, total_khr, outstanding_usd, fx_rate_snapshot, amount_collected_at, paid_usd, written_off_at, written_off_usd, updated_at, created_at)';

function createEmptySummary(): {
  totalExceptions: number;
  byReason: Record<CourierExceptionReasonCode, number>;
} {
  const byReason = {} as Record<CourierExceptionReasonCode, number>;
  for (const code of COURIER_EXCEPTION_REASON_CODES) {
    byReason[code] = 0;
  }
  return { totalExceptions: 0, byReason };
}

function isMissingTableOrColumnErr(
  error: { code?: string; message?: string } | null | undefined,
  needle: string,
): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    msg.includes(needle)
  );
}

export function registerShipmentsExceptionsRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // Read-Only Courier & COD Exception Queue (Task 5)
  // Reuses 0027 partial indexes, 0013/0019 COD indexes, 0023 extractions index,
  // and 0001 audit_logs index with server-side filtering, age sort & pagination.
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/exceptions',
    requireAuthAndPermission([
      'pos.access',
      'cod.waybill.manage',
      'cod.variance.approve',
      'reports.view',
    ]),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const filters = parseWithAppError(courierExceptionsQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();
        const storeSettings = await getActiveStoreSettings();

        const thresholds = {
          deliveredUnpaidOverdueDays: storeSettings.codDeliveredUnpaidOverdueDays ?? 7,
          inTransitOverdueDays: storeSettings.codInTransitOverdueDays ?? 7,
          noWaybillOverdueHours: storeSettings.codNoWaybillOverdueHours ?? 24,
        };
        const permCtx = {
          actorProfileId: req.auth!.profile.id,
          effectivePermissions: req.auth!.effectivePermissions,
        };

        let schemaPendingHit = false;
        const providerFilter = filters.shippingProviderId?.trim() || '';

        const [
          openShipmentRows,
          openSalesRes,
          extractionsRes,
          duplicateAuditRes,
          providersRes,
        ] = await Promise.all([
          fetchAllPaginated<Record<string, unknown>>(
            async (from, to) => {
              let q = adminClient
                .from('courier_shipments')
                .select(EXCEPTION_SHIPMENT_SELECT)
                .neq('review_status', 'REJECTED')
                .neq('reconciliation_status', 'SETTLED')
                .order('ship_date', { ascending: true })
                .order('created_at', { ascending: true })
                .range(from, to);
              if (providerFilter) {
                q = q.eq('shipping_provider_id', providerFilter);
              }
              const result = await q;
              if (result.error && isMissingCourierSchemaError(result.error)) {
                schemaPendingHit = true;
                return { data: [], error: null };
              }
              if (result.error) {
                throw mapPostgresError(result.error);
              }
              return {
                data: (result.data ?? []) as unknown as Array<Record<string, unknown>>,
                error: null,
              };
            },
            { pageSize: 1000, maxRows: 5000 },
          ),
          (async () => {
            let sq = adminClient
              .from('sales')
              .select(
                'id, invoice_number, seller_id, status, delivery_status, customer_name_snapshot, total_khr, outstanding_usd, fx_rate_snapshot, written_off_at, shipping_provider_id, updated_at, created_at, shipping_providers(id, code, name_en, name_km)',
              )
              .eq('status', 'COD')
              .in('delivery_status', ['PENDING_DISPATCH', 'DELIVERED', 'IN_TRANSIT'])
              .order('created_at', { ascending: true })
              .limit(2000);
            if (providerFilter) {
              sq = sq.eq('shipping_provider_id', providerFilter);
            }
            const first = await sq;
            if (first.error && isMissingTableOrColumnErr(first.error, 'written_off_at')) {
              let fallbackSq = adminClient
                .from('sales')
                .select(
                  'id, invoice_number, seller_id, status, delivery_status, customer_name_snapshot, total_khr, outstanding_usd, fx_rate_snapshot, shipping_provider_id, updated_at, created_at, shipping_providers(id, code, name_en, name_km)',
                )
                .eq('status', 'COD')
                .in('delivery_status', ['PENDING_DISPATCH', 'DELIVERED', 'IN_TRANSIT'])
                .order('created_at', { ascending: true })
                .limit(2000);
              if (providerFilter) {
                fallbackSq = fallbackSq.eq('shipping_provider_id', providerFilter);
              }
              return fallbackSq;
            }
            return first;
          })(),
          (async () => {
            let eq = adminClient
              .from('courier_waybill_extractions')
              .select(
                'id, shipping_provider_id, awb_number, barcode_top_awb, barcode_bottom_awb, triple_check_passed, ai_confidence, extracted_draft, created_by, created_at, expires_at, consumed_shipment_id',
              )
              .is('consumed_shipment_id', null)
              .gt('expires_at', new Date().toISOString())
              .order('created_at', { ascending: true })
              .limit(500);
            if (providerFilter) {
              eq = eq.eq('shipping_provider_id', providerFilter);
            }
            return eq;
          })(),
          adminClient
            .from('audit_logs')
            .select('id, actor_user_id, action, module, record_id, metadata, created_at')
            .eq('module', 'sales')
            .order('created_at', { ascending: false })
            .limit(300),
          adminClient
            .from('shipping_providers')
            .select('id, code, name_en, name_km'),
        ]);

        if (schemaPendingHit) {
          res.json({
            ok: true,
            schemaPending: true,
            courierPayoutReconciliationEnabled: storeSettings.courierPayoutReconciliationEnabled,
            thresholds,
            items: [],
            totalCount: 0,
            page: filters.page,
            pageSize: filters.pageSize,
            totalPages: 1,
            summary: createEmptySummary(),
          });
          return;
        }

        if (openSalesRes.error) {
          throw mapPostgresError(openSalesRes.error);
        }
        if (
          extractionsRes.error &&
          extractionsRes.error.code !== '42P01' &&
          extractionsRes.error.code !== 'PGRST205'
        ) {
          throw mapPostgresError(extractionsRes.error);
        }
        if (duplicateAuditRes.error) {
          throw mapPostgresError(duplicateAuditRes.error);
        }

        const providerMap = new Map<
          string,
          { id: string; code: string; nameEn: string; nameKm: string }
        >();
        for (const p of (providersRes.data ?? []) as Array<Record<string, unknown>>) {
          providerMap.set(String(p.id), {
            id: String(p.id),
            code: String(p.code ?? ''),
            nameEn: String(p.name_en ?? ''),
            nameKm: String(p.name_km ?? ''),
          });
        }

        const nowMs = Date.now();
        const items: CourierExceptionItem[] = [];
        const shippedSaleIds = new Set<string>();
        const openShipmentById = new Map<string, CourierShipmentRecord>();

        // 1. Evaluate open shipments (`courier_shipments`)
        for (const row of openShipmentRows) {
          const shipment = mapCourierShipmentRow(row);
          openShipmentById.set(shipment.id, shipment);
          if (shipment.saleId) {
            shippedSaleIds.add(shipment.saleId);
          }

          const saleRel = row.sales as
            | {
                seller_id?: string | null;
                updated_at?: string | null;
                created_at?: string | null;
                outstanding_usd?: number | string | null;
                total_khr?: number | string | null;
                fx_rate_snapshot?: number | string | null;
              }
            | null
            | undefined;

          const item = evaluateShipmentForExceptionQueue({
            shipment,
            saleSellerId: saleRel?.seller_id ? String(saleRel.seller_id) : null,
            saleUpdatedAt: saleRel?.updated_at ? String(saleRel.updated_at) : null,
            saleCreatedAt: saleRel?.created_at ? String(saleRel.created_at) : null,
            saleOutstandingUsd:
              saleRel?.outstanding_usd !== null && saleRel?.outstanding_usd !== undefined
                ? Number(saleRel.outstanding_usd)
                : null,
            saleTotalKhr:
              saleRel?.total_khr !== null && saleRel?.total_khr !== undefined
                ? Number(saleRel.total_khr)
                : null,
            saleFxRate:
              saleRel?.fx_rate_snapshot !== null && saleRel?.fx_rate_snapshot !== undefined
                ? Number(saleRel.fx_rate_snapshot)
                : null,
            thresholds,
            permCtx,
            nowMs,
          });
          if (
            item &&
            (storeSettings.courierPayoutReconciliationEnabled ||
              (item.reasonCode !== 'VARIANCE_FLAGGED' && item.reasonCode !== 'COD_DISPUTED'))
          ) {
            items.push(item);
          }
        }

        // 2. Evaluate open unshipped COD sales (delivered-unpaid > N days, in-transit > N days)
        for (const row of (openSalesRes.data ?? []) as Array<Record<string, unknown>>) {
          const saleId = String(row.id);
          if (shippedSaleIds.has(saleId)) continue;
          const item = evaluateUnshippedCodSaleForExceptionQueue({
            sale: {
              id: saleId,
              invoice_number: String(row.invoice_number ?? ''),
              seller_id: row.seller_id ? String(row.seller_id) : null,
              status: String(row.status ?? ''),
              delivery_status: (row.delivery_status as CodDeliveryStatus | null) ?? null,
              customer_name_snapshot: row.customer_name_snapshot
                ? String(row.customer_name_snapshot)
                : null,
              total_khr: row.total_khr as number | string | null,
              outstanding_usd: row.outstanding_usd as number | string | null,
              fx_rate_snapshot: row.fx_rate_snapshot as number | string | null,
              written_off_at: row.written_off_at ? String(row.written_off_at) : null,
              shipping_provider_id: row.shipping_provider_id
                ? String(row.shipping_provider_id)
                : null,
              updated_at: row.updated_at ? String(row.updated_at) : null,
              created_at: row.created_at ? String(row.created_at) : null,
              shipping_providers:
                (row.shipping_providers as {
                  id?: string;
                  code?: string;
                  name_en?: string;
                  name_km?: string;
                } | null) ?? null,
            },
            thresholds,
            permCtx,
            nowMs,
          });
          if (item) {
            items.push(item);
          }
        }

        // 3. Evaluate unconsumed AI extractions with barcode mismatch
        for (const ext of (extractionsRes.data ?? []) as Array<Record<string, unknown>>) {
          const mismatch = hasWaybillBarcodeMismatch({
            awbNumber: ext.awb_number ? String(ext.awb_number) : null,
            barcodeTopAwb: ext.barcode_top_awb ? String(ext.barcode_top_awb) : null,
            barcodeBottomAwb: ext.barcode_bottom_awb ? String(ext.barcode_bottom_awb) : null,
            tripleCheckPassed: Boolean(ext.triple_check_passed),
          });
          if (!mismatch) continue;

          const spId = ext.shipping_provider_id ? String(ext.shipping_provider_id) : null;
          const sp = spId ? providerMap.get(spId) ?? null : null;
          const refDate = ext.created_at ? String(ext.created_at) : null;
          const age = computeExceptionAgeDays(refDate, nowMs);
          const draft =
            ext.extracted_draft && typeof ext.extracted_draft === 'object'
              ? (ext.extracted_draft as Record<string, unknown>)
              : null;
          const amountKhr = Math.max(
            0,
            Math.round(Number(draft?.codAmountKhr ?? ext.cod_amount_khr ?? 0)),
          );
          const rawCodUsd = Number(draft?.codAmountUsd ?? ext.cod_amount_usd ?? 0);
          const amountUsd =
            Number.isFinite(rawCodUsd) && rawCodUsd > 0
              ? roundUsd(rawCodUsd)
              : amountKhr > 0 && storeSettings.fxRateUsdToKhr > 0
                ? roundUsd(amountKhr / storeSettings.fxRateUsdToKhr)
                : 0;
          const recipientName =
            (typeof draft?.recipientNameWaybill === 'string' && draft.recipientNameWaybill.trim()) ||
            (typeof draft?.recipientName === 'string' && draft.recipientName.trim()) ||
            (typeof ext.recipient_name === 'string' && ext.recipient_name.trim()) ||
            null;
          const derived = deriveCourierDisplayStatus({
            reviewStatus: 'NEEDS_RESCAN',
            saleId: null,
            codAmountKhr: amountKhr,
          });
          const meta = COURIER_EXCEPTION_REASON_META.BARCODE_MISMATCH;

          items.push({
            id: `extraction:${String(ext.id)}:BARCODE_MISMATCH`,
            sourceType: 'EXTRACTION',
            reasonCode: 'BARCODE_MISMATCH',
            reasonLabelEn: meta.labelEn,
            reasonLabelKm: meta.labelKm,
            reasonBadgeClass: meta.badgeClass,
            displayStatus: derived.status,
            displayLabelEn: derived.labelEn,
            displayLabelKm: derived.labelKm,
            displayBadgeClass: derived.badgeClass,
            ageDays: age.ageDays,
            referenceDate: age.referenceIso,
            amountKhr,
            amountUsd,
            shippingProviderId: spId,
            providerCode: sp?.code ?? null,
            providerNameEn: sp?.nameEn ?? null,
            providerNameKm: sp?.nameKm ?? null,
            shipmentId: null,
            saleId: null,
            extractionId: String(ext.id),
            awbNumber: ext.awb_number ? String(ext.awb_number) : null,
            invoiceNumber: null,
            recipientName,
            reviewStatus: 'NEEDS_RESCAN',
            reconciliationStatus: null,
            saleDeliveryStatus: null,
            shipment: null,
            nextAction: buildExceptionNextAction('BARCODE_MISMATCH', permCtx, {
              saleSellerId: ext.created_by ? String(ext.created_by) : null,
              hasShipment: false,
            }),
          });
        }

        // 4. Evaluate Duplicate AWB attempts from audit_logs
        const dupAuditRows = ((duplicateAuditRes.data ?? []) as Array<Record<string, unknown>>).filter(
          (row) => {
            const meta = row.metadata as Record<string, unknown> | null | undefined;
            if (!meta || meta.event !== 'COURIER_DUPLICATE_AWB_ATTEMPT') return false;
            if (providerFilter && String(meta.shippingProviderId ?? '') !== providerFilter) {
              return false;
            }
            return true;
          },
        );

        const missingExistingShipmentIds = Array.from(
          new Set(
            dupAuditRows
              .map((row) => {
                const meta = row.metadata as Record<string, unknown>;
                const id = meta.existingShipmentId
                  ? String(meta.existingShipmentId)
                  : row.record_id
                    ? String(row.record_id)
                    : '';
                return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
                  ? id
                  : '';
              })
              .filter((id) => id.length > 0 && !openShipmentById.has(id)),
          ),
        );

        const extraShipmentsById = new Map<string, CourierShipmentRecord>();
        if (missingExistingShipmentIds.length > 0) {
          const { data: extraRows } = await adminClient
            .from('courier_shipments')
            .select(EXCEPTION_SHIPMENT_SELECT)
            .in('id', missingExistingShipmentIds);
          for (const row of (extraRows ?? []) as Array<Record<string, unknown>>) {
            const mapped = mapCourierShipmentRow(row);
            extraShipmentsById.set(mapped.id, mapped);
          }
        }

        const seenDupKeys = new Set<string>();
        for (const row of dupAuditRows) {
          const meta = row.metadata as Record<string, unknown>;
          const awbNumber = meta.awbNumber ? String(meta.awbNumber) : null;
          const spId = meta.shippingProviderId ? String(meta.shippingProviderId) : null;
          const dupKey = `${spId ?? ''}:${awbNumber ?? String(row.id)}`;
          if (seenDupKeys.has(dupKey)) continue;
          seenDupKeys.add(dupKey);

          const existingId = meta.existingShipmentId ? String(meta.existingShipmentId) : null;
          const existingShipment = existingId
            ? openShipmentById.get(existingId) ?? extraShipmentsById.get(existingId) ?? null
            : null;
          if (existingShipment && existingShipment.reviewStatus === 'REJECTED') {
            continue;
          }

          const sp = spId ? providerMap.get(spId) ?? null : null;
          const refDate = row.created_at ? String(row.created_at) : null;
          const age = computeExceptionAgeDays(refDate, nowMs);
          const amountKhr = existingShipment
            ? Math.max(0, Math.round(Number(existingShipment.codAmountKhr ?? 0)))
            : Math.max(0, Math.round(Number(meta.attemptedCodAmountKhr ?? 0)));
          const fxRate =
            existingShipment && Number(existingShipment.retailproFxRateSnapshot ?? 0) > 0
              ? Number(existingShipment.retailproFxRateSnapshot)
              : storeSettings.fxRateUsdToKhr || 4100;
          const amountUsd =
            existingShipment && Number(existingShipment.codAmountUsd ?? 0) > 0
              ? roundUsd(Number(existingShipment.codAmountUsd))
              : amountKhr > 0 && fxRate > 0
                ? roundUsd(amountKhr / fxRate)
                : 0;
          const reasonMeta = COURIER_EXCEPTION_REASON_META.DUPLICATE_AWB_ATTEMPT;
          const derived = existingShipment
            ? deriveCourierDisplayStatus({
                deliveryStatus: existingShipment.saleDeliveryStatus ?? null,
                reviewStatus: existingShipment.reviewStatus,
                reconciliationStatus: existingShipment.reconciliationStatus,
                saleStatus: existingShipment.saleStatus ?? null,
                saleId: existingShipment.saleId ?? null,
                codAmountKhr: existingShipment.codAmountKhr,
              })
            : deriveCourierDisplayStatus({
                reviewStatus: 'NEEDS_RESCAN',
                codAmountKhr: amountKhr,
              });

          items.push({
            id: `audit:${String(row.id)}:DUPLICATE_AWB_ATTEMPT`,
            sourceType: 'AUDIT_LOG',
            reasonCode: 'DUPLICATE_AWB_ATTEMPT',
            reasonLabelEn: reasonMeta.labelEn,
            reasonLabelKm: reasonMeta.labelKm,
            reasonBadgeClass: reasonMeta.badgeClass,
            displayStatus: derived.status,
            displayLabelEn: derived.labelEn,
            displayLabelKm: derived.labelKm,
            displayBadgeClass: derived.badgeClass,
            ageDays: age.ageDays,
            referenceDate: age.referenceIso,
            amountKhr,
            amountUsd,
            shippingProviderId: spId ?? existingShipment?.shippingProviderId ?? null,
            providerCode: existingShipment?.providerCode ?? sp?.code ?? null,
            providerNameEn: existingShipment?.providerNameEn ?? sp?.nameEn ?? null,
            providerNameKm: existingShipment?.providerNameKm ?? sp?.nameKm ?? null,
            shipmentId: existingShipment?.id ?? existingId,
            saleId:
              existingShipment?.saleId ?? (meta.attemptedSaleId ? String(meta.attemptedSaleId) : null),
            extractionId: null,
            awbNumber: awbNumber ?? existingShipment?.awbNumber ?? null,
            invoiceNumber: existingShipment?.invoiceNumber ?? null,
            recipientName: existingShipment?.recipientNameWaybill ?? null,
            reviewStatus: existingShipment?.reviewStatus ?? null,
            reconciliationStatus: existingShipment?.reconciliationStatus ?? null,
            saleDeliveryStatus: existingShipment?.saleDeliveryStatus ?? null,
            shipment: existingShipment,
            nextAction: buildExceptionNextAction('DUPLICATE_AWB_ATTEMPT', permCtx, {
              hasShipment: Boolean(existingShipment),
            }),
          });
        }

        const searchLower = filters.search?.trim().toLowerCase() || '';
        const searchFiltered = searchLower
          ? items.filter((it) =>
              [
                it.awbNumber,
                it.invoiceNumber,
                it.recipientName,
                it.providerCode,
                it.providerNameEn,
                it.providerNameKm,
              ]
                .filter(Boolean)
                .some((val) => String(val).toLowerCase().includes(searchLower)),
            )
          : items;

        const summary = createEmptySummary();
        for (const it of searchFiltered) {
          summary.totalExceptions += 1;
          summary.byReason[it.reasonCode] = (summary.byReason[it.reasonCode] ?? 0) + 1;
        }

        const reasonFiltered =
          filters.reason === 'ALL'
            ? searchFiltered
            : searchFiltered.filter((it) => it.reasonCode === filters.reason);

        const sorted = [...reasonFiltered].sort((a, b) => {
          const ageDelta =
            filters.sortDir === 'asc' ? a.ageDays - b.ageDays : b.ageDays - a.ageDays;
          if (ageDelta !== 0) return ageDelta;
          const dateDelta =
            filters.sortDir === 'asc'
              ? a.referenceDate.localeCompare(b.referenceDate)
              : b.referenceDate.localeCompare(a.referenceDate);
          if (dateDelta !== 0) return dateDelta;
          return a.id.localeCompare(b.id);
        });

        const totalCount = sorted.length;
        const totalPages = Math.max(1, Math.ceil(totalCount / filters.pageSize));
        const offset = (filters.page - 1) * filters.pageSize;
        const pagedItems = sorted.slice(offset, offset + filters.pageSize);

        res.json({
          ok: true,
          schemaPending: false,
          courierPayoutReconciliationEnabled: storeSettings.courierPayoutReconciliationEnabled,
          thresholds,
          items: pagedItems,
          totalCount,
          page: filters.page,
          pageSize: filters.pageSize,
          totalPages,
          summary,
        });
      } catch (err) {
        next(err);
      }
    },
  );
}
