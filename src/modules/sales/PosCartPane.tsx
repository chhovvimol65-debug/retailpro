import React, { useEffect, useRef, useState } from 'react';
import {
  Barcode,
  Eye,
  CreditCard,
  Minus,
  MoreHorizontal,
  PauseCircle,
  Plus,
  Printer,
  Search,
  ShoppingCart,
  SlidersHorizontal,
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
  const [showOrderSettings, setShowOrderSettings] = useState(false);
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const [showCustomerSearch, setShowCustomerSearch] = useState(false);
  const [showCustomerDetails, setShowCustomerDetails] = useState(false);
  const [customerQuery, setCustomerQuery] = useState('');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [editingDiscountVariantId, setEditingDiscountVariantId] = useState<string | null>(null);
  const [showScanBar, setShowScanBar] = useState(false);

  const settingsContainerRef = useRef<HTMLDivElement | null>(null);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        setShowScanBar(true);
        window.requestAnimationFrame(() => {
          scanInputRef.current?.focus();
          scanInputRef.current?.select();
        });
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditable =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setShowScanBar(true);
        window.requestAnimationFrame(() => {
          scanInputRef.current?.focus();
          scanInputRef.current?.select();
        });
        return;
      }

      if (e.key === 'Escape') {
        setShowOrderSettings(false);
        setShowOverflowMenu(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [scanInputRef]);

  useEffect(() => {
    if (!showOrderSettings && !showOverflowMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        showOrderSettings &&
        settingsContainerRef.current &&
        !settingsContainerRef.current.contains(target)
      ) {
        setShowOrderSettings(false);
      }
      if (
        showOverflowMenu &&
        overflowMenuRef.current &&
        !overflowMenuRef.current.contains(target)
      ) {
        setShowOverflowMenu(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [showOrderSettings, showOverflowMenu]);

  const itemCount = activeCart.items.reduce((sum, it) => sum + it.quantityPcs, 0);
  const hasActiveDiscountOrNote =
    activeCart.discountType !== 'NONE' ||
    cartTotals.itemDiscountUsd > 0 ||
    activeCart.notes.trim().length > 0;
  const isEmpty = activeCart.items.length === 0;
  const activeSession = openSessions.find((s) => s.id === selectedCashSessionId) ?? null;
  const scanBarVisible = showScanBar || scanInput.trim().length > 0;
  const compactPriceLabel =
    activeCart.priceType === 'WHOLESALE'
      ? locale === 'km'
        ? 'ដុំ'
        : 'Wholesale'
      : locale === 'km'
        ? 'រាយ'
        : 'Retail';
  const compactCurrencySymbol = activeCart.currencyCode === 'KHR' ? '៛' : '$';

  return (
    <div
      className={`relative flex flex-col bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden ${className}`}
    >
      {/* Slim 2-Row Top Control Zone */}
      <div
        ref={settingsContainerRef}
        className="relative px-3 pt-2.5 pb-2 border-b border-slate-200/80 dark:border-slate-800 space-y-2 shrink-0 bg-white dark:bg-slate-900"
      >
        {/* Row 1: Multi-Cart Tabs + Compact Settings & Scan Triggers */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex-1 flex items-center gap-1.5 overflow-x-auto min-w-0">
            {carts.map((c) => {
              const isActive = c.localId === activeCart.localId;
              const count = c.items.reduce((s, it) => s + it.quantityPcs, 0);
              const cartLabel =
                locale === 'km' ? c.label.replace(/^Cart #(\d+)$/i, 'កន្ត្រក #$1') : c.label;
              return (
                <div
                  key={c.localId}
                  className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[13px] font-semibold shrink-0 whitespace-nowrap transition-colors ${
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
                        className={`text-xs font-bold tabular-nums ${
                          isActive ? 'text-teal-100' : 'text-[#087F75] dark:text-teal-400'
                        }`}
                      >
                        · {count}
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
              aria-label={locale === 'km' ? 'បង្កើតកន្ត្រកថ្មី' : 'New cart'}
              className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-[13px] font-medium text-slate-500 dark:text-slate-300 hover:border-[#087F75] hover:text-[#087F75] dark:hover:text-teal-300 shrink-0 whitespace-nowrap cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'ថ្មី' : 'New'}</span>
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setShowOrderSettings((prev) => !prev)}
              aria-expanded={showOrderSettings}
              aria-haspopup="dialog"
              title={locale === 'km' ? 'ការកំណត់ការលក់ និងវគ្គសាច់ប្រាក់' : 'Order & session settings'}
              aria-label={locale === 'km' ? 'ការកំណត់ការលក់' : 'Order settings'}
              className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                showOrderSettings || hasActiveDiscountOrNote || !discountCapAllowed
                  ? 'bg-teal-50 dark:bg-teal-950/50 border-[#087F75]/45 text-[#087F75] dark:text-teal-300'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-[#087F75]/50 hover:text-[#087F75]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>
                {compactPriceLabel} · {compactCurrencySymbol}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setShowScanBar((prev) => {
                  const next = !prev;
                  if (next) {
                    window.requestAnimationFrame(() => {
                      scanInputRef.current?.focus();
                    });
                  }
                  return next;
                });
              }}
              aria-expanded={scanBarVisible}
              aria-label={locale === 'km' ? 'ស្កេនបាកូដ' : 'Toggle barcode input'}
              title={locale === 'km' ? 'ស្កេនបាកូដ (F2)' : 'Scan barcode (F2)'}
              className={`min-w-[34px] min-h-[34px] inline-flex items-center justify-center rounded-lg border transition-colors cursor-pointer shrink-0 ${
                scanBarVisible
                  ? 'bg-[#087F75] border-[#087F75] text-white'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-[#087F75]/50 hover:text-[#087F75]'
              }`}
            >
              <Barcode className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Row 2: Clean Single Customer Selector Row */}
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
                className="w-full min-h-[40px] px-2 py-1 bg-transparent text-sm font-medium text-slate-800 dark:text-slate-100 focus:outline-none truncate"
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

            {selectedCustomer && (
              <button
                type="button"
                onClick={() => setShowCustomerDetails((prev) => !prev)}
                title={locale === 'km' ? 'មើលព័ត៌មានអតិថិជន' : 'View customer details'}
                aria-label={locale === 'km' ? 'មើលព័ត៌មានអតិថិជន' : 'View customer details'}
                className={`min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl border transition-colors shrink-0 cursor-pointer ${
                  showCustomerDetails
                    ? 'bg-slate-800 dark:bg-slate-700 border-slate-800 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-200 hover:border-[#087F75]/50'
                }`}
              >
                <Eye className="w-4 h-4" />
              </button>
            )}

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
            <div className="flex items-center gap-1.5 px-2.5 min-h-[38px] rounded-xl border border-[#087F75]/50 dark:border-teal-500/50 bg-white dark:bg-slate-950">
              <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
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
                className="w-full min-w-0 bg-transparent text-sm text-slate-800 dark:text-slate-100 focus:outline-none"
              />
              {customerQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomerQuery('');
                    onSearchCustomers('');
                  }}
                  aria-label={locale === 'km' ? 'សម្អាត' : 'Clear customer search'}
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {selectedCustomer && (showCustomerDetails || selectedCustomer.outstandingBalanceUsd > 0) && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span>
                {locale === 'km' ? 'ជំពាក់' : 'Balance'}{' '}
                <strong className="text-amber-600 dark:text-amber-400">
                  {formatMoney(selectedCustomer.outstandingBalanceUsd, 'USD')}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {locale === 'km' ? 'ឥណទាន' : 'Credit'}{' '}
                <strong className="text-emerald-600 dark:text-emerald-400">
                  {formatMoney(selectedCustomer.availableCreditUsd, 'USD')}
                </strong>
              </span>
              {showCustomerDetails && selectedCustomer.phone && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{selectedCustomer.phone}</span>
                </>
              )}
              {showCustomerDetails && selectedCustomer.facebookName && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{selectedCustomer.facebookName}</span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Collapsible Barcode Scan Bar (Opened via Icon or F2 / '/') */}
        {scanBarVisible && (
          <form
            onSubmit={onScanSubmit}
            className="flex items-center gap-1.5 px-2.5 min-h-[40px] rounded-xl bg-slate-50/80 dark:bg-slate-950 border border-[#087F75]/45 focus-within:bg-white dark:focus-within:bg-slate-950 focus-within:border-[#087F75] focus-within:ring-2 focus-within:ring-[#087F75]/15 transition-colors"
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
              className="w-full min-w-0 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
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
        )}

        {/* Expandable Order & Session Settings Popover (Desktop) / Bottom Sheet (Mobile) */}
        {showOrderSettings && (
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setShowOrderSettings(false);
              }
            }}
            className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-[1px] flex items-end justify-center lg:block lg:inset-auto lg:absolute lg:right-3 lg:top-12 lg:bg-transparent lg:backdrop-blur-none"
          >
            <div
              role="dialog"
              aria-label={locale === 'km' ? 'ការកំណត់ការលក់' : 'Order settings'}
              className="w-full max-w-md lg:w-80 max-h-[85vh] overflow-y-auto rounded-t-3xl lg:rounded-2xl bg-white dark:bg-slate-900 border-t lg:border border-slate-200 dark:border-slate-700 shadow-2xl p-4 pb-6 lg:pb-4 space-y-3.5"
            >
              <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto lg:hidden" />

              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
                  {locale === 'km' ? 'ការកំណត់ការលក់ & វគ្គសាច់ប្រាក់' : 'Order & Session Settings'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowOrderSettings(false)}
                  aria-label={locale === 'km' ? 'បិទ' : 'Close'}
                  className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Cash Session Selector */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Wallet className="w-3.5 h-3.5 text-[#087F75] dark:text-teal-400" />
                    <span>{locale === 'km' ? 'វគ្គសាច់ប្រាក់' : 'Cash Session'}</span>
                  </span>
                  {activeSession && (
                    <span className="font-mono text-slate-600 dark:text-slate-300">
                      {activeSession.registerCode}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <select
                    aria-label={locale === 'km' ? 'វគ្គសាច់ប្រាក់' : 'Cash session'}
                    value={selectedCashSessionId}
                    onChange={(e) => onSelectCashSession(e.target.value)}
                    className="flex-1 min-w-0 min-h-[40px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:border-[#087F75]"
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
                    onClick={() => {
                      setShowOrderSettings(false);
                      onOpenCashSessionModal();
                    }}
                    className="min-h-[40px] px-3 rounded-xl bg-teal-50 dark:bg-teal-950/70 border border-teal-200/80 dark:border-teal-800 text-[13px] font-semibold text-[#087F75] dark:text-teal-300 hover:bg-[#087F75] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {locale === 'km' ? 'បើកវគ្គ' : 'Open'}
                  </button>
                </div>
              </div>

              {/* Price Type & Currency Segmented Switches */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {locale === 'km' ? 'ប្រភេទតម្លៃ' : 'Price Mode'}
                  </p>
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateCart((cart) => ({ ...cart, priceType: 'RETAIL' }))
                      }
                      className={`min-h-[34px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        activeCart.priceType === 'RETAIL'
                          ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {locale === 'km' ? 'លក់រាយ' : 'Retail'}
                    </button>
                    {allowWholesalePrice && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateCart((cart) => ({ ...cart, priceType: 'WHOLESALE' }))
                        }
                        className={`min-h-[34px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                          activeCart.priceType === 'WHOLESALE'
                            ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {locale === 'km' ? 'លក់ដុំ' : 'Wholesale'}
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {locale === 'km' ? 'រូបិយប័ណ្ណ' : 'Currency'}
                  </p>
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateCart((cart) => ({ ...cart, currencyCode: 'USD' }))
                      }
                      className={`min-h-[34px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        activeCart.currencyCode === 'USD'
                          ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      USD ($)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateCart((cart) => ({ ...cart, currencyCode: 'KHR' }))
                      }
                      className={`min-h-[34px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        activeCart.currencyCode === 'KHR'
                          ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      KHR (៛)
                    </button>
                  </div>
                </div>
              </div>

              {/* Invoice Discount & Notes */}
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">
                    {locale === 'km' ? 'បញ្ចុះតម្លៃសរុបលើវិក្កយបត្រ' : 'Invoice Discount'}
                  </span>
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
                  <div className="flex items-center justify-between text-xs text-amber-700 dark:text-amber-300 tabular-nums">
                    <span>
                      {locale === 'km' ? 'បញ្ចុះតាមមុខទំនិញ៖' : 'Per-item:'}{' '}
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
                    className="min-h-[38px] px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-800 dark:text-slate-100 disabled:opacity-50"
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
                    className="min-h-[38px] px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-800 dark:text-slate-100 tabular-nums disabled:opacity-50"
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
                  className="w-full min-h-[38px] px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-800 dark:text-slate-100"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowOrderSettings(false)}
                className="w-full min-h-[42px] rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                {locale === 'km' ? 'រួចរាល់' : 'Done'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Middle Scrollable Zone: 2-Line Mobile Cards + Desktop Tabular Cart Ledger */}
      <div className="flex-1 min-h-[120px] overflow-y-auto">
        {isEmpty ? (
          <div className="h-full min-h-[120px] py-6 px-5 flex flex-col items-center justify-center text-center text-sm text-slate-500 dark:text-slate-400 space-y-1.5">
            <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400 dark:text-slate-500">
              <ShoppingCart className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              {locale === 'km' ? 'កន្ត្រកទំនេរ' : 'Cart is empty'}
            </p>
            <p className="leading-relaxed max-w-[270px] text-xs text-slate-400 dark:text-slate-500">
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
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 leading-snug truncate">
                          {locale === 'km' ? item.productNameKm : item.productNameEn}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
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
                        <span className="text-[13px] font-medium text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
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
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap ${
                            hasItemDiscount
                              ? 'bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300'
                              : isEditingDiscount
                                ? 'bg-[#087F75] text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          <Tag className="w-3 h-3 shrink-0" />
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
                          className="w-9 h-8 bg-white dark:bg-slate-900 border-x border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-slate-100 text-center tabular-nums focus:outline-none"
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

                      <div className="text-right tabular-nums shrink-0 min-w-[72px]">
                        {hasItemDiscount && (
                          <p className="text-xs text-slate-400 line-through leading-none">
                            {formatMoney(grossLineUsd, 'USD')}
                          </p>
                        )}
                        <p className="text-sm font-bold text-slate-900 dark:text-slate-100 leading-tight">
                          {formatMoney(lineTotalUsd, 'USD')}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 leading-tight">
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
              <thead className="sticky top-0 z-10 bg-slate-100/95 dark:bg-slate-800/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-700/80 text-slate-600 dark:text-slate-300 text-xs font-semibold">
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
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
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
                          <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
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
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap ${
                              hasItemDiscount
                                ? 'bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300'
                                : isEditingDiscount
                                  ? 'bg-[#087F75] text-white'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-teal-50 hover:text-[#087F75] dark:hover:bg-teal-950/40 dark:hover:text-teal-300'
                            }`}
                          >
                            <Tag className="w-3 h-3 shrink-0" />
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
                            className="w-10 lg:w-9 h-9 lg:h-7 bg-white dark:bg-slate-900 border-x border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-slate-100 text-center tabular-nums focus:outline-none"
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
                          <p className="text-xs text-slate-400 line-through">
                            {formatMoney(grossLineUsd, 'USD')}
                          </p>
                        )}
                        <p className="font-bold text-slate-900 dark:text-slate-100">
                          {formatMoney(lineTotalUsd, 'USD')}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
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

      {/* Pinned Clean Checkout Dock */}
      <div className="px-3.5 pt-2.5 pb-3 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/95 space-y-2 shrink-0">
        {/* Single-Line Quiet Metadata + Quick Discount/Note Trigger */}
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
            <span>
              {itemCount} {locale === 'km' ? 'មុខ' : 'pcs'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{compactPriceLabel}</span>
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

          <button
            type="button"
            onClick={() => setShowOrderSettings(true)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#087F75] dark:text-teal-400 hover:underline cursor-pointer shrink-0 whitespace-nowrap"
          >
            <Tag className="w-3.5 h-3.5 shrink-0" />
            <span>
              {hasActiveDiscountOrNote
                ? locale === 'km'
                  ? 'កែបញ្ចុះ / សម្គាល់'
                  : 'Edit Disc / Note'
                : locale === 'km'
                  ? 'បញ្ចុះតម្លៃ / សម្គាល់'
                  : 'Disc / Note'}
            </span>
          </button>
        </div>

        {!discountCapAllowed && (
          <p className="text-xs font-medium text-rose-600 dark:text-red-400">
            {discountCapErrorText}
          </p>
        )}

        {/* Crisp Total Payable Bar */}
        <div className="rounded-xl bg-[#0F2936] dark:bg-slate-950 px-3.5 py-2.5 flex items-center justify-between gap-3 text-white tabular-nums">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">
              {locale === 'km' ? 'សរុបត្រូវបង់' : 'Total Payable'}
            </p>
            <p className="text-xs text-slate-300 truncate">
              1$ = ៛{fxRate.toLocaleString()}
              {activeCart.notes.trim() ? ` · ${activeCart.notes.trim()}` : ''}
            </p>
          </div>
          <div className="text-right shrink-0">
            <p className="text-xl sm:text-2xl font-bold leading-tight text-white">
              {formatMoney(cartTotals.totalUsd, 'USD')}
            </p>
            <p className="text-xs font-medium text-teal-200">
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

        {/* Streamlined Action Dock: [⋯ Overflow] [Primary Pay] [Print & Pay] */}
        <div className="flex items-center gap-2">
          <div ref={overflowMenuRef} className="relative shrink-0">
            <button
              type="button"
              disabled={isEmpty || submitting}
              onClick={() => setShowOverflowMenu((prev) => !prev)}
              aria-expanded={showOverflowMenu}
              aria-haspopup="menu"
              aria-label={locale === 'km' ? 'សកម្មភាពផ្សេងទៀត' : 'More cart actions'}
              title={locale === 'km' ? 'ផ្អាក / បោះបង់' : 'Hold / Cancel'}
              className="min-w-[46px] min-h-[46px] inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-45 cursor-pointer transition-colors"
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>

            {showOverflowMenu && (
              <div
                role="menu"
                className="absolute bottom-full left-0 mb-2 w-56 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-1.5 space-y-1 z-40"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={isEmpty || submitting}
                  onClick={() => {
                    setShowOverflowMenu(false);
                    onHoldCart();
                  }}
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl text-left text-sm font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 inline-flex items-center gap-2.5 cursor-pointer transition-colors"
                >
                  <PauseCircle className="w-4 h-4 shrink-0" />
                  <span>{holdCartLabel}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowOverflowMenu(false);
                    setShowOrderSettings(true);
                  }}
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl text-left text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-2.5 cursor-pointer transition-colors"
                >
                  <Tag className="w-4 h-4 text-[#087F75] dark:text-teal-400 shrink-0" />
                  <span>
                    {locale === 'km' ? 'បញ្ចុះតម្លៃ / កំណត់សម្គាល់' : 'Discount & Note'}
                  </span>
                </button>

                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                <button
                  type="button"
                  role="menuitem"
                  disabled={isEmpty || submitting}
                  onClick={() => {
                    setShowOverflowMenu(false);
                    setConfirmClearOpen(true);
                  }}
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl text-left text-sm font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center gap-2.5 cursor-pointer transition-colors"
                >
                  <XCircle className="w-4 h-4 shrink-0" />
                  <span>{locale === 'km' ? 'បោះបង់កន្ត្រក' : 'Cancel Cart'}</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={isEmpty || submitting}
            onClick={onOpenPaymentModal}
            className="flex-[1.35] min-h-[46px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-base font-bold shadow-xs disabled:opacity-45 cursor-pointer whitespace-nowrap transition-colors"
          >
            <CreditCard className="w-4 h-4 shrink-0" />
            <span className="truncate">{payButtonLabel}</span>
          </button>

          <button
            type="button"
            disabled={isEmpty || submitting}
            onClick={onQuickPrintCheckout}
            title={locale === 'km' ? 'បោះពុម្ព & គិតលុយ' : 'Print & Pay'}
            className="flex-1 min-h-[46px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#0F2936] hover:bg-[#173A4C] dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-sm font-semibold shadow-xs disabled:opacity-45 cursor-pointer whitespace-nowrap transition-colors"
          >
            <Printer className="w-4 h-4 shrink-0" />
            <span className="truncate">
              {locale === 'km' ? 'បោះពុម្ពគិតលុយ' : 'Print & Pay'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
