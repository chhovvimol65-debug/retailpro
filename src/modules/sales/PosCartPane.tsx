import React, { useState } from 'react';
import {
  Barcode,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Eye,
  Minus,
  PauseCircle,
  Plus,
  Printer,
  Search,
  ShoppingCart,
  Tag,
  Trash2,
  UserCheck,
  UserPlus,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { formatMoney } from '@/src/lib/utils/currency';
import type { PosCartTab } from '@/src/lib/utils/posTerminal';
import type { PosCheckoutCalculation } from '@/src/lib/utils/sales';
import type {
  CashSessionRecord,
  CurrencyCode,
  CustomerRecord,
  Locale,
  PosDiscountType,
  PosPriceType,
} from '@/src/types/domain';

interface PosCartPaneProps {
  locale: Locale;
  carts: PosCartTab[];
  activeCart: PosCartTab;
  customers: CustomerRecord[];
  selectedCustomer: CustomerRecord | null;
  openSessions: CashSessionRecord[];
  selectedCashSessionId: string;
  onSelectCashSession: (sessionId: string) => void;
  onOpenCashSessionModal: () => void;
  allowWholesalePrice: boolean;
  canDiscount: boolean;
  maxDiscountPct: number;
  maxDiscountUsd: number;
  discountCapAllowed: boolean;
  discountCapErrorText: string;
  fxRate: number;
  cartTotals: PosCheckoutCalculation;
  scanInput: string;
  onScanInputChange: (value: string) => void;
  onScanSubmit: (e: React.FormEvent) => void;
  scanInputRef: React.RefObject<HTMLInputElement | null>;
  holdCartLabel: string;
  payButtonLabel: string;
  submitting?: boolean;
  onSelectCart: (localId: string) => void;
  onCloseCart: (localId: string) => void;
  onNewCart: () => void;
  onUpdateCart: (updater: (cart: PosCartTab) => PosCartTab) => void;
  onHoldCart: () => void;
  onCancelCart: () => void;
  onOpenPaymentModal: () => void;
  onQuickPrintCheckout: () => void;
  onSearchCustomers?: (query: string) => void;
  onOpenQuickAddCustomer?: () => void;
  className?: string;
}

export function PosCartPane({
  locale,
  carts,
  activeCart,
  customers,
  selectedCustomer,
  openSessions,
  selectedCashSessionId,
  onSelectCashSession,
  onOpenCashSessionModal,
  allowWholesalePrice,
  canDiscount,
  maxDiscountPct,
  maxDiscountUsd,
  discountCapAllowed,
  discountCapErrorText,
  fxRate,
  cartTotals,
  scanInput,
  onScanInputChange,
  onScanSubmit,
  scanInputRef,
  holdCartLabel,
  payButtonLabel,
  submitting = false,
  onSelectCart,
  onCloseCart,
  onNewCart,
  onUpdateCart,
  onHoldCart,
  onCancelCart,
  onOpenPaymentModal,
  onQuickPrintCheckout,
  onSearchCustomers,
  onOpenQuickAddCustomer,
  className = '',
}: PosCartPaneProps) {
  const [showExtras, setShowExtras] = useState(
    () => activeCart.discountType !== 'NONE' || activeCart.notes.trim().length > 0,
  );
  const [showCustomerSearch, setShowCustomerSearch] = useState(false);
  const [showCustomerDetails, setShowCustomerDetails] = useState(false);
  const [customerQuery, setCustomerQuery] = useState('');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [editingDiscountVariantId, setEditingDiscountVariantId] = useState<string | null>(null);
  const [showMobileScanBar, setShowMobileScanBar] = useState(false);

  const itemCount = activeCart.items.reduce((sum, it) => sum + it.quantityPcs, 0);
  const hasActiveDiscountOrNote =
    activeCart.discountType !== 'NONE' ||
    cartTotals.itemDiscountUsd > 0 ||
    activeCart.notes.trim().length > 0;
  const extrasExpanded = showExtras || hasActiveDiscountOrNote;
  const isEmpty = activeCart.items.length === 0;

  return (
    <div
      className={`flex flex-col bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden ${className}`}
    >
      {/* Top Control Zone */}
      <div className="px-3 pt-2.5 pb-2 border-b border-slate-200/80 dark:border-slate-800 space-y-1.5 shrink-0 bg-white dark:bg-slate-900">
        {/* Multi-Cart Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto min-w-0">
          {carts.map((c) => {
            const isActive = c.localId === activeCart.localId;
            const count = c.items.reduce((s, it) => s + it.quantityPcs, 0);
            const cartLabel =
              locale === 'km' ? c.label.replace(/^Cart #(\d+)$/i, 'កន្ត្រក #$1') : c.label;
            return (
              <div
                key={c.localId}
                className={`min-h-[30px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold shrink-0 whitespace-nowrap transition-colors ${
                  isActive
                    ? 'bg-[#087F75] text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700/70'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectCart(c.localId)}
                  className="cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
                  <span>{cartLabel}</span>
                  {count > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums ${
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {count}
                    </span>
                  )}
                </button>
                {carts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onCloseCart(c.localId)}
                    aria-label={locale === 'km' ? `បិទ ${cartLabel}` : `Close ${cartLabel}`}
                    className="p-0.5 opacity-75 hover:opacity-100 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={onNewCart}
            className="min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-500 dark:text-slate-300 hover:border-[#087F75] hover:text-[#087F75] dark:hover:text-teal-300 shrink-0 whitespace-nowrap cursor-pointer transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{locale === 'km' ? 'ថ្មី' : 'New'}</span>
          </button>
        </div>

        {/* Customer Selector + Find / View / Quick Add */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0 flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 focus-within:bg-white dark:focus-within:bg-slate-950 focus-within:border-[#087F75] transition-colors">
              <UserCheck className="w-3.5 h-3.5 text-[#087F75] dark:text-teal-400 ml-2.5 shrink-0" />
              <select
                aria-label={locale === 'km' ? 'អតិថិជន' : 'Customer'}
                value={activeCart.customerId}
                onChange={(e) => {
                  const cid = e.target.value;
                  const cust = customers.find((x) => x.id === cid);
                  if (!cid) setShowCustomerDetails(false);
                  onUpdateCart((cart) => ({
                    ...cart,
                    customerId: cid,
                    priceType:
                      cust && cust.customerType === 'WHOLESALE' && allowWholesalePrice
                        ? 'WHOLESALE'
                        : cart.priceType,
                    recipientName: cust
                      ? locale === 'km'
                        ? cust.nameKm || cust.nameEn
                        : cust.nameEn
                      : '',
                    recipientPhone: cust?.phone ?? '',
                    recipientAddress: cust
                      ? locale === 'km'
                        ? cust.addressKm || cust.addressEn || ''
                        : cust.addressEn || ''
                      : '',
                    recipientFbName: cust?.facebookName ?? '',
                  }));
                }}
                className="w-full min-h-[38px] px-2 py-1 bg-transparent text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-none truncate"
              >
                <option value="">
                  {locale === 'km' ? 'អតិថិជនទូទៅ' : 'Walk-in Customer'}
                </option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} · {locale === 'km' ? c.nameKm : c.nameEn}
                    {c.phone ? ` (${c.phone})` : ''}
                  </option>
                ))}
              </select>
            </div>

            {onSearchCustomers && (
              <button
                type="button"
                onClick={() => {
                  setShowCustomerSearch((prev) => {
                    const next = !prev;
                    if (!next) {
                      setCustomerQuery('');
                      onSearchCustomers('');
                    }
                    return next;
                  });
                }}
                title={locale === 'km' ? 'ស្វែងរកអតិថិជន' : 'Find customer'}
                aria-label={locale === 'km' ? 'ស្វែងរកអតិថិជន' : 'Find customer'}
                className={`min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl border transition-colors cursor-pointer shrink-0 ${
                  showCustomerSearch
                    ? 'bg-[#087F75] border-[#087F75] text-white'
                    : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-200 hover:border-[#087F75]/50 hover:text-[#087F75]'
                }`}
              >
                <Search className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              disabled={!selectedCustomer}
              onClick={() => setShowCustomerDetails((prev) => !prev)}
              title={locale === 'km' ? 'មើលព័ត៌មានអតិថិជន' : 'View customer details'}
              aria-label={locale === 'km' ? 'មើលព័ត៌មានអតិថិជន' : 'View customer details'}
              className={`min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl border transition-colors shrink-0 ${
                !selectedCustomer
                  ? 'opacity-40 cursor-not-allowed bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-800 text-slate-400'
                  : showCustomerDetails
                    ? 'bg-slate-800 dark:bg-slate-700 border-slate-800 text-white cursor-pointer'
                    : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-200 hover:border-[#087F75]/50 cursor-pointer'
              }`}
            >
              <Eye className="w-4 h-4" />
            </button>

            {onOpenQuickAddCustomer && (
              <button
                type="button"
                onClick={onOpenQuickAddCustomer}
                title={locale === 'km' ? 'បន្ថែមអតិថិជនថ្មី' : 'Quick add customer'}
                aria-label={locale === 'km' ? 'បន្ថែមអតិថិជនថ្មី' : 'Quick add customer'}
                className="min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 text-[#087F75] dark:text-teal-300 hover:bg-[#087F75] hover:border-[#087F75] hover:text-white transition-colors cursor-pointer shrink-0"
              >
                <UserPlus className="w-4 h-4" />
              </button>
            )}
          </div>

          {showCustomerSearch && onSearchCustomers && (
            <input
              type="text"
              role="searchbox"
              autoFocus
              value={customerQuery}
              onChange={(e) => {
                const val = e.target.value;
                setCustomerQuery(val);
                onSearchCustomers(val);
              }}
              placeholder={
                locale === 'km'
                  ? 'វាយឈ្មោះ លេខទូរស័ព្ទ ឬឈ្មោះហ្វេសប៊ុក...'
                  : 'Search name, phone, code, or FB...'
              }
              className="w-full min-h-[40px] lg:min-h-[36px] px-3 py-1.5 rounded-xl border border-[#087F75]/50 dark:border-teal-500/50 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-[#087F75]"
            />
          )}

          {selectedCustomer && (showCustomerDetails || selectedCustomer.outstandingBalanceUsd > 0) && (
            <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-800 text-[11px] space-y-1 tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-300">
                  {locale === 'km' ? 'ជំពាក់៖ ' : 'Balance: '}
                  <strong className="text-amber-600 dark:text-amber-400">
                    {formatMoney(selectedCustomer.outstandingBalanceUsd, 'USD')}
                  </strong>
                </span>
                <span className="text-slate-500 dark:text-slate-300">
                  {locale === 'km' ? 'ឥណទាននៅសល់៖ ' : 'Avail. Credit: '}
                  <strong className="text-emerald-600 dark:text-emerald-400">
                    {formatMoney(selectedCustomer.availableCreditUsd, 'USD')}
                  </strong>
                </span>
              </div>
              {showCustomerDetails && (
                <div className="pt-1 border-t border-slate-200/80 dark:border-slate-700/70 flex flex-wrap gap-x-3 gap-y-0.5 text-slate-500 dark:text-slate-400">
                  {selectedCustomer.phone && (
                    <span>
                      {locale === 'km' ? 'ទូរស័ព្ទ៖ ' : 'Tel: '}
                      {selectedCustomer.phone}
                    </span>
                  )}
                  {selectedCustomer.facebookName && (
                    <span>
                      {locale === 'km' ? 'ហ្វេសប៊ុក៖ ' : 'FB: '}
                      {selectedCustomer.facebookName}
                    </span>
                  )}
                  {(selectedCustomer.addressKm || selectedCustomer.addressEn) && (
                    <span className="truncate">
                      {locale === 'km'
                        ? selectedCustomer.addressKm || selectedCustomer.addressEn
                        : selectedCustomer.addressEn || selectedCustomer.addressKm}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Mobile Cash Session Selector (Desktop session lives in top bar) */}
        <div className="md:hidden flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 min-h-[36px]">
          <Wallet className="w-3.5 h-3.5 text-[#087F75] dark:text-teal-400 shrink-0" />
          <select
            aria-label={locale === 'km' ? 'វគ្គសាច់ប្រាក់' : 'Cash session'}
            value={selectedCashSessionId}
            onChange={(e) => onSelectCashSession(e.target.value)}
            className="flex-1 min-w-0 bg-transparent text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none truncate"
          >
            <option value="">
              {openSessions.length === 0
                ? locale === 'km'
                  ? 'គ្មានវគ្គសាច់ប្រាក់បើក'
                  : 'No Open Session'
                : locale === 'km'
                  ? '-- មិនភ្ជាប់វគ្គ --'
                  : '-- Unassigned --'}
            </option>
            {openSessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.registerCode} · {s.sessionNumber}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onOpenCashSessionModal}
            className="px-2 py-0.5 rounded-lg bg-teal-50 dark:bg-teal-950/70 text-[11px] font-semibold text-[#087F75] dark:text-teal-300 cursor-pointer whitespace-nowrap shrink-0"
          >
            {locale === 'km' ? 'បើកវគ្គ' : 'Open'}
          </button>
        </div>

        {/* Price Mode + Currency + Barcode Scan Row */}
        <div className="grid grid-cols-12 gap-1.5">
          <select
            aria-label={locale === 'km' ? 'ប្រភេទតម្លៃ' : 'Price type'}
            value={activeCart.priceType}
            onChange={(e) =>
              onUpdateCart((cart) => ({
                ...cart,
                priceType: e.target.value as PosPriceType,
              }))
            }
            className="col-span-5 sm:col-span-3 min-h-[36px] px-2 py-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-[#087F75]"
          >
            <option value="RETAIL">{locale === 'km' ? 'លក់រាយ' : 'Retail'}</option>
            {allowWholesalePrice && (
              <option value="WHOLESALE">{locale === 'km' ? 'លក់ដុំ' : 'Wholesale'}</option>
            )}
          </select>

          <select
            aria-label={locale === 'km' ? 'រូបិយប័ណ្ណ' : 'Currency'}
            value={activeCart.currencyCode}
            onChange={(e) =>
              onUpdateCart((cart) => ({
                ...cart,
                currencyCode: e.target.value as CurrencyCode,
              }))
            }
            className="col-span-5 sm:col-span-3 min-h-[36px] px-2 py-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-[#087F75]"
          >
            <option value="USD">{locale === 'km' ? 'ដុល្លារ ($)' : 'USD ($)'}</option>
            <option value="KHR">{locale === 'km' ? 'រៀល (៛)' : 'KHR (៛)'}</option>
          </select>

          <button
            type="button"
            onClick={() => setShowMobileScanBar((prev) => !prev)}
            aria-expanded={showMobileScanBar}
            aria-label={locale === 'km' ? 'ស្កេនបាកូដ' : 'Toggle barcode input'}
            title={locale === 'km' ? 'ស្កេនបាកូដ' : 'Scan barcode'}
            className={`sm:hidden col-span-2 min-h-[36px] inline-flex items-center justify-center rounded-xl border transition-colors cursor-pointer ${
              showMobileScanBar
                ? 'bg-[#087F75] border-[#087F75] text-white'
                : 'bg-slate-50 dark:bg-slate-950 border-teal-500/40 text-[#087F75] dark:text-teal-400'
            }`}
          >
            <Barcode className="w-4 h-4" />
          </button>

          <form
            onSubmit={onScanSubmit}
            className={`${
              showMobileScanBar ? 'flex col-span-12' : 'hidden sm:flex sm:col-span-6'
            } items-center gap-1.5 px-2.5 min-h-[36px] rounded-xl bg-slate-50/70 dark:bg-slate-950 border border-teal-500/40 dark:border-teal-500/40 focus-within:bg-white dark:focus-within:bg-slate-950 focus-within:border-[#087F75] focus-within:ring-2 focus-within:ring-[#087F75]/15 transition-colors`}
          >
            <Barcode className="w-4 h-4 text-[#087F75] dark:text-teal-400 shrink-0" />
            <input
              ref={scanInputRef}
              type="text"
              value={scanInput}
              onChange={(e) => onScanInputChange(e.target.value)}
              aria-label={locale === 'km' ? 'ស្កេនបាកូដ ឬលេខកូដទំនិញ' : 'Scan barcode or SKU'}
              placeholder={
                locale === 'km' ? 'ស្កេនបាកូដ ឬលេខកូដ...' : 'Scan Barcode / SKU...'
              }
              className="w-full min-w-0 bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
            />
            {scanInput ? (
              <button
                type="button"
                onClick={() => onScanInputChange('')}
                aria-label={locale === 'km' ? 'សម្អាតបាកូដ' : 'Clear barcode'}
                className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <kbd className="hidden xl:inline-block px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[10px] font-mono text-slate-400 select-none shrink-0">
                F2
              </kbd>
            )}
          </form>
        </div>
      </div>

      {/* Middle Scrollable Zone: 2-Line Mobile Cards + Desktop Tabular Cart Ledger */}
      <div className="flex-1 min-h-[120px] overflow-y-auto">
        {isEmpty ? (
          <div className="h-full min-h-[120px] py-6 px-5 flex flex-col items-center justify-center text-center text-xs text-slate-500 dark:text-slate-400 space-y-1.5">
            <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400 dark:text-slate-500">
              <ShoppingCart className="w-5 h-5" />
            </div>
            <p className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200">
              {locale === 'km' ? 'កន្ត្រកទំនេរ' : 'Cart is empty'}
            </p>
            <p className="leading-relaxed max-w-[250px] text-[11px] text-slate-400 dark:text-slate-500">
              {locale === 'km'
                ? 'ស្កេនបាកូដ ឬចុចលើទំនិញដើម្បីបន្ថែមចូលវិក្កយបត្រ'
                : 'Scan a barcode or tap any product to start billing'}
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Compact 2-Line Ledger Rows */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/80">
              {activeCart.items.map((item, idx) => {
                const computed = cartTotals.lines[idx];
                const unitUsd = computed?.unitPriceUsd ?? 0;
                const grossLineUsd = computed?.grossLineTotalUsd ?? unitUsd * item.quantityPcs;
                const lineDiscountUsd = computed?.lineDiscountUsd ?? 0;
                const lineTotalUsd = computed?.lineTotalUsd ?? 0;
                const lineTotalKhr = computed?.lineTotalKhr ?? 0;
                const itemDiscountType = item.discountType ?? 'NONE';
                const itemDiscountValue = item.discountValue ?? '';
                const isEditingDiscount = editingDiscountVariantId === item.variantId;
                const hasItemDiscount = lineDiscountUsd > 0;

                return (
                  <div key={item.variantId} className="px-3 py-2.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 leading-snug truncate">
                          {locale === 'km' ? item.productNameKm : item.productNameEn}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          <span className="font-mono">{item.sku}</span>
                          {item.variantLabel && item.variantLabel !== item.sku
                            ? ` · ${item.variantLabel}`
                            : ''}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          if (isEditingDiscount) setEditingDiscountVariantId(null);
                          onUpdateCart((cart) => ({
                            ...cart,
                            items: cart.items.filter((x) => x.variantId !== item.variantId),
                          }));
                        }}
                        aria-label={`Remove ${item.productNameEn}`}
                        className="w-8 h-8 -mr-1 -mt-0.5 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                          {formatMoney(unitUsd, 'USD')}
                        </span>
                        <button
                          type="button"
                          disabled={!canDiscount}
                          onClick={() =>
                            setEditingDiscountVariantId((prev) =>
                              prev === item.variantId ? null : item.variantId,
                            )
                          }
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap ${
                            hasItemDiscount
                              ? 'bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300'
                              : isEditingDiscount
                                ? 'bg-[#087F75] text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          <Tag className="w-2.5 h-2.5 shrink-0" />
                          <span>
                            {hasItemDiscount
                              ? itemDiscountType === 'PERCENTAGE'
                                ? `-${Number(itemDiscountValue) || 0}%`
                                : `-${formatMoney(lineDiscountUsd, 'USD')}`
                              : locale === 'km'
                                ? 'បញ្ចុះ'
                                : 'Disc'}
                          </span>
                        </button>
                      </div>

                      <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 overflow-hidden shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (item.quantityPcs <= 1) {
                              if (isEditingDiscount) setEditingDiscountVariantId(null);
                              onUpdateCart((cart) => ({
                                ...cart,
                                items: cart.items.filter((x) => x.variantId !== item.variantId),
                              }));
                              return;
                            }
                            onUpdateCart((cart) => ({
                              ...cart,
                              items: cart.items.map((x) =>
                                x.variantId === item.variantId
                                  ? { ...x, quantityPcs: x.quantityPcs - 1 }
                                  : x,
                              ),
                            }));
                          }}
                          aria-label="Decrease quantity"
                          className="w-8 h-8 inline-flex items-center justify-center text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={100000}
                          aria-label="Quantity"
                          value={item.quantityPcs}
                          onChange={(e) => {
                            const qty = Math.max(1, Number(e.target.value) || 1);
                            onUpdateCart((cart) => ({
                              ...cart,
                              items: cart.items.map((x) =>
                                x.variantId === item.variantId ? { ...x, quantityPcs: qty } : x,
                              ),
                            }));
                          }}
                          className="w-9 h-8 bg-white dark:bg-slate-900 border-x border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-slate-100 text-center tabular-nums focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateCart((cart) => ({
                              ...cart,
                              items: cart.items.map((x) =>
                                x.variantId === item.variantId
                                  ? { ...x, quantityPcs: x.quantityPcs + 1 }
                                  : x,
                              ),
                            }))
                          }
                          aria-label="Increase quantity"
                          className="w-8 h-8 inline-flex items-center justify-center text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>

                      <div className="text-right tabular-nums shrink-0 min-w-[68px]">
                        {hasItemDiscount && (
                          <p className="text-[10px] text-slate-400 line-through leading-none">
                            {formatMoney(grossLineUsd, 'USD')}
                          </p>
                        )}
                        <p className="text-[13px] font-bold text-slate-900 dark:text-slate-100 leading-tight">
                          {formatMoney(lineTotalUsd, 'USD')}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-tight">
                          {formatMoney(lineTotalKhr, 'KHR')}
                        </p>
                      </div>
                    </div>

                    {isEditingDiscount && (
                      <div className="p-2 rounded-xl bg-teal-50/60 dark:bg-teal-950/25 border border-teal-200/70 dark:border-teal-800/70 flex flex-wrap items-center gap-1.5">
                        <select
                          aria-label={locale === 'km' ? 'ប្រភេទបញ្ចុះតម្លៃទំនិញ' : 'Item discount type'}
                          value={itemDiscountType}
                          onChange={(e) => {
                            const nextType = e.target.value as PosDiscountType;
                            onUpdateCart((cart) => ({
                              ...cart,
                              items: cart.items.map((x) =>
                                x.variantId === item.variantId
                                  ? {
                                      ...x,
                                      discountType: nextType,
                                      discountValue:
                                        nextType === 'NONE'
                                          ? ''
                                          : x.discountValue && Number(x.discountValue) > 0
                                            ? x.discountValue
                                            : '',
                                    }
                                  : x,
                              ),
                            }));
                          }}
                          className="min-h-[32px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-800 dark:text-slate-100 focus:outline-none focus:border-[#087F75]"
                        >
                          <option value="NONE">{locale === 'km' ? 'គ្មាន' : 'None'}</option>
                          <option value="PERCENTAGE">%</option>
                          <option value="FIXED_AMOUNT">
                            {activeCart.currencyCode === 'KHR' ? '៛' : '$'}
                          </option>
                        </select>

                        <input
                          type="number"
                          min={0}
                          step={
                            itemDiscountType === 'FIXED_AMOUNT' &&
                            activeCart.currencyCode === 'KHR'
                              ? '100'
                              : '0.01'
                          }
                          autoFocus
                          aria-label={locale === 'km' ? 'ចំនួនបញ្ចុះតម្លៃទំនិញ' : 'Item discount amount'}
                          placeholder={
                            itemDiscountType === 'PERCENTAGE'
                              ? '0%'
                              : activeCart.currencyCode === 'KHR'
                                ? '0 ៛'
                                : '$0.00'
                          }
                          value={itemDiscountValue}
                          onChange={(e) => {
                            const rawVal = e.target.value;
                            onUpdateCart((cart) => ({
                              ...cart,
                              items: cart.items.map((x) =>
                                x.variantId === item.variantId
                                  ? {
                                      ...x,
                                      discountType:
                                        (x.discountType ?? 'NONE') === 'NONE' &&
                                        Number(rawVal) > 0
                                          ? 'PERCENTAGE'
                                          : x.discountType ?? 'PERCENTAGE',
                                      discountValue: rawVal,
                                    }
                                  : x,
                              ),
                            }));
                          }}
                          className="w-24 min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-[#087F75]"
                        />

                        <div className="ml-auto flex items-center gap-1">
                          {hasItemDiscount && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateCart((cart) => ({
                                  ...cart,
                                  items: cart.items.map((x) =>
                                    x.variantId === item.variantId
                                      ? { ...x, discountType: 'NONE', discountValue: '' }
                                      : x,
                                  ),
                                }))
                              }
                              className="min-h-[30px] px-2 py-1 rounded-lg text-[11px] font-medium text-rose-600 dark:text-rose-400 cursor-pointer"
                            >
                              {locale === 'km' ? 'លុប' : 'Clear'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setEditingDiscountVariantId(null)}
                            className="min-h-[30px] px-2.5 py-1 rounded-lg bg-[#087F75] text-white text-[11px] font-semibold cursor-pointer"
                          >
                            {locale === 'km' ? 'រួចរាល់' : 'Done'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Desktop Tabular Cart Ledger */}
            <table className="hidden md:table w-full border-collapse text-left">
              <thead className="sticky top-0 z-10 bg-slate-100/95 dark:bg-slate-800/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-700/80 text-slate-600 dark:text-slate-300 text-[11px] font-semibold">
                <tr>
                  <th className="py-2 pl-3.5 pr-1.5">{locale === 'km' ? 'ផលិតផល' : 'Product'}</th>
                  <th className="py-2 px-1.5 text-right whitespace-nowrap">
                    {locale === 'km' ? 'តម្លៃ' : 'Price'}
                  </th>
                  <th className="py-2 px-1.5 text-center whitespace-nowrap">
                    {locale === 'km' ? 'បរិមាណ' : 'Qty'}
                  </th>
                  <th className="py-2 px-1.5 text-right whitespace-nowrap">
                    {locale === 'km' ? 'សរុបរង' : 'Sub'}
                  </th>
                  <th className="py-2 pl-1 pr-2.5 text-center w-9" aria-label="Remove">
                    <Trash2 className="w-3.5 h-3.5 mx-auto opacity-70" />
                  </th>
                </tr>
              </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
              {activeCart.items.map((item, idx) => {
                const computed = cartTotals.lines[idx];
                const unitUsd = computed?.unitPriceUsd ?? 0;
                const grossLineUsd = computed?.grossLineTotalUsd ?? unitUsd * item.quantityPcs;
                const lineDiscountUsd = computed?.lineDiscountUsd ?? 0;
                const lineTotalUsd = computed?.lineTotalUsd ?? 0;
                const lineTotalKhr = computed?.lineTotalKhr ?? 0;
                const itemDiscountType = item.discountType ?? 'NONE';
                const itemDiscountValue = item.discountValue ?? '';
                const isEditingDiscount = editingDiscountVariantId === item.variantId;
                const hasItemDiscount = lineDiscountUsd > 0;

                return (
                  <React.Fragment key={item.variantId}>
                    <tr className="hover:bg-teal-50/45 dark:hover:bg-teal-950/20 transition-colors">
                      <td className="py-2.5 pl-3.5 pr-1.5 align-middle max-w-[160px] sm:max-w-[200px]">
                        <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {locale === 'km' ? item.productNameKm : item.productNameEn}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            <span className="font-mono">{item.sku}</span>
                            {item.variantLabel && item.variantLabel !== item.sku
                              ? ` · ${item.variantLabel}`
                              : ''}
                          </span>
                          <button
                            type="button"
                            disabled={!canDiscount}
                            onClick={() =>
                              setEditingDiscountVariantId((prev) =>
                                prev === item.variantId ? null : item.variantId,
                              )
                            }
                            title={
                              canDiscount
                                ? locale === 'km'
                                  ? 'បញ្ចុះតម្លៃទំនិញនេះ'
                                  : 'Discount this item'
                                : locale === 'km'
                                  ? 'គ្មានសិទ្ធិបញ្ចុះតម្លៃ'
                                  : 'No discount permission'
                            }
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap ${
                              hasItemDiscount
                                ? 'bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300'
                                : isEditingDiscount
                                  ? 'bg-[#087F75] text-white'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-teal-50 hover:text-[#087F75] dark:hover:bg-teal-950/40 dark:hover:text-teal-300'
                            }`}
                          >
                            <Tag className="w-2.5 h-2.5 shrink-0" />
                            <span>
                              {hasItemDiscount
                                ? itemDiscountType === 'PERCENTAGE'
                                  ? `-${Number(itemDiscountValue) || 0}%`
                                  : `-${formatMoney(lineDiscountUsd, 'USD')}`
                                : locale === 'km'
                                  ? 'បញ្ចុះ'
                                  : 'Disc'}
                            </span>
                          </button>
                        </div>
                      </td>

                      <td className="py-2.5 px-1.5 align-middle text-right tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {formatMoney(unitUsd, 'USD')}
                      </td>

                      <td className="py-2.5 px-1.5 align-middle">
                        <div className="mx-auto inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 overflow-hidden">
                          <button
                            type="button"
                            onClick={() => {
                              if (item.quantityPcs <= 1) {
                                if (isEditingDiscount) setEditingDiscountVariantId(null);
                                onUpdateCart((cart) => ({
                                  ...cart,
                                  items: cart.items.filter((x) => x.variantId !== item.variantId),
                                }));
                                return;
                              }
                              onUpdateCart((cart) => ({
                                ...cart,
                                items: cart.items.map((x) =>
                                  x.variantId === item.variantId
                                    ? { ...x, quantityPcs: x.quantityPcs - 1 }
                                    : x,
                                ),
                              }));
                            }}
                            aria-label="Decrease quantity"
                            className="w-9 h-9 lg:w-7 lg:h-7 inline-flex items-center justify-center text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <input
                            type="number"
                            min={1}
                            max={100000}
                            aria-label="Quantity"
                            value={item.quantityPcs}
                            onChange={(e) => {
                              const qty = Math.max(1, Number(e.target.value) || 1);
                              onUpdateCart((cart) => ({
                                ...cart,
                                items: cart.items.map((x) =>
                                  x.variantId === item.variantId ? { ...x, quantityPcs: qty } : x,
                                ),
                              }));
                            }}
                            className="w-10 lg:w-9 h-9 lg:h-7 bg-white dark:bg-slate-900 border-x border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-slate-100 text-center tabular-nums focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateCart((cart) => ({
                                ...cart,
                                items: cart.items.map((x) =>
                                  x.variantId === item.variantId
                                    ? { ...x, quantityPcs: x.quantityPcs + 1 }
                                    : x,
                                ),
                              }))
                            }
                            aria-label="Increase quantity"
                            className="w-9 h-9 lg:w-7 lg:h-7 inline-flex items-center justify-center text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </td>

                      <td className="py-2.5 px-1.5 align-middle text-right tabular-nums whitespace-nowrap">
                        {hasItemDiscount && (
                          <p className="text-[10px] text-slate-400 line-through">
                            {formatMoney(grossLineUsd, 'USD')}
                          </p>
                        )}
                        <p className="font-bold text-slate-900 dark:text-slate-100">
                          {formatMoney(lineTotalUsd, 'USD')}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">
                          {formatMoney(lineTotalKhr, 'KHR')}
                        </p>
                      </td>

                      <td className="py-2.5 pl-1 pr-2 align-middle text-center">
                        <button
                          type="button"
                          onClick={() => {
                            if (isEditingDiscount) setEditingDiscountVariantId(null);
                            onUpdateCart((cart) => ({
                              ...cart,
                              items: cart.items.filter((x) => x.variantId !== item.variantId),
                            }));
                          }}
                          aria-label={`Remove ${item.productNameEn}`}
                          className="w-9 h-9 lg:w-7 lg:h-7 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>

                    {isEditingDiscount && (
                      <tr className="bg-teal-50/45 dark:bg-teal-950/20">
                        <td colSpan={5} className="px-3.5 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <select
                              aria-label={locale === 'km' ? 'ប្រភេទបញ្ចុះតម្លៃទំនិញ' : 'Item discount type'}
                              value={itemDiscountType}
                              onChange={(e) => {
                                const nextType = e.target.value as PosDiscountType;
                                onUpdateCart((cart) => ({
                                  ...cart,
                                  items: cart.items.map((x) =>
                                    x.variantId === item.variantId
                                      ? {
                                          ...x,
                                          discountType: nextType,
                                          discountValue:
                                            nextType === 'NONE'
                                              ? ''
                                              : x.discountValue && Number(x.discountValue) > 0
                                                ? x.discountValue
                                                : '',
                                        }
                                      : x,
                                  ),
                                }));
                              }}
                              className="min-h-[32px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-800 dark:text-slate-100 focus:outline-none focus:border-[#087F75]"
                            >
                              <option value="NONE">{locale === 'km' ? 'គ្មាន' : 'None'}</option>
                              <option value="PERCENTAGE">%</option>
                              <option value="FIXED_AMOUNT">
                                {activeCart.currencyCode === 'KHR' ? '៛' : '$'}
                              </option>
                            </select>

                            <input
                              type="number"
                              min={0}
                              step={
                                itemDiscountType === 'FIXED_AMOUNT' &&
                                activeCart.currencyCode === 'KHR'
                                  ? '100'
                                  : '0.01'
                              }
                              autoFocus
                              aria-label={locale === 'km' ? 'ចំនួនបញ្ចុះតម្លៃទំនិញ' : 'Item discount amount'}
                              placeholder={
                                itemDiscountType === 'PERCENTAGE'
                                  ? '0%'
                                  : activeCart.currencyCode === 'KHR'
                                    ? '0 ៛'
                                    : '$0.00'
                              }
                              value={itemDiscountValue}
                              onChange={(e) => {
                                const rawVal = e.target.value;
                                onUpdateCart((cart) => ({
                                  ...cart,
                                  items: cart.items.map((x) =>
                                    x.variantId === item.variantId
                                      ? {
                                          ...x,
                                          discountType:
                                            (x.discountType ?? 'NONE') === 'NONE' &&
                                            Number(rawVal) > 0
                                              ? 'PERCENTAGE'
                                              : x.discountType ?? 'PERCENTAGE',
                                          discountValue: rawVal,
                                        }
                                      : x,
                                  ),
                                }));
                              }}
                              className="w-24 min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-[#087F75]"
                            />

                            {hasItemDiscount && (
                              <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                                -{formatMoney(lineDiscountUsd, 'USD')}
                              </span>
                            )}

                            <div className="ml-auto flex items-center gap-1">
                              {hasItemDiscount && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateCart((cart) => ({
                                      ...cart,
                                      items: cart.items.map((x) =>
                                        x.variantId === item.variantId
                                          ? { ...x, discountType: 'NONE', discountValue: '' }
                                          : x,
                                      ),
                                    }))
                                  }
                                  className="min-h-[30px] px-2 py-1 rounded-lg text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                                >
                                  {locale === 'km' ? 'លុប' : 'Clear'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setEditingDiscountVariantId(null)}
                                className="min-h-[30px] px-2.5 py-1 rounded-lg bg-[#087F75] text-white text-[11px] font-semibold cursor-pointer"
                              >
                                {locale === 'km' ? 'រួចរាល់' : 'Done'}
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              </tbody>
            </table>
          </>
        )}
      </div>

      {/* Pinned Minimal Retail Checkout Footer (Compact + Single-Row 4-Action Dock) */}
      <div className="px-3.5 pt-2 pb-3 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/95 space-y-2 shrink-0">
        {/* Compact Discount Toggle + Inline Summary Row */}
        <div className="flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            onClick={() => setShowExtras((prev) => !prev)}
            className="inline-flex items-center gap-1.5 font-medium text-slate-600 dark:text-slate-300 hover:text-[#087F75] dark:hover:text-teal-400 cursor-pointer shrink-0"
          >
            <Tag className="w-3.5 h-3.5 text-[#087F75] dark:text-teal-400" />
            <span>{locale === 'km' ? 'បញ្ចុះតម្លៃ / កំណត់សម្គាល់' : 'Discount / Note'}</span>
            {extrasExpanded ? (
              <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>

          <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
            <span>
              {itemCount} {locale === 'km' ? 'មុខ' : 'pcs'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatMoney(cartTotals.subtotalUsd, 'USD')}</span>
            {cartTotals.discountUsd > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-amber-600 dark:text-amber-400">
                  -{formatMoney(cartTotals.discountUsd, 'USD')}
                </span>
              </>
            )}
          </div>
        </div>

        {extrasExpanded && (
          <div className="space-y-1.5 pt-1.5 border-t border-slate-200/80 dark:border-slate-800">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>{locale === 'km' ? 'បញ្ចុះតម្លៃសរុបលើវិក្កយបត្រ' : 'Invoice Discount'}</span>
              <span className="tabular-nums">
                {canDiscount
                  ? locale === 'km'
                    ? `អតិបរមា ${maxDiscountPct}% / ${formatMoney(maxDiscountUsd, 'USD')}`
                    : `Max ${maxDiscountPct}% / ${formatMoney(maxDiscountUsd, 'USD')}`
                  : locale === 'km'
                    ? 'គ្មានសិទ្ធិបញ្ចុះតម្លៃ'
                    : 'Not permitted'}
              </span>
            </div>
            {cartTotals.itemDiscountUsd > 0 && (
              <div className="flex items-center justify-between text-[11px] text-amber-700 dark:text-amber-300 tabular-nums">
                <span>
                  {locale === 'km' ? 'បញ្ចុះតាមមុខទំនិញរួច៖' : 'Per-item discounts:'}{' '}
                  <strong>-{formatMoney(cartTotals.itemDiscountUsd, 'USD')}</strong>
                </span>
                <span>
                  {locale === 'km' ? 'សរុបបញ្ចុះ៖' : 'Total saved:'}{' '}
                  <strong>-{formatMoney(cartTotals.discountUsd, 'USD')}</strong>
                </span>
              </div>
            )}
            <div className="grid grid-cols-2 gap-1.5">
              <select
                disabled={!canDiscount}
                value={activeCart.discountType}
                onChange={(e) =>
                  onUpdateCart((cart) => ({
                    ...cart,
                    discountType: e.target.value as PosDiscountType,
                    discountValue: e.target.value === 'NONE' ? '0' : cart.discountValue,
                  }))
                }
                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100 disabled:opacity-50"
              >
                <option value="NONE">{locale === 'km' ? 'គ្មាន' : 'None'}</option>
                <option value="PERCENTAGE">
                  {locale === 'km' ? 'ភាគរយ (%)' : 'Percentage (%)'}
                </option>
                <option value="FIXED_AMOUNT">
                  {locale === 'km'
                    ? `ចំនួនថេរ (${activeCart.currencyCode === 'KHR' ? 'រៀល' : 'ដុល្លារ'})`
                    : `Fixed (${activeCart.currencyCode})`}
                </option>
              </select>
              <input
                type="number"
                min={0}
                step="0.01"
                disabled={!canDiscount || activeCart.discountType === 'NONE'}
                value={activeCart.discountValue}
                onChange={(e) =>
                  onUpdateCart((cart) => ({ ...cart, discountValue: e.target.value }))
                }
                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100 tabular-nums disabled:opacity-50"
              />
            </div>
            {!discountCapAllowed && (
              <p className="text-xs text-rose-600 dark:text-red-400">{discountCapErrorText}</p>
            )}
            <input
              value={activeCart.notes}
              onChange={(e) => onUpdateCart((cart) => ({ ...cart, notes: e.target.value }))}
              placeholder={
                locale === 'km'
                  ? 'កំណត់សម្គាល់វិក្កយបត្រ (ស្រេចចិត្ត)...'
                  : 'Invoice notes (optional)...'
              }
              className="w-full min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100"
            />
          </div>
        )}

        {/* Crisp Total Payable Bar */}
        <div className="rounded-xl bg-[#0F2936] dark:bg-slate-950 px-3.5 py-2 flex items-center justify-between gap-3 text-white tabular-nums">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-white">
              {locale === 'km' ? 'សរុបត្រូវបង់' : 'Total Payable'}
            </p>
            <p className="text-[11px] text-slate-300 truncate">
              {activeCart.priceType === 'WHOLESALE'
                ? locale === 'km'
                  ? 'លក់ដុំ'
                  : 'Wholesale'
                : locale === 'km'
                  ? 'លក់រាយ'
                  : 'Retail'}{' '}
              · 1$ = ៛{fxRate.toLocaleString()}
            </p>
          </div>
          <div className="text-right shrink-0">
            <p className="text-lg sm:text-xl font-bold leading-tight text-white">
              {formatMoney(cartTotals.totalUsd, 'USD')}
            </p>
            <p className="text-[11px] font-medium text-teal-200">
              {formatMoney(cartTotals.totalKhr, 'KHR')}
            </p>
          </div>
        </div>

        {/* Cancel Cart Confirmation Guard */}
        {confirmClearOpen && !isEmpty && (
          <div className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-900 flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-rose-800 dark:text-rose-200">
              {locale === 'km'
                ? 'បោះបង់ និងសម្អាតកន្ត្រកនេះមែនទេ?'
                : 'Clear all items in this cart?'}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmClearOpen(false)}
                className="min-h-[32px] px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 font-medium cursor-pointer"
              >
                {locale === 'km' ? 'ទេ' : 'No'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmClearOpen(false);
                  onCancelCart();
                }}
                className="min-h-[32px] px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
              >
                {locale === 'km' ? 'បាទ/ចាស លុប' : 'Yes, Clear'}
              </button>
            </div>
          </div>
        )}

        {/* Checkout Action Dock: Clear Primary vs Secondary Hierarchy */}
        <div className="space-y-1.5 sm:space-y-0 sm:grid sm:grid-cols-[0.8fr_0.8fr_1.2fr_1.2fr] sm:gap-1.5">
          <div className="grid grid-cols-2 gap-1.5 sm:contents">
            <button
              type="button"
              disabled={isEmpty || submitting}
              onClick={onHoldCart}
              className="min-h-[36px] sm:min-h-[42px] inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/90 dark:border-amber-800 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 disabled:opacity-45 cursor-pointer whitespace-nowrap transition-colors"
            >
              <PauseCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{holdCartLabel}</span>
            </button>

            <button
              type="button"
              disabled={isEmpty || submitting}
              onClick={() => setConfirmClearOpen(true)}
              className="min-h-[36px] sm:min-h-[42px] inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200/90 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/40 disabled:opacity-45 cursor-pointer whitespace-nowrap transition-colors"
            >
              <XCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{locale === 'km' ? 'បោះបង់' : 'Cancel'}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5 sm:contents">
            <button
              type="button"
              disabled={isEmpty || submitting}
              onClick={onOpenPaymentModal}
              className="min-h-[44px] sm:min-h-[42px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-xs sm:text-[13px] font-bold shadow-xs disabled:opacity-45 cursor-pointer whitespace-nowrap transition-colors"
            >
              <CreditCard className="w-4 h-4 shrink-0" />
              <span className="truncate">{payButtonLabel}</span>
            </button>

            <button
              type="button"
              disabled={isEmpty || submitting}
              onClick={onQuickPrintCheckout}
              title={locale === 'km' ? 'បោះពុម្ព & គិតលុយ' : 'Print & Pay'}
              className="min-h-[44px] sm:min-h-[42px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#0F2936] hover:bg-[#173A4C] dark:bg-teal-700 dark:hover:bg-teal-600 text-white text-xs font-semibold shadow-xs disabled:opacity-45 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Printer className="w-4 h-4 shrink-0" />
              <span className="truncate">
                {locale === 'km' ? 'បោះពុម្ពគិតលុយ' : 'Print & Pay'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
