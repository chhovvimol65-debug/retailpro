import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, FileSpreadsheet, Loader2, X } from 'lucide-react';
import type { Messages } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import {
  deriveCourierDisplayStatus,
  getCourierDisplayLabel,
} from '@/src/lib/utils/courierDisplayStatus';
import { computeNetPayoutKhr } from '@/src/lib/utils/courierShipments';
import type {
  CourierPayoutBatchRecord,
  CourierShipmentRecord,
  Locale,
} from '@/src/types/domain';

export interface CourierPayoutBatchDetailModalProps {
  open: boolean;
  batchId: string | null;
  accessToken: string | null;
  locale: Locale;
  messages: Messages;
  initialBatch?: CourierPayoutBatchRecord | null;
  initialShipments?: CourierShipmentRecord[];
  onClose: () => void;
}

export function CourierPayoutBatchDetailModal({
  open,
  batchId,
  accessToken,
  locale,
  messages,
  initialBatch = null,
  initialShipments,
  onClose,
}: CourierPayoutBatchDetailModalProps) {
  const [batch, setBatch] = useState<CourierPayoutBatchRecord | null>(initialBatch);
  const [shipments, setShipments] = useState<CourierShipmentRecord[]>(initialShipments ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadBatchDetail = useCallback(async () => {
    if (!open || !batchId || !accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        ok: true;
        batch: CourierPayoutBatchRecord;
        shipments: CourierShipmentRecord[];
      }>(`/api/shipments/payout-batches/${batchId}`, {
        accessToken,
        locale,
      });
      setBatch(res.batch);
      setShipments(res.shipments ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, batchId, locale, messages.errors.INTERNAL_ERROR, open]);

  useEffect(() => {
    if (!open || !batchId) return;
    setBatch(initialBatch ?? null);
    if (initialShipments) {
      setShipments(initialShipments);
      setError(null);
      return;
    }
    setShipments([]);
    void loadBatchDetail();
  }, [batchId, initialBatch, initialShipments, loadBatchDetail, open]);

  if (!open || !batchId) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-4xl max-h-[90vh] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
                {messages.phase5.batchDetailModalTitle}
                {batch ? ` · ${batch.batchNumber}` : ''}
              </h2>
              {batch && (
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums flex flex-wrap items-center gap-1.5">
                  <span>
                    {batch.payoutDate} ·{' '}
                    {locale === 'km'
                      ? batch.paymentMethodNameKm || batch.paymentMethodCode || '—'
                      : batch.paymentMethodNameEn || batch.paymentMethodCode || '—'}
                    {batch.sourceFilename ? ` · ${batch.sourceFilename}` : ''}
                  </span>
                  {batch.autoSettledWithinTolerance && (
                    <span className="inline-block px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300 text-[10px] font-semibold">
                      {locale === 'km' ? 'ទូទាត់ស្វ័យប្រវត្តិ (ក្នុងដែនកំណត់)' : 'Auto-Settled (±Tolerance)'}
                    </span>
                  )}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label={messages.controls.cancel}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {batch && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 tabular-nums text-xs">
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
                <div className="text-[11px] text-slate-500">
                  {locale === 'km' ? 'ចំនួនប័ណ្ណ' : 'Parcels'}
                </div>
                <div className="text-sm font-bold mt-0.5">{batch.totalShipments}</div>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
                <div className="text-[11px] text-slate-500">
                  {locale === 'km' ? 'ប្រាក់ត្រូវប្រមូល (រៀល)' : 'COD (KHR)'}
                </div>
                <div className="text-sm font-bold mt-0.5">
                  {Math.round(batch.totalCodKhr).toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
                <div className="text-[11px] text-slate-500">
                  {locale === 'km' ? 'ថ្លៃដឹកជញ្ជូន (រៀល)' : 'Fee (KHR)'}
                </div>
                <div className="text-sm font-bold mt-0.5">
                  {Math.round(batch.totalCourierFeeKhr).toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
                <div className="text-[11px] text-slate-500">
                  {locale === 'km' ? 'ប្រាក់ទូទាត់សុទ្ធ (រៀល)' : 'Net Payout (KHR)'}
                </div>
                <div className="text-sm font-bold mt-0.5 text-teal-700 dark:text-teal-400">
                  {Math.round(batch.totalNetPayoutKhr).toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 col-span-2 sm:col-span-1">
                <div className="text-[11px] text-slate-500">
                  {locale === 'km' ? 'ទូទាត់រួច (ដុល្លារ)' : 'Settled (USD)'}
                </div>
                <div className="text-sm font-bold mt-0.5">
                  ${Number(batch.totalSettledUsd).toFixed(2)}
                </div>
              </div>
            </div>
          )}

          {batch?.notes && (
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs text-slate-700 dark:text-slate-300">
              <span className="font-semibold">
                {locale === 'km' ? 'កំណត់ចំណាំ៖ ' : 'Notes: '}
              </span>
              <span>{batch.notes}</span>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100">
              {messages.phase5.batchDetailParcelsTitle} ({shipments.length})
            </div>
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 sticky top-0 z-10">
                  <tr>
                    <th className="px-3 py-2 whitespace-nowrap">
                      {locale === 'km' ? 'លេខប័ណ្ណដឹក / វិក្កយបត្រ' : 'AWB / Invoice'}
                    </th>
                    <th className="px-3 py-2 whitespace-nowrap">
                      {messages.phase5.shipDateLabel}
                    </th>
                    <th className="px-3 py-2 whitespace-nowrap">
                      {messages.phase5.recipientNameLabel}
                    </th>
                    <th className="px-3 py-2 text-right whitespace-nowrap">
                      {locale === 'km' ? 'ត្រូវប្រមូល (រៀល)' : 'COD (KHR)'}
                    </th>
                    <th className="px-3 py-2 text-right whitespace-nowrap">
                      {locale === 'km' ? 'ថ្លៃដឹក (រៀល)' : 'Fee (KHR)'}
                    </th>
                    <th className="px-3 py-2 text-right whitespace-nowrap">
                      {locale === 'km' ? 'សុទ្ធ (រៀល)' : 'Net (KHR)'}
                    </th>
                    <th className="px-3 py-2 whitespace-nowrap">
                      {locale === 'km' ? 'ស្ថានភាព' : 'Status'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                  {loading ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          {messages.controls.checking}
                        </span>
                      </td>
                    </tr>
                  ) : shipments.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        {messages.phase5.noWaybillsFound}
                      </td>
                    </tr>
                  ) : (
                    shipments.map((s) => {
                      const fee =
                        s.actualCourierFeeKhr !== null && s.actualCourierFeeKhr !== undefined
                          ? s.actualCourierFeeKhr
                          : s.expectedCourierFeeKhr;
                      const net =
                        s.reportedNetPaidKhr !== null && s.reportedNetPaidKhr !== undefined
                          ? s.reportedNetPaidKhr
                          : computeNetPayoutKhr(s.codAmountKhr, fee);
                      const derived = deriveCourierDisplayStatus({
                        deliveryStatus: s.saleDeliveryStatus ?? null,
                        reviewStatus: s.reviewStatus,
                        reconciliationStatus: s.reconciliationStatus,
                        saleStatus: s.saleStatus ?? null,
                        saleId: s.saleId ?? null,
                        codAmountKhr: s.codAmountKhr,
                        varianceReason: s.varianceReason ?? null,
                      });
                      return (
                        <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                              {s.awbNumber}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500">
                              {s.invoiceNumber || (locale === 'km' ? 'ប័ណ្ណដាច់ដោយឡែក' : 'Standalone')}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">{s.shipDate}</td>
                          <td className="px-3 py-2">
                            <div>{s.recipientNameWaybill || '—'}</div>
                            {s.recipientPhoneWaybill && (
                              <div className="text-[10px] text-slate-500">
                                {s.recipientPhoneWaybill}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {Math.round(s.codAmountKhr).toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {Math.round(fee).toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap font-semibold text-teal-700 dark:text-teal-400">
                            {Math.round(net).toLocaleString()}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${derived.badgeClass}`}
                            >
                              {getCourierDisplayLabel(derived, locale)}
                            </span>
                            {s.varianceReason && (
                              <div className="text-[10px] font-mono text-amber-700 dark:text-amber-300 mt-0.5">
                                {s.varianceReason}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            {messages.controls.cancel}
          </button>
        </div>
      </div>
    </div>
  );
}
