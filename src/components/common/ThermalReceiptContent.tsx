import React from 'react';
import { Code128BarcodeSvg } from '@/src/components/common/Code128BarcodeSvg';
import { formatMoney } from '@/src/lib/utils/currency';
import type { CurrencyCode, Locale, SystemSettingsRecord } from '@/src/types/domain';

export interface ThermalReceiptItem {
  id: string;
  skuSnapshot: string;
  productNameEn: string;
  productNameKm: string;
  quantityPcs: number;
  returnedQtyPcs?: number;
  unitPriceUsd?: number;
  lineTotalUsd: number;
}

export interface ThermalReceiptSale {
  invoiceNumber: string;
  createdAt: string;
  status?: string;
  deliveryStatus?: string | null;
  courierName?: string | null;
  amountCollectedAt?: string | null;
  writtenOffAt?: string | null;
  writtenOffUsd?: number;
  customerName: string;
  customerPhone?: string | null;
  customerAddress?: string | null;
  recipientFbName?: string | null;
  awbNumber?: string | null;
  sellerName: string;
  priceType: string;
  fxRateSnapshot: number;
  subtotalUsd: number;
  discountUsd: number;
  totalUsd: number;
  totalKhr: number;
  paidUsd: number;
  outstandingUsd: number;
  items: ThermalReceiptItem[];
  payments?: Array<{
    id: string;
    paymentMethod: string;
    currencyCode: CurrencyCode;
    amountOriginal: number;
  }>;
  notes?: string | null;
}

interface ThermalReceiptContentProps {
  sale: ThermalReceiptSale;
  settings: SystemSettingsRecord | null;
  paperWidthMm: 58 | 80;
  locale: Locale;
}

export function ThermalReceiptContent({
  sale,
  settings,
  paperWidthMm,
  locale,
}: ThermalReceiptContentProps) {
  const effectiveLocale: Locale = settings?.receiptDefaultLocale ?? locale;
  const isKm = effectiveLocale === 'km';
  const showLogo = settings?.receiptShowLogo ?? true;
  const showCustomer = settings?.receiptShowCustomer ?? true;
  const showSeller = settings?.receiptShowSeller ?? true;

  const storeTitle = isKm
    ? settings?.storeNameKm || 'ហាងកាបូប រីថេលប្រូ'
    : settings?.storeNameEn || 'RetailPro Bags Store';
  const address = isKm ? settings?.storeAddressKm : settings?.storeAddressEn;
  const headerMsg = isKm ? settings?.receiptHeaderKm : settings?.receiptHeaderEn;
  const footerMsg = isKm ? settings?.receiptFooterKm : settings?.receiptFooterEn;
  const receiptBarcode = (sale.awbNumber || sale.invoiceNumber || '').trim();
  const tenderedUsd =
    sale.payments && sale.payments.length > 0 && sale.fxRateSnapshot > 0
      ? sale.payments.reduce(
          (sum, p) =>
            sum + (p.currencyCode === 'KHR' ? p.amountOriginal / sale.fxRateSnapshot : p.amountOriginal),
          0,
        )
      : 0;
  const changeDueUsd =
    sale.outstandingUsd <= 0.01 && tenderedUsd > sale.totalUsd + 0.01
      ? tenderedUsd - sale.totalUsd
      : 0;

  const formatPriceType = (pt: string) => {
    if (!isKm) return pt;
    return pt.toUpperCase() === 'WHOLESALE' ? 'លក់ដុំ' : 'លក់រាយ';
  };

  const formatDeliveryStatus = (status: string) => {
    if (!isKm) return status;
    const upper = status.toUpperCase();
    if (upper === 'DELIVERED') return 'បានដឹកដល់';
    if (upper === 'IN_TRANSIT') return 'កំពុងដឹកជញ្ជូន';
    if (upper === 'FAILED') return 'ដឹកមិនជោគជ័យ';
    if (upper === 'RETURNED') return 'បានត្រឡប់វិញ';
    if (upper === 'RETURN_PENDING') return 'រង់ចាំត្រួតពិនិត្យឃ្លាំង';
    return 'រង់ចាំផ្ញើ';
  };

  const formatPaymentMethod = (method: string) => {
    if (!isKm) return method;
    const upper = method.toUpperCase();
    if (upper === 'CASH') return 'សាច់ប្រាក់';
    if (upper === 'ABA') return 'អេប៊ីអេ';
    if (upper === 'BANK_TRANSFER') return 'ផ្ទេរតាមធនាគារ';
    if (upper === 'CARD') return 'កាត';
    return method;
  };

  return (
    <div
      className={`mx-auto bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100 ${
        paperWidthMm === 58 ? 'max-w-[240px] text-[11px]' : 'max-w-[330px] text-xs'
      }`}
    >
      {/* Store Header */}
      <div className="text-center border-b border-dashed border-slate-300 dark:border-slate-700 pb-2.5 space-y-0.5">
        {showLogo && (
          <div className="mx-auto w-8 h-8 rounded-lg bg-teal-700 text-white font-bold text-xs flex items-center justify-center mb-1">
            RP
          </div>
        )}
        <p className="font-bold text-sm leading-snug">{storeTitle}</p>
        {address && <p className="text-[10px] text-slate-600 dark:text-slate-400">{address}</p>}
        {settings?.storePhone && (
          <p className="text-[10px] font-mono text-slate-600 dark:text-slate-400">
            {isKm ? 'ទូរស័ព្ទ៖ ' : 'Tel: '}
            {settings.storePhone}
          </p>
        )}
        {headerMsg && (
          <p className="text-[10px] italic text-slate-600 dark:text-slate-300 pt-1">{headerMsg}</p>
        )}
      </div>

      {/* Invoice Metadata */}
      <div className="py-2 border-b border-dashed border-slate-300 dark:border-slate-700 space-y-0.5 text-[11px]">
        <div className="flex justify-between gap-2">
          <span className="text-slate-500">{isKm ? 'វិក្កយបត្រ៖' : 'Invoice:'}</span>
          <span className="font-mono font-semibold">{sale.invoiceNumber}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-500">{isKm ? 'កាលបរិច្ឆេទ៖' : 'Date:'}</span>
          <span className="tabular-nums">{new Date(sale.createdAt).toLocaleString()}</span>
        </div>
        {showCustomer && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">{isKm ? 'អតិថិជន៖' : 'Customer:'}</span>
            <span className="font-medium text-right">
              {sale.customerName}
              {sale.customerPhone ? ` (${sale.customerPhone})` : ''}
            </span>
          </div>
        )}
        {showSeller && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">{isKm ? 'អ្នកលក់៖' : 'Seller:'}</span>
            <span>{sale.sellerName}</span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span className="text-slate-500">{isKm ? 'អត្រាប្តូរប្រាក់៖' : 'FX / Mode:'}</span>
          <span className="font-mono">
            {formatPriceType(sale.priceType)} ·{' '}
            {isKm
              ? `១ ដុល្លារ = ${sale.fxRateSnapshot.toLocaleString()} ៛`
              : `1 USD = ${sale.fxRateSnapshot.toLocaleString()} ៛`}
          </span>
        </div>
        {sale.deliveryStatus && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">{isKm ? 'ការដឹកជញ្ជូន៖' : 'COD Delivery:'}</span>
            <span className="font-semibold">{formatDeliveryStatus(sale.deliveryStatus)}</span>
          </div>
        )}
        {sale.courierName && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">{isKm ? 'អ្នកដឹកជញ្ជូន៖' : 'Courier:'}</span>
            <span className="font-medium text-right">{sale.courierName}</span>
          </div>
        )}
        {sale.recipientFbName && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">{isKm ? 'ហ្វេសប៊ុក៖' : 'FB:'}</span>
            <span className="font-medium text-right">{sale.recipientFbName}</span>
          </div>
        )}
        {sale.awbNumber && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">{isKm ? 'លេខប័ណ្ណដឹក៖' : 'AWB:'}</span>
            <span className="font-mono font-semibold text-right">{sale.awbNumber}</span>
          </div>
        )}
        {sale.customerAddress && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">{isKm ? 'អាសយដ្ឋាន៖' : 'Address:'}</span>
            <span className="text-right max-w-[180px] break-words">{sale.customerAddress}</span>
          </div>
        )}
      </div>

      {/* Line Items */}
      <table className="w-full my-2 border-b border-dashed border-slate-300 dark:border-slate-700">
        <thead>
          <tr className="text-left text-[10px] text-slate-500 border-b border-slate-200 dark:border-slate-800">
            <th className="py-1">{isKm ? 'ទំនិញ' : 'Item'}</th>
            <th className="py-1 text-right">{isKm ? 'ចំនួន' : 'Qty'}</th>
            <th className="py-1 text-right">{isKm ? 'សរុប' : 'Amt'}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
          {sale.items.map((it) => (
            <tr key={it.id}>
              <td className="py-1 pr-1">
                <p className="font-medium leading-tight">
                  {isKm ? it.productNameKm : it.productNameEn}
                </p>
                <p className="text-[9px] font-mono text-slate-500">
                  {it.skuSnapshot}
                  {typeof it.unitPriceUsd === 'number'
                    ? ` × ${formatMoney(it.unitPriceUsd, 'USD')}`
                    : ''}
                </p>
              </td>
              <td className="py-1 text-right align-top">
                {it.quantityPcs}
                {it.returnedQtyPcs && it.returnedQtyPcs > 0 ? ` (-${it.returnedQtyPcs})` : ''}
              </td>
              <td className="py-1 text-right font-semibold align-top">
                {formatMoney(it.lineTotalUsd, 'USD')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Totals */}
      <div className="space-y-1 text-[11px] tabular-nums pb-2 border-b border-dashed border-slate-300 dark:border-slate-700">
        <div className="flex justify-between">
          <span>{isKm ? 'សរុបរង' : 'Subtotal'}</span>
          <span>{formatMoney(sale.subtotalUsd, 'USD')}</span>
        </div>
        {sale.discountUsd > 0 && (
          <div className="flex justify-between text-amber-700 dark:text-amber-400">
            <span>{isKm ? 'បញ្ចុះតម្លៃ' : 'Discount'}</span>
            <span>-{formatMoney(sale.discountUsd, 'USD')}</span>
          </div>
        )}
        <div className="flex justify-between font-bold text-xs pt-0.5">
          <span>{isKm ? 'សរុបត្រូវបង់ (ដុល្លារ)' : 'Total (USD)'}</span>
          <span>{formatMoney(sale.totalUsd, 'USD')}</span>
        </div>
        <div className="flex justify-between font-bold text-xs">
          <span>{isKm ? 'សរុបជាប្រាក់រៀល' : 'Total (KHR)'}</span>
          <span>{formatMoney(sale.totalKhr, 'KHR')}</span>
        </div>
        <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
          <span>{isKm ? 'បានបង់' : 'Paid'}</span>
          <span>{formatMoney(sale.paidUsd, 'USD')}</span>
        </div>
        {sale.outstandingUsd > 0 && (
          <div className="flex justify-between text-amber-700 dark:text-amber-400 font-semibold">
            <span>
              {sale.status === 'COD'
                ? isKm
                  ? 'ប្រមូលពេលដឹកដល់'
                  : 'Collect on Delivery (COD)'
                : isKm
                  ? 'នៅជំពាក់'
                  : 'Balance Due'}
            </span>
            <span>{formatMoney(sale.outstandingUsd, 'USD')}</span>
          </div>
        )}
        {sale.amountCollectedAt && (
          <div className="flex justify-between text-[10px] text-emerald-700 dark:text-emerald-400">
            <span>{isKm ? 'បានប្រមូលប្រាក់ដឹកជញ្ជូន' : 'COD Collected'}</span>
            <span className="tabular-nums">{new Date(sale.amountCollectedAt).toLocaleString()}</span>
          </div>
        )}
        {(Number(sale.writtenOffUsd ?? 0) > 0.005 || Boolean(sale.writtenOffAt)) && (
          <div className="flex justify-between text-[10px] text-amber-700 dark:text-amber-400 font-medium">
            <span>{isKm ? 'លុបចោលបំណុលដឹកជញ្ជូន' : 'Courier Write-Off'}</span>
            <span className="tabular-nums">{formatMoney(Number(sale.writtenOffUsd ?? 0), 'USD')}</span>
          </div>
        )}
        {sale.payments && sale.payments.length > 0 && (
          <div className="pt-1 text-[10px] text-slate-500">
            {sale.payments.map((p) => (
              <div key={p.id} className="flex justify-between">
                <span>{formatPaymentMethod(p.paymentMethod)}</span>
                <span>{formatMoney(p.amountOriginal, p.currencyCode)}</span>
              </div>
            ))}
          </div>
        )}
        {changeDueUsd > 0.01 && (
          <div className="flex justify-between text-[11px] font-semibold text-teal-700 dark:text-teal-400 pt-0.5">
            <span>{isKm ? 'ប្រាក់អាប់' : 'Change Due'}</span>
            <span>
              {formatMoney(changeDueUsd, 'USD')}
              {sale.fxRateSnapshot > 0
                ? ` (${formatMoney(Math.round(changeDueUsd * sale.fxRateSnapshot), 'KHR')})`
                : ''}
            </span>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="pt-2 text-center text-[10px] text-slate-600 dark:text-slate-400 space-y-1">
        {receiptBarcode && (
          <div className="max-w-[180px] mx-auto pt-1 pb-0.5">
            <Code128BarcodeSvg value={receiptBarcode} heightPx={26} />
            <p className="font-mono text-[9px] text-slate-700 dark:text-slate-300 tracking-wider mt-0.5">
              {receiptBarcode}
              {sale.awbNumber && sale.awbNumber !== sale.invoiceNumber
                ? ` · ${sale.invoiceNumber}`
                : ''}
            </p>
          </div>
        )}
        <p>
          {footerMsg ||
            (isKm
              ? 'សូមអរគុណសម្រាប់ការទិញទំនិញ!'
              : 'Thank you for shopping with RetailPro!')}
        </p>
        <p className="font-mono text-[9px] text-slate-400">
          {isKm ? `វិក្កយបត្រទំហំ ${paperWidthMm} មម` : `${paperWidthMm}mm Thermal Receipt`}
        </p>
      </div>
    </div>
  );
}
