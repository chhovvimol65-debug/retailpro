import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import {
  canApproveCourierVariance,
  canManageAllCodOrders,
} from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { fetchAllPaginated } from '@/src/lib/supabase/query-helpers';
import { deriveCourierDisplayStatus } from '@/src/lib/utils/courierDisplayStatus';
import {
  computeNetPayoutKhr,
  isValidAwbForProviderPattern,
  normalizeAwbNumber,
  validateWaybillTripleCheck,
} from '@/src/lib/utils/courierShipments';
import { fromUnits4, toUnits4 } from '@/src/lib/utils/currency';
import {
  codParcelsQuerySchema,
  courierShipmentCreateSchema,
  courierShipmentsQuerySchema,
  courierShipmentUpdateSchema,
  parseWithAppError,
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
  CodDeliveryStatus,
  CodParcelFilterStatus,
  CodParcelTrackingItem,
  WaybillReviewStatus,
} from '@/src/types/domain';
import { hasNoWaybillYetBadge, isAllowedCodStatusTransition } from '@/src/lib/utils/posTerminal';
import { PUBLIC_SALE_ITEM_COLUMNS } from './routes-shared';
import {
  assertSaleEligibleForWaybill,
  assertValidWaybillImageFileId,
  createFilteredShipmentsQuery,
  isMissingCourierSchemaError,
  isMissingReceivedAuditColumnError,
  isMissingRecipientFbColumnError,
  isMissingSenderPhoneColumnError,
  mapAttachWaybillRpcError,
  mapCourierShipmentRow,
  matchesDerivedDisplayStatus,
  resolveActiveFeeRuleForProvider,
  resolveShipmentReceiverNames,
  resolveValidatedSaleCodAmountKhr,
  sanitizeShipmentSearchTerm,
  SHIPMENT_SELECT_FIELDS,
  SHIPMENT_SELECT_FIELDS_BASE,
} from './shipments-shared';

export function registerShipmentsCrudRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // 2. List & Filter Courier Shipments (Phase 1 Tracking Report + Phase C Scale)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments',
    requireAuthAndPermission(['pos.access', 'cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const filters = parseWithAppError(courierShipmentsQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();

        const summarySelect =
          'cod_amount_khr, delivery_fee_khr, expected_courier_fee_khr, actual_courier_fee_khr, net_payout_khr, reported_net_paid_khr, courier_fx_rate, retailpro_fx_rate_snapshot, reconciliation_status, review_status, sale_id, payout_batch_id, variance_reason, received_at, sales(status, delivery_status, paid_usd, written_off_at, written_off_usd)';
        const summarySelectBase =
          'cod_amount_khr, delivery_fee_khr, expected_courier_fee_khr, actual_courier_fee_khr, net_payout_khr, reported_net_paid_khr, courier_fx_rate, retailpro_fx_rate_snapshot, reconciliation_status, review_status, sale_id, payout_batch_id, variance_reason, sales(status, delivery_status, paid_usd, written_off_at, written_off_usd)';

        const baseSummaryQuery = createFilteredShipmentsQuery(
          adminClient,
          summarySelect,
          { ...filters, displayStatus: undefined },
        );

        const computeSummaryFromRows = (
          aggRows: Array<Record<string, unknown>>,
          overrideNeedsAttentionCount?: number,
        ) => {
          const summary = {
            totalShipments: 0,
            codShipments: 0,
            nonCodShipments: 0,
            totalDeliveryFeeKhr: 0,
            totalCodKhr: 0,
            totalCourierFeeKhr: 0,
            totalNetPayoutKhr: 0,
            needsAttentionCount: 0,
            inTransitCount: 0,
            deliveredUnpaidCount: 0,
            deliveredUnpaidCodKhr: 0,
            receivedCount: 0,
            paidCount: 0,
            paidNetKhr: 0,
          };
          for (const row of aggRows) {
            const cod = Number(row.cod_amount_khr ?? 0);
            const deliv = Number(row.delivery_fee_khr ?? 0);
            const fee = Number(row.actual_courier_fee_khr ?? row.expected_courier_fee_khr ?? 0);
            let net = computeNetPayoutKhr(cod, fee);
            const saleRel = row.sales as
              | {
                  status?: string | null;
                  delivery_status?: string | null;
                  paid_usd?: number | string | null;
                  written_off_at?: string | null;
                  written_off_usd?: number | string | null;
                }
              | null
              | undefined;
            const writtenOffUsd = Math.max(0, Number(saleRel?.written_off_usd ?? 0));
            const hasWriteOff = writtenOffUsd > 0.005 || Boolean(saleRel?.written_off_at);
            if (hasWriteOff) {
              const fx =
                Number(row.courier_fx_rate ?? 0) > 0
                  ? Number(row.courier_fx_rate)
                  : Number(row.retailpro_fx_rate_snapshot ?? 0) > 0
                    ? Number(row.retailpro_fx_rate_snapshot)
                    : 4100;
              if (
                saleRel?.paid_usd !== null &&
                saleRel?.paid_usd !== undefined &&
                Number(saleRel.paid_usd) <= 0.005 &&
                Number(row.reported_net_paid_khr ?? 0) <= 0
              ) {
                net = 0;
              } else if (writtenOffUsd > 0.005) {
                net = Math.max(0, Math.round(net) - Math.round(writtenOffUsd * fx));
              } else if (row.reported_net_paid_khr !== null && row.reported_net_paid_khr !== undefined) {
                net = Math.max(0, Math.round(Number(row.reported_net_paid_khr)));
              } else {
                net = 0;
              }
            }
            const derived = deriveCourierDisplayStatus({
              deliveryStatus: saleRel?.delivery_status ?? null,
              reviewStatus: (row.review_status as string | null) ?? null,
              reconciliationStatus: (row.reconciliation_status as string | null) ?? null,
              saleStatus: saleRel?.status ?? null,
              saleId: (row.sale_id as string | null) ?? null,
              codAmountKhr: cod,
              varianceReason: (row.variance_reason as string | null) ?? null,
              receivedAt: (row.received_at as string | null) ?? null,
            });
            summary.totalShipments += 1;
            if (cod > 0) summary.codShipments += 1;
            else summary.nonCodShipments += 1;
            summary.totalDeliveryFeeKhr += Math.round(deliv);
            summary.totalCodKhr += Math.round(cod);
            summary.totalCourierFeeKhr += Math.round(fee);
            summary.totalNetPayoutKhr += Math.round(net);
            if (derived.status === 'IN_TRANSIT' || derived.status === 'WAITING_DISPATCH') {
              summary.inTransitCount += 1;
            } else if (derived.status === 'DELIVERED_AWAITING_PAYOUT') {
              summary.deliveredUnpaidCount += 1;
              summary.deliveredUnpaidCodKhr += Math.round(cod);
            } else if (derived.status === 'RECEIVED') {
              summary.receivedCount += 1;
            } else if (derived.status === 'PAID') {
              summary.paidCount += 1;
              summary.paidNetKhr += Math.round(net);
            }
            if (overrideNeedsAttentionCount === undefined) {
              if (derived.status === 'NEEDS_ATTENTION') {
                summary.needsAttentionCount += 1;
              }
            }
          }
          if (overrideNeedsAttentionCount !== undefined) {
            summary.needsAttentionCount = overrideNeedsAttentionCount;
          }
          return summary;
        };

        const offset = (filters.page - 1) * filters.pageSize;

        if (filters.displayStatus !== 'ALL') {
          let schemaPendingHit = false;
          let includeSenderPhoneSearch = true;
          let includeRecipientFbSearch = true;
          let shipmentSelect = SHIPMENT_SELECT_FIELDS;
          const matchedRawRows = await fetchAllPaginated<Record<string, unknown>>(
            async (from, to) => {
              let result = await createFilteredShipmentsQuery(
                adminClient,
                shipmentSelect,
                filters,
                { includeSenderPhoneSearch, includeRecipientFbSearch },
              )
                .order('ship_date', { ascending: false })
                .order('created_at', { ascending: false })
                .range(from, to);

              if (
                result.error &&
                (isMissingSenderPhoneColumnError(result.error) ||
                  isMissingRecipientFbColumnError(result.error))
              ) {
                if (isMissingSenderPhoneColumnError(result.error)) {
                  includeSenderPhoneSearch = false;
                }
                if (isMissingRecipientFbColumnError(result.error)) {
                  includeRecipientFbSearch = false;
                  shipmentSelect = SHIPMENT_SELECT_FIELDS_BASE;
                }
                result = await createFilteredShipmentsQuery(
                  adminClient,
                  shipmentSelect,
                  filters,
                  { includeSenderPhoneSearch, includeRecipientFbSearch },
                )
                  .order('ship_date', { ascending: false })
                  .order('created_at', { ascending: false })
                  .range(from, to);
              }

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
          );

          if (schemaPendingHit) {
            res.json({
              ok: true,
              schemaPending: true,
              shipments: [],
              totalCount: 0,
              page: filters.page,
              pageSize: filters.pageSize,
              summary: {
                totalShipments: 0,
                codShipments: 0,
                nonCodShipments: 0,
                totalDeliveryFeeKhr: 0,
                totalCodKhr: 0,
                totalCourierFeeKhr: 0,
                totalNetPayoutKhr: 0,
                needsAttentionCount: 0,
              },
            });
            return;
          }

          let { data: baseSummaryRows, error: baseSumErr } = await baseSummaryQuery.limit(5000);
          if (baseSumErr && isMissingReceivedAuditColumnError(baseSumErr)) {
            const retryBaseSum = await createFilteredShipmentsQuery(
              adminClient,
              summarySelectBase,
              { ...filters, displayStatus: undefined },
            ).limit(5000);
            baseSummaryRows = retryBaseSum.data;
            baseSumErr = retryBaseSum.error;
          }
          if (baseSumErr && !isMissingCourierSchemaError(baseSumErr)) {
            throw mapPostgresError(baseSumErr);
          }
          const baseSummaryRowsTyped = (baseSummaryRows ?? []) as unknown as Array<
            Record<string, unknown>
          >;
          const baseStageSummary = computeSummaryFromRows(baseSummaryRowsTyped);

          const derivedFiltered = matchedRawRows.filter((row) =>
            matchesDerivedDisplayStatus(row, filters.displayStatus),
          );
          const pageRows = derivedFiltered.slice(offset, offset + filters.pageSize);
          const receiverNames = await resolveShipmentReceiverNames(adminClient, pageRows);
          const shipments = pageRows.map((row) => mapCourierShipmentRow(row, receiverNames));
          const summary = {
            ...computeSummaryFromRows(derivedFiltered, baseStageSummary.needsAttentionCount),
            inTransitCount: baseStageSummary.inTransitCount,
            deliveredUnpaidCount: baseStageSummary.deliveredUnpaidCount,
            deliveredUnpaidCodKhr: baseStageSummary.deliveredUnpaidCodKhr,
            receivedCount: baseStageSummary.receivedCount,
            paidCount: baseStageSummary.paidCount,
            paidNetKhr: baseStageSummary.paidNetKhr,
          };

          res.json({
            ok: true,
            shipments,
            totalCount: derivedFiltered.length,
            page: filters.page,
            pageSize: filters.pageSize,
            summary,
          });
          return;
        }

        const dataQuery = createFilteredShipmentsQuery(
          adminClient,
          SHIPMENT_SELECT_FIELDS,
          filters,
          { countExact: true, includeSenderPhoneSearch: true, includeRecipientFbSearch: true },
        );

        let [{ data, count, error }, { data: summaryRows, error: sumErr }] = await Promise.all([
          dataQuery
            .order('ship_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(offset, offset + filters.pageSize - 1),
          baseSummaryQuery.limit(5000),
        ]);

        if (
          (error &&
            (isMissingSenderPhoneColumnError(error) ||
              isMissingRecipientFbColumnError(error))) ||
          (sumErr &&
            (isMissingSenderPhoneColumnError(sumErr) ||
              isMissingRecipientFbColumnError(sumErr)))
        ) {
          const dropSenderPhone =
            isMissingSenderPhoneColumnError(error) || isMissingSenderPhoneColumnError(sumErr);
          const dropRecipientFb =
            isMissingRecipientFbColumnError(error) || isMissingRecipientFbColumnError(sumErr);
          const fallbackDataQ = createFilteredShipmentsQuery(
            adminClient,
            dropRecipientFb ? SHIPMENT_SELECT_FIELDS_BASE : SHIPMENT_SELECT_FIELDS,
            filters,
            {
              countExact: true,
              includeSenderPhoneSearch: !dropSenderPhone,
              includeRecipientFbSearch: !dropRecipientFb,
            },
          );
          const fallbackSumQ = createFilteredShipmentsQuery(
            adminClient,
            summarySelect,
            { ...filters, displayStatus: undefined },
            {
              includeSenderPhoneSearch: !dropSenderPhone,
              includeRecipientFbSearch: !dropRecipientFb,
            },
          );
          [{ data, count, error }, { data: summaryRows, error: sumErr }] = await Promise.all([
            fallbackDataQ
              .order('ship_date', { ascending: false })
              .order('created_at', { ascending: false })
              .range(offset, offset + filters.pageSize - 1),
            fallbackSumQ.limit(5000),
          ]);
        }

        if (sumErr && isMissingReceivedAuditColumnError(sumErr)) {
          const retrySumQ = createFilteredShipmentsQuery(
            adminClient,
            summarySelectBase,
            { ...filters, displayStatus: undefined },
          );
          const retryRes = await retrySumQ.limit(5000);
          summaryRows = retryRes.data as typeof summaryRows;
          sumErr = retryRes.error;
        }

        if (error) {
          if (isMissingCourierSchemaError(error)) {
            res.json({
              ok: true,
              schemaPending: true,
              shipments: [],
              totalCount: 0,
              page: filters.page,
              pageSize: filters.pageSize,
              summary: {
                totalShipments: 0,
                codShipments: 0,
                nonCodShipments: 0,
                totalDeliveryFeeKhr: 0,
                totalCodKhr: 0,
                totalCourierFeeKhr: 0,
                totalNetPayoutKhr: 0,
                needsAttentionCount: 0,
              },
            });
            return;
          }
          throw mapPostgresError(error);
        }
        if (sumErr && !isMissingCourierSchemaError(sumErr)) {
          throw mapPostgresError(sumErr);
        }

        const typedDataRows = (data ?? []) as unknown as Array<Record<string, unknown>>;
        const receiverNames = await resolveShipmentReceiverNames(adminClient, typedDataRows);
        const shipments = typedDataRows.map((row) => mapCourierShipmentRow(row, receiverNames));

        const aggRows = (summaryRows ?? []) as unknown as Array<Record<string, unknown>>;
        const summary = computeSummaryFromRows(aggRows);

        res.json({
          ok: true,
          shipments,
          totalCount: count ?? shipments.length,
          page: filters.page,
          pageSize: filters.pageSize,
          summary,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 2b. Unified Everyday COD Parcel Tracking Screen
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/cod-parcels',
    requireAuthAndPermission(['pos.access', 'cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const filters = parseWithAppError(codParcelsQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();
        const storeSettings = await getActiveStoreSettings();
        const nowMs = Date.now();
        const noWaybillOverdueHours = storeSettings.codNoWaybillOverdueHours ?? 24;
        const inTransitOverdueHours = (storeSettings.codInTransitOverdueDays ?? 7) * 24;
        const deliveredUnpaidOverdueHours =
          (storeSettings.codDeliveredUnpaidOverdueDays ?? 3) * 24;

        const buildParcelShipmentsQuery = (includeFbCol: boolean) => {
          const saleCols = includeFbCol
            ? 'id, invoice_number, seller_id, status, delivery_status, amount_collected_at, paid_usd, outstanding_usd, total_usd, total_khr, fx_rate_snapshot, courier_name, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, recipient_fb_name_snapshot, notes, written_off_at, written_off_usd, failed_at, created_at, updated_at'
            : 'id, invoice_number, seller_id, status, delivery_status, amount_collected_at, paid_usd, outstanding_usd, total_usd, total_khr, fx_rate_snapshot, courier_name, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, notes, written_off_at, written_off_usd, failed_at, created_at, updated_at';
          let q = adminClient
            .from('courier_shipments')
            .select(`*, shipping_providers(id, code, name_en, name_km), sales(${saleCols})`)
            .neq('review_status', 'REJECTED')
            .order('created_at', { ascending: false })
            .limit(500);
          if (filters.shippingProviderId) {
            q = q.eq('shipping_provider_id', filters.shippingProviderId);
          }
          return q;
        };

        const buildOpenCodSalesQuery = (applyArchiveFilter: boolean, includeFbCol = true) => {
          const selectCols = includeFbCol
            ? 'id, invoice_number, seller_id, status, delivery_status, shipping_provider_id, courier_name, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, recipient_fb_name_snapshot, notes, total_usd, total_khr, paid_usd, outstanding_usd, fx_rate_snapshot, failed_at, created_at, updated_at, shipping_providers(id, code, name_en, name_km)'
            : 'id, invoice_number, seller_id, status, delivery_status, shipping_provider_id, courier_name, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, notes, total_usd, total_khr, paid_usd, outstanding_usd, fx_rate_snapshot, failed_at, created_at, updated_at, shipping_providers(id, code, name_en, name_km)';
          let q = adminClient
            .from('sales')
            .select(selectCols as '*')
            .eq('status', 'COD')
            .order('created_at', { ascending: false })
            .limit(500);
          if (applyArchiveFilter) {
            q = q.is('archived_at', null);
          }
          if (filters.shippingProviderId) {
            q = q.eq('shipping_provider_id', filters.shippingProviderId);
          }
          return q;
        };

        const [initialShipRes, initialSalesRes] = await Promise.all([
          buildParcelShipmentsQuery(true),
          buildOpenCodSalesQuery(true, true),
        ]);

        let shipRes = initialShipRes;
        if (shipRes.error && isMissingRecipientFbColumnError(shipRes.error)) {
          shipRes = (await buildParcelShipmentsQuery(false)) as typeof initialShipRes;
        }

        let schemaPending = false;
        let rawShipmentRows: Array<Record<string, unknown>> = [];
        if (shipRes.error) {
          if (isMissingCourierSchemaError(shipRes.error)) {
            schemaPending = true;
          } else {
            throw mapPostgresError(shipRes.error);
          }
        } else {
          rawShipmentRows = (shipRes.data ?? []) as unknown as Array<Record<string, unknown>>;
        }

        let salesRows = initialSalesRes.data;
        let salesErr = initialSalesRes.error;
        if (salesErr && isMissingRecipientFbColumnError(salesErr)) {
          const fbFallbackSales = await buildOpenCodSalesQuery(true, false);
          salesRows = fbFallbackSales.data;
          salesErr = fbFallbackSales.error;
        }
        if (
          salesErr &&
          (salesErr.code === '42703' ||
            salesErr.code === 'PGRST204' ||
            salesErr.message?.includes('archived_at'))
        ) {
          const fallbackSales = await buildOpenCodSalesQuery(false, false);
          salesRows = fallbackSales.data;
          salesErr = fallbackSales.error;
        }
        if (salesErr) throw mapPostgresError(salesErr);

        const receiverNames = await resolveShipmentReceiverNames(adminClient, rawShipmentRows);
        const items: CodParcelTrackingItem[] = [];
        const shippedSaleIds = new Set<string>();

        for (const rawRow of rawShipmentRows) {
          const shipment = mapCourierShipmentRow(rawRow, receiverNames);
          if (shipment.saleId) {
            shippedSaleIds.add(shipment.saleId);
          }
          if (shipment.saleStatus === 'VOIDED' || shipment.saleStatus === 'VOID_PENDING') {
            continue;
          }

          const saleRel = rawRow.sales as
            | {
                seller_id?: string | null;
                failed_at?: string | null;
                created_at?: string | null;
                updated_at?: string | null;
                total_khr?: number | string | null;
                notes?: string | null;
              }
            | null
            | undefined;

          const derived = deriveCourierDisplayStatus({
            deliveryStatus: shipment.saleDeliveryStatus ?? null,
            reviewStatus: shipment.reviewStatus,
            reconciliationStatus: shipment.reconciliationStatus,
            saleStatus: shipment.saleStatus ?? null,
            saleId: shipment.saleId ?? null,
            codAmountKhr: shipment.codAmountKhr,
            varianceReason: shipment.varianceReason ?? null,
            receivedAt: shipment.receivedAt ?? null,
          });

          const delivery = shipment.saleDeliveryStatus ?? null;
          const refTs =
            delivery === 'FAILED'
              ? saleRel?.failed_at || saleRel?.updated_at || saleRel?.created_at || shipment.createdAt
              : saleRel?.updated_at || saleRel?.created_at || shipment.createdAt;
          const refMs = refTs ? Date.parse(refTs) : Number.NaN;
          const elapsedHours = Number.isFinite(refMs)
            ? Math.max(0, Math.floor((nowMs - refMs) / 3_600_000))
            : 0;

          let isOverdue = false;
          if (delivery === 'IN_TRANSIT' || delivery === 'FAILED') {
            isOverdue = elapsedHours >= inTransitOverdueHours;
          } else if (derived.status === 'DELIVERED_AWAITING_PAYOUT') {
            isOverdue = elapsedHours >= deliveredUnpaidOverdueHours;
          } else if (delivery === 'PENDING_DISPATCH') {
            isOverdue = elapsedHours >= noWaybillOverdueHours;
          }

          const codAmountKhr = Math.round(
            Number(
              shipment.codAmountKhr > 0
                ? shipment.codAmountKhr
                : saleRel?.total_khr ?? 0,
            ),
          );
          const codAmountUsd = Number(
            shipment.codAmountUsd ??
              shipment.saleOutstandingUsd ??
              shipment.saleTotalUsd ??
              0,
          );

          items.push({
            rowKey: `shipment:${shipment.id}`,
            saleId: shipment.saleId,
            shipmentId: shipment.id,
            invoiceNumber: shipment.invoiceNumber ?? null,
            awbNumber: shipment.awbNumber,
            hasWaybill: true,
            noWaybillYet: false,
            isOverdue,
            overdueHours: elapsedHours,
            shippingProviderId: shipment.shippingProviderId,
            providerCode: shipment.providerCode ?? null,
            providerNameEn: shipment.providerNameEn ?? null,
            providerNameKm: shipment.providerNameKm ?? null,
            courierName: shipment.providerNameEn ?? shipment.saleCourierName ?? null,
            recipientName: shipment.recipientNameWaybill ?? shipment.saleCustomerName ?? null,
            recipientPhone: shipment.recipientPhoneWaybill ?? shipment.saleCustomerPhone ?? null,
            recipientAddress:
              shipment.recipientAddressWaybill ?? shipment.saleCustomerAddress ?? null,
            recipientFbName:
              shipment.recipientFbName ?? shipment.saleRecipientFbName ?? null,
            codAmountKhr,
            codAmountUsd,
            deliveryFeeKhr: shipment.deliveryFeeKhr ?? 0,
            saleTotalUsd: Number(shipment.saleTotalUsd ?? 0),
            saleTotalKhr: Math.round(Number(saleRel?.total_khr ?? 0)),
            saleNotes: saleRel?.notes ? String(saleRel.notes) : null,
            saleStatus: shipment.saleStatus ?? null,
            saleDeliveryStatus: shipment.saleDeliveryStatus ?? null,
            saleSellerId: saleRel?.seller_id ? String(saleRel.seller_id) : null,
            salePaidUsd: Number(shipment.salePaidUsd ?? 0),
            saleOutstandingUsd: Number(shipment.saleOutstandingUsd ?? 0),
            displayStatus: derived.status,
            displayLabelEn: derived.labelEn,
            displayLabelKm: derived.labelKm,
            displayBadgeClass: derived.badgeClass,
            receivedAt: shipment.receivedAt ?? null,
            receivedBy: shipment.receivedBy ?? null,
            receivedByName: shipment.receivedByName ?? null,
            receivedNote: shipment.receivedNote ?? null,
            waybillImageFileId: shipment.waybillImageFileId ?? null,
            createdAt: saleRel?.created_at ? String(saleRel.created_at) : shipment.createdAt,
            shipDate: shipment.shipDate,
            shipment,
          });
        }

        for (const rawSale of (salesRows ?? []) as unknown as Array<Record<string, unknown>>) {
          const saleId = String(rawSale.id);
          if (shippedSaleIds.has(saleId)) continue;

          const saleStatus = String(rawSale.status ?? '');
          const deliveryStatus = (rawSale.delivery_status as CodDeliveryStatus | null) ?? null;
          const sp = rawSale.shipping_providers as
            | { id?: string; code?: string; name_en?: string; name_km?: string }
            | null
            | undefined;

          const noWaybillYet = hasNoWaybillYetBadge({
            status: saleStatus,
            delivery_status: deliveryStatus,
            active_waybill: null,
          });

          const derived = deriveCourierDisplayStatus({
            deliveryStatus,
            reviewStatus: 'APPROVED',
            reconciliationStatus: 'UNRECONCILED',
            saleStatus,
            saleId,
            codAmountKhr: Math.round(Number(rawSale.total_khr ?? 0)),
          });

          const refTs =
            deliveryStatus === 'FAILED'
              ? (rawSale.failed_at as string | null) ||
                (rawSale.updated_at as string | null) ||
                (rawSale.created_at as string | null)
              : (rawSale.created_at as string | null);
          const refMs = refTs ? Date.parse(refTs) : Number.NaN;
          const elapsedHours = Number.isFinite(refMs)
            ? Math.max(0, Math.floor((nowMs - refMs) / 3_600_000))
            : 0;

          const isOverdue = noWaybillYet
            ? elapsedHours >= noWaybillOverdueHours
            : (deliveryStatus === 'IN_TRANSIT' || deliveryStatus === 'FAILED') &&
              elapsedHours >= inTransitOverdueHours;

          items.push({
            rowKey: `sale:${saleId}`,
            saleId,
            shipmentId: null,
            invoiceNumber: rawSale.invoice_number ? String(rawSale.invoice_number) : null,
            awbNumber: null,
            hasWaybill: false,
            noWaybillYet,
            isOverdue,
            overdueHours: elapsedHours,
            shippingProviderId: rawSale.shipping_provider_id
              ? String(rawSale.shipping_provider_id)
              : null,
            providerCode: sp?.code ?? null,
            providerNameEn: sp?.name_en ?? null,
            providerNameKm: sp?.name_km ?? null,
            courierName:
              sp?.name_en ?? (rawSale.courier_name ? String(rawSale.courier_name) : null),
            recipientName: rawSale.customer_name_snapshot
              ? String(rawSale.customer_name_snapshot)
              : null,
            recipientPhone: rawSale.customer_phone_snapshot
              ? String(rawSale.customer_phone_snapshot)
              : null,
            recipientAddress: rawSale.customer_address_snapshot
              ? String(rawSale.customer_address_snapshot)
              : null,
            recipientFbName: rawSale.recipient_fb_name_snapshot
              ? String(rawSale.recipient_fb_name_snapshot)
              : null,
            codAmountKhr: Math.round(Number(rawSale.total_khr ?? 0)),
            codAmountUsd: Number(rawSale.outstanding_usd ?? rawSale.total_usd ?? 0),
            deliveryFeeKhr: 0,
            saleTotalUsd: Number(rawSale.total_usd ?? 0),
            saleTotalKhr: Math.round(Number(rawSale.total_khr ?? 0)),
            saleNotes: rawSale.notes ? String(rawSale.notes) : null,
            saleStatus,
            saleDeliveryStatus: deliveryStatus,
            saleSellerId: rawSale.seller_id ? String(rawSale.seller_id) : null,
            salePaidUsd: Number(rawSale.paid_usd ?? 0),
            saleOutstandingUsd: Number(rawSale.outstanding_usd ?? 0),
            displayStatus: derived.status,
            displayLabelEn: derived.labelEn,
            displayLabelKm: derived.labelKm,
            displayBadgeClass: derived.badgeClass,
            waybillImageFileId: null,
            createdAt: String(rawSale.created_at ?? ''),
            shipDate: null,
            shipment: null,
          });
        }

        const searchTerm = filters.search ? sanitizeShipmentSearchTerm(filters.search).toLowerCase() : '';
        const searchedItems = searchTerm
          ? items.filter((item) => {
              const fields = [
                item.awbNumber,
                item.invoiceNumber,
                item.recipientName,
                item.recipientPhone,
                item.recipientFbName,
                item.recipientAddress,
                item.courierName,
                item.providerCode,
              ];
              return fields.some((val) => Boolean(val && val.toLowerCase().includes(searchTerm)));
            })
          : items;

        searchedItems.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

        const matchesParcelFilter = (
          item: CodParcelTrackingItem,
          filter: CodParcelFilterStatus,
        ): boolean => {
          switch (filter) {
            case 'ALL':
              return true;
            case 'NO_WAYBILL':
              return item.noWaybillYet;
            case 'WAITING_DISPATCH':
              return (
                !item.noWaybillYet &&
                (item.displayStatus === 'WAITING_DISPATCH' ||
                  item.saleDeliveryStatus === 'PENDING_DISPATCH')
              );
            case 'IN_TRANSIT':
              return (
                item.displayStatus === 'IN_TRANSIT' ||
                item.displayStatus === 'DELIVERED_AWAITING_PAYOUT' ||
                item.saleDeliveryStatus === 'IN_TRANSIT' ||
                item.saleDeliveryStatus === 'DELIVERED'
              );
            case 'RECEIVED':
              return (
                item.displayStatus === 'RECEIVED' ||
                item.displayStatus === 'PAID' ||
                item.saleDeliveryStatus === 'COLLECTED'
              );
            case 'FAILED_RETURNED':
              return (
                item.displayStatus === 'FAILED_RETURNED' ||
                item.saleDeliveryStatus === 'FAILED' ||
                item.saleDeliveryStatus === 'RETURNED'
              );
            case 'OVERDUE':
              return item.isOverdue;
          }
        };

        const summary = {
          totalCount: searchedItems.length,
          noWaybillCount: searchedItems.filter((it) => matchesParcelFilter(it, 'NO_WAYBILL')).length,
          waitingDispatchCount: searchedItems.filter((it) =>
            matchesParcelFilter(it, 'WAITING_DISPATCH'),
          ).length,
          inTransitCount: searchedItems.filter((it) => matchesParcelFilter(it, 'IN_TRANSIT')).length,
          receivedCount: searchedItems.filter((it) => matchesParcelFilter(it, 'RECEIVED')).length,
          failedReturnedCount: searchedItems.filter((it) =>
            matchesParcelFilter(it, 'FAILED_RETURNED'),
          ).length,
          overdueCount: searchedItems.filter((it) => matchesParcelFilter(it, 'OVERDUE')).length,
        };

        const filteredItems = searchedItems.filter((item) =>
          matchesParcelFilter(item, filters.filter),
        );
        const offset = (filters.page - 1) * filters.pageSize;
        const pageParcels = filteredItems.slice(offset, offset + filters.pageSize);

        const pageSaleIds = Array.from(
          new Set(
            pageParcels
              .map((p) => p.saleId)
              .filter((sid): sid is string => typeof sid === 'string' && sid.length > 0),
          ),
        );
        const saleItemsBySaleId = new Map<
          string,
          NonNullable<CodParcelTrackingItem['saleItemsSummary']>
        >();
        if (pageSaleIds.length > 0) {
          try {
            const { data: itemRows, error: itemsErr } = await adminClient
              .from('sale_items')
              .select(PUBLIC_SALE_ITEM_COLUMNS)
              .in('sale_id', pageSaleIds);
            if (!itemsErr && Array.isArray(itemRows)) {
              for (const row of itemRows) {
                const sid = typeof row.sale_id === 'string' ? row.sale_id : '';
                if (!sid) continue;
                const list = saleItemsBySaleId.get(sid) ?? [];
                list.push({
                  id: String(row.id),
                  skuSnapshot: String(row.sku_snapshot ?? ''),
                  productNameEn: String(row.product_name_en_snapshot ?? ''),
                  productNameKm: String(row.product_name_km_snapshot ?? ''),
                  quantityPcs: Number(row.quantity_pcs ?? 0),
                  unitPriceUsd: Number(row.unit_price_usd_snapshot ?? 0),
                  lineTotalUsd: Number(row.line_total_usd ?? 0),
                });
                saleItemsBySaleId.set(sid, list);
              }
            }
          } catch {
            // Non-fatal: sale item summary is an additive display enrichment
          }
        }

        const enrichedPageParcels = pageParcels.map((parcel) => ({
          ...parcel,
          saleItemsSummary: parcel.saleId ? saleItemsBySaleId.get(parcel.saleId) ?? [] : [],
        }));

        res.json({
          ok: true,
          schemaPending,
          settings: {
            codRequireWaybillBeforeDispatch: storeSettings.codRequireWaybillBeforeDispatch,
            codNoWaybillOverdueHours: noWaybillOverdueHours,
            courierPayoutReconciliationEnabled: storeSettings.courierPayoutReconciliationEnabled,
          },
          parcels: enrichedPageParcels,
          totalCount: filteredItems.length,
          page: filters.page,
          pageSize: filters.pageSize,
          summary,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 4. Create / Attach Courier Waybill to a Sale Invoice (or Standalone)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertNoActiveModeALock();
        const body = parseWithAppError(courierShipmentCreateSchema, req.body);
        const tripleCheck = validateWaybillTripleCheck({
          awbNumber: body.awbNumber,
          barcodeTopAwb: body.barcodeTopAwb,
          barcodeBottomAwb: body.barcodeBottomAwb,
        });

        if (!tripleCheck.valid) {
          throw new AppError('WAYBILL_AWB_MISMATCH', {
            details: { awbNumber: [tripleCheck.reason] },
          });
        }

        const adminClient = createServerAdminSupabaseClient();
        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
        const canApproveReview = canApproveCourierVariance(req.auth!.effectivePermissions);
        const saleId = body.saleId?.trim() ? body.saleId.trim() : null;
        if (!saleId) {
          throw new AppError('VALIDATION_FAILED', {
            details: { saleId: ['A linked COD invoice (saleId) is required.'] },
            messages: {
              en: 'A linked COD invoice is required when creating a courier waybill.',
              km: 'ត្រូវតែជ្រើសរើសវិក្កយបត្រ COD ដើម្បីភ្ជាប់ជាមួយប័ណ្ណដឹកជញ្ជូនជានិច្ច។',
            },
          });
        }
        const extractionId = body.source === 'AI' ? body.extractionId?.trim() || null : null;

        if (body.source === 'AI' && !extractionId) {
          throw new AppError('VALIDATION_FAILED', {
            details: {
              extractionId: ['AI waybill creation requires a valid extractionId from /extract-waybill.'],
            },
            messages: {
              en: 'AI waybill creation requires a valid extractionId from photo extraction.',
              km: 'ការបង្កើតប័ណ្ណតាម AI ត្រូវការ extractionId ត្រឹមត្រូវពីការទាញយកទិន្នន័យរូបថត។',
            },
          });
        }

        const [providerRes, storeSettings, feeRule, dupAwbRes, saleRes, dupSaleRes, extractionRes] =
          await Promise.all([
            adminClient
              .from('shipping_providers')
              .select('id, code, name_en, name_km, awb_pattern, is_active')
              .eq('id', body.shippingProviderId)
              .eq('is_active', true)
              .maybeSingle(),
            getActiveStoreSettings(),
            resolveActiveFeeRuleForProvider(body.shippingProviderId),
            adminClient
              .from('courier_shipments')
              .select('id, awb_number')
              .eq('shipping_provider_id', body.shippingProviderId)
              .eq('awb_number', tripleCheck.normalizedAwb)
              .neq('review_status', 'REJECTED')
              .maybeSingle(),
            saleId
              ? adminClient
                  .from('sales')
                  .select(
                    'id, invoice_number, seller_id, status, delivery_status, outstanding_usd, shipping_provider_id, courier_name, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, fx_rate_snapshot',
                  )
                  .eq('id', saleId)
                  .maybeSingle()
              : Promise.resolve({ data: null, error: null }),
            saleId
              ? adminClient
                  .from('courier_shipments')
                  .select('id, awb_number')
                  .eq('sale_id', saleId)
                  .neq('review_status', 'REJECTED')
                  .maybeSingle()
              : Promise.resolve({ data: null, error: null }),
            body.source === 'AI' && extractionId
              ? adminClient
                  .from('courier_waybill_extractions')
                  .select('id, ai_confidence, ai_raw_json, created_by, consumed_shipment_id, expires_at')
                  .eq('id', extractionId)
                  .maybeSingle()
              : Promise.resolve({ data: null, error: null }),
          ]);

        if (providerRes.error) throw mapPostgresError(providerRes.error);
        if (!providerRes.data) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Selected shipping provider is inactive or not found.',
              km: 'ក្រុមហ៊ុនដឹកជញ្ជូនដែលបានជ្រើសមិនសកម្ម ឬរកមិនឃើញទេ។',
            },
          });
        }

        const providerAwbPattern =
          (providerRes.data as { awb_pattern?: string | null }).awb_pattern ?? null;
        if (!isValidAwbForProviderPattern(tripleCheck.normalizedAwb, providerAwbPattern)) {
          throw new AppError('VALIDATION_FAILED', {
            details: {
              awbNumber: [
                `AWB ${tripleCheck.normalizedAwb} does not match required format (${providerAwbPattern}) for ${providerRes.data.code}.`,
              ],
            },
            messages: {
              en: `AWB number ${tripleCheck.normalizedAwb} does not match the configured format (${providerAwbPattern}) for courier ${providerRes.data.code}.`,
              km: `លេខបាកូដ AWB ${tripleCheck.normalizedAwb} មិនត្រឹមត្រូវតាមទម្រង់កំណត់ (${providerAwbPattern}) សម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូន ${providerRes.data.code} ទេ។`,
            },
          });
        }

        let serverAiConfidence: number | null = null;
        let serverAiRawJson: Record<string, unknown> | null = null;
        if (body.source === 'AI') {
          if (extractionRes.error) {
            if (
              extractionRes.error.code === '42P01' ||
              extractionRes.error.code === 'PGRST205' ||
              extractionRes.error.message?.includes('courier_waybill_extractions')
            ) {
              throw new AppError('CONFIG_MISSING', {
                cause: extractionRes.error,
                messages: {
                  en: 'Database migration 0023_courier_waybill_hardening.sql has not been applied yet.',
                  km: 'មិនទាន់បានដំណើរការ SQL Migration 0023_courier_waybill_hardening.sql នៅឡើយទេ។',
                },
              });
            }
            throw mapPostgresError(extractionRes.error);
          }
          if (!extractionRes.data) {
            throw new AppError('NOT_FOUND', {
              messages: {
                en: 'AI extraction record could not be found.',
                km: 'រកមិនឃើញទិន្នន័យទាញចេញដោយ AI (extractionId) ទេ។',
              },
            });
          }
          if (extractionRes.data.consumed_shipment_id) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'This AI extraction record has already been used to create a shipment.',
                km: 'ទិន្នន័យទាញចេញដោយ AI នេះត្រូវបានប្រើរួចហើយ។',
              },
            });
          }
          if (
            extractionRes.data.expires_at &&
            new Date(String(extractionRes.data.expires_at)).getTime() <= Date.now()
          ) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: 'This AI extraction record has expired. Please scan the waybill photo again.',
                km: 'ទិន្នន័យទាញចេញដោយ AI នេះបានផុតកំណត់ហើយ។ សូមស្កេនរូបថតប័ណ្ណឡើងវិញ។',
              },
            });
          }
          if (!canManageAll && String(extractionRes.data.created_by) !== actorId) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'You may only create shipments from your own AI waybill extraction record.',
                km: 'អ្នកអាចប្រើប្រាស់បានតែទិន្នន័យ AI extraction ដែលអ្នកបានស្កេនប៉ុណ្ណោះ។',
              },
            });
          }
          serverAiConfidence = Math.min(
            1,
            Math.max(0, Number(extractionRes.data.ai_confidence ?? 0)),
          );
          serverAiRawJson =
            extractionRes.data.ai_raw_json &&
            typeof extractionRes.data.ai_raw_json === 'object' &&
            !Array.isArray(extractionRes.data.ai_raw_json)
              ? (extractionRes.data.ai_raw_json as Record<string, unknown>)
              : {};
        }

        if (dupAwbRes.error) throw mapPostgresError(dupAwbRes.error);
        if (dupAwbRes.data) {
          await writePhase3Audit({
            actorUserId: actorId,
            action: 'CREATE',
            module: 'sales',
            recordId: String(dupAwbRes.data.id),
            metadata: {
              event: 'COURIER_DUPLICATE_AWB_ATTEMPT',
              awbNumber: tripleCheck.normalizedAwb,
              shippingProviderId: body.shippingProviderId,
              existingShipmentId: String(dupAwbRes.data.id),
              attemptedSaleId: saleId,
              attemptedSource: body.source,
            },
          }).catch(() => undefined);
          throw new AppError('CONFLICT_DUPLICATE', {
            messages: {
              en: `An active waybill with AWB ${tripleCheck.normalizedAwb} already exists for this courier.`,
              km: `លេខបាកូដ AWB ${tripleCheck.normalizedAwb} មានក្នុងប្រព័ន្ធរួចហើយសម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះ។`,
            },
          });
        }

        let linkedSale: Record<string, unknown> | null = null;
        if (saleId) {
          if (saleRes.error) throw mapPostgresError(saleRes.error);
          if (!saleRes.data) {
            throw new AppError('NOT_FOUND', {
              messages: {
                en: 'Target sale invoice could not be found.',
                km: 'រកមិនឃើញវិក្កយបត្រលក់គោលដៅទេ។',
              },
            });
          }
          linkedSale = saleRes.data as Record<string, unknown>;

          const isOwner = Boolean(linkedSale.seller_id && linkedSale.seller_id === actorId);
          if (!isOwner && !canManageAll) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'You may only attach courier waybills to your own sales invoices.',
                km: 'អ្នកអាចភ្ជាប់ប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់ដែលអ្នកបានបង្កើតប៉ុណ្ណោះ។',
              },
            });
          }

          assertSaleEligibleForWaybill(linkedSale);

          if (dupSaleRes.error) throw mapPostgresError(dupSaleRes.error);
          if (dupSaleRes.data) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'This invoice already has an active courier waybill attached.',
                km: 'វិក្កយបត្រនេះមានប័ណ្ណដឹកជញ្ជូនភ្ជាប់រួចហើយ។',
              },
            });
          }
        }

        const retailproFx =
          Number(linkedSale?.fx_rate_snapshot ?? 0) > 0
            ? Number(linkedSale?.fx_rate_snapshot)
            : storeSettings.fxRateUsdToKhr;
        const effectiveFx = body.courierFxRate ?? retailproFx;

        const overrideReason = body.overrideCodAmountReason?.trim() || null;
        const codResolution = linkedSale
          ? resolveValidatedSaleCodAmountKhr({
              saleRow: linkedSale,
              defaultFxRate: storeSettings.fxRateUsdToKhr,
              toleranceKhr: feeRule.toleranceKhr ?? 100,
              clientCodAmountKhr: body.codAmountKhr,
              canManageAll,
              overrideReason,
            })
          : {
              codAmountKhr: Math.round(body.codAmountKhr ?? 0),
              expectedSaleCodKhr: 0,
              overridden: false,
            };
        const codAmountKhr = codResolution.codAmountKhr;

        const codAmountUsd =
          body.codAmountUsd !== undefined && body.codAmountUsd !== null
            ? fromUnits4(toUnits4(body.codAmountUsd))
            : codAmountKhr > 0 && effectiveFx > 0
              ? fromUnits4(toUnits4(codAmountKhr / effectiveFx))
              : 0;

        const shipDate = body.shipDate || new Date().toISOString().slice(0, 10);

        const recipientName =
          body.recipientNameWaybill?.trim() ||
          (linkedSale?.customer_name_snapshot ? String(linkedSale.customer_name_snapshot) : '') ||
          null;
        const recipientPhone =
          body.recipientPhoneWaybill?.trim() ||
          (linkedSale?.customer_phone_snapshot ? String(linkedSale.customer_phone_snapshot) : '') ||
          null;
        const recipientAddress =
          body.recipientAddressWaybill?.trim() ||
          (linkedSale?.customer_address_snapshot ? String(linkedSale.customer_address_snapshot) : '') ||
          null;

        const hasBarcodes = Boolean(tripleCheck.normalizedTop || tripleCheck.normalizedBottom);
        const minConfidence = storeSettings.waybillAiMinConfidence ?? 0.7;
        const providerCodeUpper = String(providerRes.data.code ?? '').trim().toUpperCase();
        const autoLinkEnabled = (storeSettings.waybillAutoLinkProviderCodes ?? ['JTE'])
          .map((c) => c.toUpperCase())
          .includes(providerCodeUpper);
        let resolvedReviewStatus: WaybillReviewStatus;
        if (body.source === 'AI') {
          if (!autoLinkEnabled) {
            resolvedReviewStatus =
              (serverAiConfidence ?? 0) < minConfidence ? 'NEEDS_RESCAN' : 'DRAFT_AI';
          } else if (
            !hasBarcodes ||
            !tripleCheck.tripleCheckPassed ||
            (serverAiConfidence ?? 0) < minConfidence
          ) {
            resolvedReviewStatus = 'NEEDS_RESCAN';
          } else {
            resolvedReviewStatus = saleId ? 'LINKED' : 'DRAFT_AI';
          }
        } else if (body.source === 'SCAN') {
          if (!autoLinkEnabled) {
            resolvedReviewStatus =
              body.reviewStatus === 'NEEDS_RESCAN' ? 'NEEDS_RESCAN' : 'DRAFT_AI';
          } else if (!hasBarcodes || !tripleCheck.tripleCheckPassed) {
            resolvedReviewStatus = 'NEEDS_RESCAN';
          } else if (body.reviewStatus === 'DRAFT_AI' || body.reviewStatus === 'NEEDS_RESCAN') {
            resolvedReviewStatus = body.reviewStatus;
          } else {
            resolvedReviewStatus = saleId ? 'LINKED' : 'APPROVED';
          }
        } else {
          resolvedReviewStatus = body.reviewStatus ?? (saleId ? 'LINKED' : 'APPROVED');
        }

        const normalizedImageFileId = body.waybillImageFileId?.trim() || null;
        if (normalizedImageFileId) {
          await assertValidWaybillImageFileId(adminClient, {
            fileId: normalizedImageFileId,
            actorId,
            canManageAll,
          });
        }

        const canAutoTransitSale = Boolean(
          linkedSale &&
            storeSettings.autoTransitOnWaybillAttach &&
            String(linkedSale.delivery_status ?? '') === 'PENDING_DISPATCH' &&
            isAllowedCodStatusTransition(
              String(linkedSale.status ?? ''),
              linkedSale.delivery_status ? String(linkedSale.delivery_status) : null,
              'IN_TRANSIT',
            ),
        );

        const rpcPayload: Record<string, unknown> = {
          waybill_sorting_code: body.waybillSortingCode?.trim() || null,
          fb_page_name: body.fbPageName?.trim() || null,
          ship_date: shipDate,
          label_printed_at: body.labelPrintedAt?.trim() || null,
          hub_code: body.hubCode?.trim() || null,
          service_code: body.serviceCode?.trim() || null,
          delivery_branch: body.deliveryBranch?.trim() || null,
          branch_phone: body.branchPhone?.trim() || null,
          recipient_name_waybill: recipientName,
          recipient_phone_waybill: recipientPhone,
          recipient_address_waybill: recipientAddress,
          recipient_fb_name: body.recipientFbName?.trim() || null,
          sender_info_waybill:
            body.senderInfoWaybill?.trim() || body.senderPhoneWaybill?.trim() || null,
          sender_phone_waybill: body.senderPhoneWaybill?.trim() || null,
          shipping_fee_payment_type: body.shippingFeePaymentType,
          weight_kg: body.weightKg ?? null,
          delivery_fee_khr: Math.round(body.deliveryFeeKhr),
          cod_amount_khr: codAmountKhr,
          cod_amount_usd: codAmountUsd,
          courier_fx_rate: body.courierFxRate ?? null,
          retailpro_fx_rate_snapshot: retailproFx,
          payout_date: body.payoutDate?.trim() || null,
          source: body.source,
          barcode_top_awb: tripleCheck.normalizedTop,
          barcode_bottom_awb: tripleCheck.normalizedBottom,
          triple_check_passed: tripleCheck.tripleCheckPassed,
          review_status: resolvedReviewStatus,
          notes: body.notes?.trim() || null,
          ai_confidence: serverAiConfidence,
          ai_raw_json: serverAiRawJson,
          waybill_image_file_id: body.waybillImageFileId?.trim() || null,
          can_auto_transit: canAutoTransitSale,
        };

        const { data: rpcResult, error: rpcErr } = await adminClient.rpc(
          'attach_courier_waybill_atomic',
          {
            p_shipment_id: null,
            p_shipping_provider_id: body.shippingProviderId,
            p_sale_id: saleId,
            p_update_sale_id: Boolean(saleId),
            p_awb_number: tripleCheck.normalizedAwb,
            p_payload: rpcPayload,
            p_actor_user_id: actorId,
            p_can_manage_all: canManageAll,
            p_default_fx_rate: storeSettings.fxRateUsdToKhr,
            p_override_cod_reason: overrideReason,
            p_can_approve_review: canApproveReview,
            p_extraction_id: body.source === 'AI' ? extractionId : null,
          },
        );

        if (rpcErr) {
          const errMsg = rpcErr.message ?? '';
          const isSaleDup =
            errMsg.toLowerCase().includes('invoice') ||
            errMsg.includes('idx_courier_shipments_sale_active');
          if ((rpcErr.code === '23505' || errMsg.includes('CONFLICT_DUPLICATE')) && !isSaleDup) {
            await writePhase3Audit({
              actorUserId: actorId,
              action: 'CREATE',
              module: 'sales',
              recordId: tripleCheck.normalizedAwb,
              metadata: {
                event: 'COURIER_DUPLICATE_AWB_ATTEMPT',
                awbNumber: tripleCheck.normalizedAwb,
                shippingProviderId: body.shippingProviderId,
                existingShipmentId: null,
                attemptedSaleId: saleId,
                attemptedSource: body.source,
              },
            }).catch(() => undefined);
          }
          throw mapAttachWaybillRpcError(rpcErr, tripleCheck.normalizedAwb);
        }

        const rpcParsed = (rpcResult ?? {}) as {
          shipmentId?: string;
          saleAutoTransitioned?: boolean;
          saleDeliveryStatus?: string | null;
        };
        const createdShipmentId = rpcParsed.shipmentId ? String(rpcParsed.shipmentId) : null;
        if (!createdShipmentId) {
          throw new AppError('INTERNAL_ERROR');
        }

        let { data: inserted, error: fetchCreatedErr } = await adminClient
          .from('courier_shipments')
          .select(SHIPMENT_SELECT_FIELDS)
          .eq('id', createdShipmentId)
          .single();
        if (fetchCreatedErr && isMissingRecipientFbColumnError(fetchCreatedErr)) {
          const retryCreated = await adminClient
            .from('courier_shipments')
            .select(SHIPMENT_SELECT_FIELDS_BASE)
            .eq('id', createdShipmentId)
            .single();
          inserted = retryCreated.data as typeof inserted;
          fetchCreatedErr = retryCreated.error;
        }

        if (fetchCreatedErr || !inserted) {
          throw mapPostgresError(fetchCreatedErr);
        }

        const createdRowTyped = inserted as unknown as Record<string, unknown>;
        const receiverNames = await resolveShipmentReceiverNames(adminClient, [createdRowTyped]);
        const shipment = mapCourierShipmentRow(createdRowTyped, receiverNames);

        res.status(201).json({
          ok: true,
          shipment,
          saleAutoTransitioned: Boolean(rpcParsed.saleAutoTransitioned),
          saleDeliveryStatus:
            rpcParsed.saleDeliveryStatus ?? shipment.saleDeliveryStatus ?? null,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 5. Update Courier Shipment Metadata / Manual Status (Non-Settled Guard)
  // --------------------------------------------------------------------------
  router.patch(
    '/shipments/:id',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertNoActiveModeALock();
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(courierShipmentUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: beforeRow, error: fetchErr } = await adminClient
          .from('courier_shipments')
          .select(
            '*, sales(id, invoice_number, seller_id, status, delivery_status, outstanding_usd, fx_rate_snapshot)',
          )
          .eq('id', id)
          .maybeSingle();

        if (fetchErr) throw mapPostgresError(fetchErr);
        if (!beforeRow) throw new AppError('NOT_FOUND');

        const linkedSale = beforeRow.sales as
          | {
              id?: string;
              seller_id?: string | null;
              status?: string;
              delivery_status?: string | null;
              outstanding_usd?: number | null;
              fx_rate_snapshot?: number | null;
            }
          | null
          | undefined;
        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
        if (linkedSale?.id) {
          const isOwner = Boolean(linkedSale.seller_id && linkedSale.seller_id === actorId);
          if (!isOwner && !canManageAll) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'You may only update courier waybills linked to your own sales invoices.',
                km: 'អ្នកអាចកែប្រែប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់របស់អ្នកប៉ុណ្ណោះ។',
              },
            });
          }
        }

        const canApproveReview = canApproveCourierVariance(req.auth!.effectivePermissions);
        const isSettled = beforeRow.reconciliation_status === 'SETTLED';
        if (isSettled && body.reconciliationStatus !== undefined) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Settled shipments cannot transition out of SETTLED reconciliation status.',
              km: 'ប័ណ្ណដឹកជញ្ជូនដែលបានទូទាត់រួច (SETTLED) មិនអាចផ្លាស់ប្តូរស្ថានភាពផ្ទៀងផ្ទាត់បានទេ។',
            },
          });
        }

        if (isSettled && body.awbNumber !== undefined) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Settled shipments cannot modify AWB number.',
              km: 'ប័ណ្ណដឹកជញ្ជូនដែលបានទូទាត់រួច (SETTLED) មិនអាចកែប្រែលេខ AWB បានទេ។',
            },
          });
        }

        const isFinancialFieldChange =
          body.saleId !== undefined ||
          body.codAmountKhr !== undefined ||
          body.codAmountUsd !== undefined ||
          body.courierFxRate !== undefined ||
          body.deliveryFeeKhr !== undefined ||
          body.actualCourierFeeKhr !== undefined ||
          body.payoutDate !== undefined ||
          body.reviewStatus === 'REJECTED';

        if (isSettled && isFinancialFieldChange) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Settled shipments cannot modify COD, fee, payout date, linked invoice, or active review status.',
              km: 'ប័ណ្ណដឹកជញ្ជូនដែលបានទូទាត់រួច (SETTLED) មិនអាចកែប្រែចំនួនប្រាក់ COD ថ្លៃសេវា ថ្ងៃទូទាត់ វិក្កយបត្រ ឬបោះបង់បានទេ។',
            },
          });
        }

        const hasPayoutBatchLink = Boolean(beforeRow.payout_batch_id);
        if (hasPayoutBatchLink && !isSettled && (isFinancialFieldChange || body.awbNumber !== undefined)) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Shipments linked to a payout batch cannot modify COD, fee, payout date, linked invoice, AWB, or reject status.',
              km: 'ប័ណ្ណដឹកជញ្ជូនដែលភ្ជាប់ជាមួយបញ្ជីទូទាត់រួច មិនអាចកែប្រែទិន្នន័យហិរញ្ញវត្ថុ វិក្កយបត្រ លេខ AWB ឬបោះបង់បានទេ។',
            },
          });
        }

        const currentReviewStatus = String(beforeRow.review_status ?? 'APPROVED');
        if (
          (currentReviewStatus === 'DRAFT_AI' || currentReviewStatus === 'NEEDS_RESCAN') &&
          (body.reviewStatus === 'APPROVED' || body.reviewStatus === 'LINKED') &&
          !canApproveReview
        ) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Approval permission is required to approve a DRAFT_AI or NEEDS_RESCAN waybill.',
              km: 'តម្រូវឱ្យមានសិទ្ធិអនុម័តដើម្បីអនុម័តប័ណ្ណ DRAFT_AI ឬ NEEDS_RESCAN។',
            },
          });
        }

        let normalizedNextAwb: string | undefined;
        if (body.awbNumber !== undefined) {
          normalizedNextAwb = normalizeAwbNumber(body.awbNumber);
          const patchTripleCheck = validateWaybillTripleCheck({
            awbNumber: normalizedNextAwb,
            barcodeTopAwb: beforeRow.barcode_top_awb ? String(beforeRow.barcode_top_awb) : null,
            barcodeBottomAwb: beforeRow.barcode_bottom_awb
              ? String(beforeRow.barcode_bottom_awb)
              : null,
          });
          if (!patchTripleCheck.valid) {
            throw new AppError('WAYBILL_AWB_MISMATCH', {
              details: { awbNumber: [patchTripleCheck.reason] },
            });
          }

          const { data: provRow, error: provErr } = await adminClient
            .from('shipping_providers')
            .select('id, code, awb_pattern')
            .eq('id', String(beforeRow.shipping_provider_id))
            .maybeSingle();
          if (provErr) throw mapPostgresError(provErr);
          const providerAwbPattern =
            (provRow as { awb_pattern?: string | null } | null)?.awb_pattern ?? null;
          if (!isValidAwbForProviderPattern(normalizedNextAwb, providerAwbPattern)) {
            throw new AppError('VALIDATION_FAILED', {
              details: {
                awbNumber: [
                  `AWB ${normalizedNextAwb} does not match configured format (${providerAwbPattern}).`,
                ],
              },
              messages: {
                en: `AWB number ${normalizedNextAwb} does not match the configured format (${providerAwbPattern}) for courier ${provRow?.code ?? ''}.`,
                km: `លេខបាកូដ AWB ${normalizedNextAwb} មិនត្រឹមត្រូវតាមទម្រង់កំណត់ (${providerAwbPattern}) សម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះទេ។`,
              },
            });
          }

          const { data: dupAwb, error: dupAwbErr } = await adminClient
            .from('courier_shipments')
            .select('id')
            .eq('shipping_provider_id', String(beforeRow.shipping_provider_id))
            .eq('awb_number', normalizedNextAwb)
            .neq('review_status', 'REJECTED')
            .neq('id', id)
            .maybeSingle();
          if (dupAwbErr) throw mapPostgresError(dupAwbErr);
          if (dupAwb) {
            await writePhase3Audit({
              actorUserId: actorId,
              action: 'UPDATE',
              module: 'sales',
              recordId: String(dupAwb.id),
              metadata: {
                event: 'COURIER_DUPLICATE_AWB_ATTEMPT',
                awbNumber: normalizedNextAwb,
                shippingProviderId: String(beforeRow.shipping_provider_id),
                existingShipmentId: String(dupAwb.id),
                attemptedShipmentId: id,
                attemptedSaleId: beforeRow.sale_id ? String(beforeRow.sale_id) : null,
              },
            }).catch(() => undefined);
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: `An active waybill with AWB ${normalizedNextAwb} already exists for this courier.`,
                km: `លេខបាកូដ AWB ${normalizedNextAwb} មានក្នុងប្រព័ន្ធរួចហើយសម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះ។`,
              },
            });
          }
        }

        if (body.reconciliationStatus !== undefined) {
          const allowedPatchStatuses = new Set([
            'UNRECONCILED',
            'VARIANCE_FLAGGED',
            'DISPUTED',
            'MATCHED',
          ]);
          if (!allowedPatchStatuses.has(body.reconciliationStatus)) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: 'Reconciliation status can only transition between UNRECONCILED, VARIANCE_FLAGGED, DISPUTED, and MATCHED.',
                km: 'ស្ថានភាពផ្ទៀងផ្ទាត់អាចផ្លាស់ប្តូរបានតែរវាង UNRECONCILED, VARIANCE_FLAGGED, DISPUTED និង MATCHED ប៉ុណ្ណោះ។',
              },
            });
          }

          const currentRecon = String(beforeRow.reconciliation_status ?? 'UNRECONCILED');
          const isChangingRecon = body.reconciliationStatus !== currentRecon;
          const isTargetElevated =
            body.reconciliationStatus === 'DISPUTED' ||
            body.reconciliationStatus === 'MATCHED';
          const isLeavingProtectedStatus =
            isChangingRecon &&
            (currentRecon === 'VARIANCE_FLAGGED' ||
              currentRecon === 'DISPUTED' ||
              currentRecon === 'MATCHED');

          if ((isTargetElevated || isLeavingProtectedStatus) && !canApproveReview) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'Permission cod.variance.approve (or settings.manage) is required to set or leave VARIANCE_FLAGGED, DISPUTED, or MATCHED reconciliation status.',
                km: 'តម្រូវឱ្យមានសិទ្ធិ cod.variance.approve (ឬ settings.manage) ដើម្បីកំណត់ ឬចាកចេញពីស្ថានភាព VARIANCE_FLAGGED, DISPUTED ឬ MATCHED។',
              },
            });
          }

          if (
            hasPayoutBatchLink &&
            isChangingRecon &&
            (body.reconciliationStatus === 'UNRECONCILED' ||
              body.reconciliationStatus === 'MATCHED')
          ) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: `Batch-linked ${currentRecon} shipments cannot transition back to ${body.reconciliationStatus}; resolve the payout variance instead.`,
                km: `ប័ណ្ណដឹកជញ្ជូនដែលភ្ជាប់ជាមួយបញ្ជីទូទាត់រួច (${currentRecon}) មិនអាចប្តូរទៅ ${body.reconciliationStatus} ដោយផ្ទាល់បានទេ។ សូមដោះស្រាយភាពខុសគ្នាជាមុនសិន។`,
              },
            });
          }
        }

        const [storeSettings, feeRule] = await Promise.all([
          getActiveStoreSettings(),
          resolveActiveFeeRuleForProvider(String(beforeRow.shipping_provider_id)),
        ]);

        if (body.saleId !== undefined && (!body.saleId || !body.saleId.trim())) {
          throw new AppError('VALIDATION_FAILED', {
            details: { saleId: ['Waybills must stay linked to a COD invoice and cannot be unlinked.'] },
            messages: {
              en: 'Courier waybills must remain linked to a COD invoice and cannot be unlinked.',
              km: 'ប័ណ្ណដឹកជញ្ជូនត្រូវតែភ្ជាប់ជាមួយវិក្កយបត្រ COD ជានិច្ច ហើយមិនអាចផ្តាច់ចេញបានទេ។',
            },
          });
        }

        let newlyLinkedSale: Record<string, unknown> | null = null;
        const requestedSaleId =
          body.saleId !== undefined ? (body.saleId?.trim() ? body.saleId.trim() : null) : undefined;

        if (requestedSaleId !== undefined && requestedSaleId !== null) {
          const [{ data: targetSale, error: targetSaleErr }, { data: dupSale, error: dupSaleErr }] =
            await Promise.all([
              adminClient
                .from('sales')
                .select(
                  'id, invoice_number, seller_id, status, delivery_status, outstanding_usd, fx_rate_snapshot, shipping_provider_id, courier_name',
                )
                .eq('id', requestedSaleId)
                .maybeSingle(),
              adminClient
                .from('courier_shipments')
                .select('id, awb_number')
                .eq('sale_id', requestedSaleId)
                .neq('review_status', 'REJECTED')
                .neq('id', id)
                .maybeSingle(),
            ]);

          if (targetSaleErr) throw mapPostgresError(targetSaleErr);
          if (!targetSale) {
            throw new AppError('NOT_FOUND', {
              messages: {
                en: 'Target sale invoice could not be found.',
                km: 'រកមិនឃើញវិក្កយបត្រលក់គោលដៅទេ។',
              },
            });
          }

          const isTargetOwner = Boolean(targetSale.seller_id && targetSale.seller_id === actorId);
          if (!isTargetOwner && !canManageAll) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'You may only link courier waybills to your own sales invoices.',
                km: 'អ្នកអាចភ្ជាប់ប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់ដែលអ្នកបានបង្កើតប៉ុណ្ណោះ។',
              },
            });
          }

          assertSaleEligibleForWaybill(targetSale);
          if (dupSaleErr) throw mapPostgresError(dupSaleErr);
          if (dupSale) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'This invoice already has an active courier waybill attached.',
                km: 'វិក្កយបត្រនេះមានប័ណ្ណដឹកជញ្ជូនភ្ជាប់រួចហើយ។',
              },
            });
          }
          newlyLinkedSale = targetSale as Record<string, unknown>;
        }

        const effectiveLinkedSale =
          requestedSaleId === null
            ? null
            : newlyLinkedSale ?? (linkedSale?.id ? linkedSale : null);

        const overrideReason = body.overrideCodAmountReason?.trim() || null;
        const isLinkingNewSale = Boolean(
          requestedSaleId && requestedSaleId !== beforeRow.sale_id,
        );

        let validatedCodAmountKhr: number | undefined =
          body.codAmountKhr !== undefined ? Math.round(body.codAmountKhr) : undefined;

        if (effectiveLinkedSale && String(effectiveLinkedSale.status ?? '') === 'COD') {
          if (body.codAmountKhr !== undefined) {
            const codResolution = resolveValidatedSaleCodAmountKhr({
              saleRow: effectiveLinkedSale,
              defaultFxRate: storeSettings.fxRateUsdToKhr,
              toleranceKhr: feeRule.toleranceKhr ?? 100,
              clientCodAmountKhr: body.codAmountKhr,
              canManageAll,
              overrideReason,
            });
            validatedCodAmountKhr = codResolution.codAmountKhr;
          } else if (isLinkingNewSale) {
            const codResolution = resolveValidatedSaleCodAmountKhr({
              saleRow: effectiveLinkedSale,
              defaultFxRate: storeSettings.fxRateUsdToKhr,
              toleranceKhr: feeRule.toleranceKhr ?? 100,
              clientCodAmountKhr: undefined,
              canManageAll,
              overrideReason,
            });
            validatedCodAmountKhr = codResolution.codAmountKhr;
          }
        }

        const patchPayload: Record<string, unknown> = {};
        if (normalizedNextAwb !== undefined) {
          patchPayload.awb_number = normalizedNextAwb;
        }
        if (body.waybillSortingCode !== undefined) {
          patchPayload.waybill_sorting_code = body.waybillSortingCode?.trim() || null;
        }
        if (body.fbPageName !== undefined) {
          patchPayload.fb_page_name = body.fbPageName?.trim() || null;
        }
        if (body.shipDate !== undefined) patchPayload.ship_date = body.shipDate;
        if (body.hubCode !== undefined) patchPayload.hub_code = body.hubCode?.trim() || null;
        if (body.serviceCode !== undefined) {
          patchPayload.service_code = body.serviceCode?.trim() || null;
        }
        if (body.deliveryBranch !== undefined) {
          patchPayload.delivery_branch = body.deliveryBranch?.trim() || null;
        }
        if (body.branchPhone !== undefined) {
          patchPayload.branch_phone = body.branchPhone?.trim() || null;
        }
        if (body.recipientNameWaybill !== undefined) {
          patchPayload.recipient_name_waybill = body.recipientNameWaybill?.trim() || null;
        }
        if (body.recipientPhoneWaybill !== undefined) {
          patchPayload.recipient_phone_waybill = body.recipientPhoneWaybill?.trim() || null;
        }
        if (body.recipientAddressWaybill !== undefined) {
          patchPayload.recipient_address_waybill = body.recipientAddressWaybill?.trim() || null;
        }
        if (body.recipientFbName !== undefined) {
          patchPayload.recipient_fb_name = body.recipientFbName?.trim() || null;
        }
        if (body.senderInfoWaybill !== undefined) {
          patchPayload.sender_info_waybill = body.senderInfoWaybill?.trim() || null;
        }
        if (body.senderPhoneWaybill !== undefined) {
          patchPayload.sender_phone_waybill = body.senderPhoneWaybill?.trim() || null;
        }
        if (body.shippingFeePaymentType !== undefined) {
          patchPayload.shipping_fee_payment_type = body.shippingFeePaymentType;
        }
        if (body.weightKg !== undefined) patchPayload.weight_kg = body.weightKg;
        if (body.deliveryFeeKhr !== undefined) {
          patchPayload.delivery_fee_khr = Math.round(body.deliveryFeeKhr);
        }
        if (validatedCodAmountKhr !== undefined) {
          patchPayload.cod_amount_khr = validatedCodAmountKhr;
        }
        if (body.codAmountUsd !== undefined) {
          patchPayload.cod_amount_usd = body.codAmountUsd;
        }
        if (body.courierFxRate !== undefined) patchPayload.courier_fx_rate = body.courierFxRate;
        if (body.actualCourierFeeKhr !== undefined) {
          patchPayload.actual_courier_fee_khr = body.actualCourierFeeKhr;
        }
        if (body.payoutDate !== undefined) {
          patchPayload.payout_date = body.payoutDate?.trim() || null;
        }
        if (body.reconciliationStatus !== undefined) {
          patchPayload.reconciliation_status = body.reconciliationStatus;
        }
        if (body.reviewStatus !== undefined) {
          patchPayload.review_status = body.reviewStatus;
        }
        if (body.waybillImageFileId !== undefined) {
          const nextImageFileId = body.waybillImageFileId?.trim() || null;
          if (nextImageFileId) {
            await assertValidWaybillImageFileId(adminClient, {
              fileId: nextImageFileId,
              actorId,
              canManageAll,
              currentShipmentId: id,
            });
          }
          patchPayload.waybill_image_file_id = nextImageFileId;
        }
        if (body.notes !== undefined) {
          patchPayload.notes = body.notes?.trim() || null;
        }

        const { data: rpcResult, error: rpcErr } = await adminClient.rpc(
          'attach_courier_waybill_atomic',
          {
            p_shipment_id: id,
            p_shipping_provider_id: String(beforeRow.shipping_provider_id),
            p_sale_id: requestedSaleId === undefined ? null : requestedSaleId,
            p_update_sale_id: body.saleId !== undefined,
            p_awb_number: normalizedNextAwb ?? String(beforeRow.awb_number),
            p_payload: patchPayload,
            p_actor_user_id: actorId,
            p_can_manage_all: canManageAll,
            p_default_fx_rate: storeSettings.fxRateUsdToKhr,
            p_override_cod_reason: overrideReason,
            p_can_approve_review: canApproveReview,
            p_extraction_id: null,
          },
        );

        if (rpcErr) {
          const errMsg = rpcErr.message ?? '';
          const isSaleDup =
            errMsg.toLowerCase().includes('invoice') ||
            errMsg.includes('idx_courier_shipments_sale_active');
          if ((rpcErr.code === '23505' || errMsg.includes('CONFLICT_DUPLICATE')) && !isSaleDup) {
            await writePhase3Audit({
              actorUserId: actorId,
              action: 'UPDATE',
              module: 'sales',
              recordId: normalizedNextAwb ?? String(beforeRow.awb_number),
              metadata: {
                event: 'COURIER_DUPLICATE_AWB_ATTEMPT',
                awbNumber: normalizedNextAwb ?? String(beforeRow.awb_number),
                shippingProviderId: String(beforeRow.shipping_provider_id),
                existingShipmentId: null,
                attemptedShipmentId: id,
                attemptedSaleId: beforeRow.sale_id ? String(beforeRow.sale_id) : null,
              },
            }).catch(() => undefined);
          }
          throw mapAttachWaybillRpcError(rpcErr, String(beforeRow.awb_number));
        }

        let { data: updatedRow, error: fetchUpdatedErr } = await adminClient
          .from('courier_shipments')
          .select(SHIPMENT_SELECT_FIELDS)
          .eq('id', id)
          .single();
        if (fetchUpdatedErr && isMissingRecipientFbColumnError(fetchUpdatedErr)) {
          const retryUpdated = await adminClient
            .from('courier_shipments')
            .select(SHIPMENT_SELECT_FIELDS_BASE)
            .eq('id', id)
            .single();
          updatedRow = retryUpdated.data as typeof updatedRow;
          fetchUpdatedErr = retryUpdated.error;
        }

        if (fetchUpdatedErr || !updatedRow) {
          throw mapPostgresError(fetchUpdatedErr);
        }

        const rpcParsed = (rpcResult ?? {}) as {
          saleAutoTransitioned?: boolean;
          saleDeliveryStatus?: string | null;
        };
        const updatedRowTyped = updatedRow as unknown as Record<string, unknown>;
        const receiverNames = await resolveShipmentReceiverNames(adminClient, [updatedRowTyped]);
        const shipment = mapCourierShipmentRow(updatedRowTyped, receiverNames);

        res.json({
          ok: true,
          shipment,
          saleAutoTransitioned: Boolean(rpcParsed.saleAutoTransitioned),
          saleDeliveryStatus:
            rpcParsed.saleDeliveryStatus ?? shipment.saleDeliveryStatus ?? null,
        });
      } catch (err) {
        next(err);
      }
    },
  );
}
