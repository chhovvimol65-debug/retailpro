import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  CreditCard,
  Minus,
  PauseCircle,
  Plus,
  Search,
  ShoppingCart,
  Tag,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { formatMoney } from '@/src/lib/utils/currency';
import type { PosCartTab } from '@/src/lib/utils/posTerminal';
import type { PosCheckoutCalculation } from '@/src/lib/utils/sales';
import type {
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
  allowWholesalePrice: boolean;
  canDiscount: boolean;
  maxDiscountPct: number;
  maxDiscountUsd: number;
  discountCapAllowed: boolean;
  discountCapErrorText: string;
  cartTotals: PosCheckoutCalculation;
  holdCartLabel: string;
  payButtonLabel: string;
  onSelectCart: (localId: string) => void;
  onCloseCart: (localId: string) => void;
  onNewCart: () => void;
  onUpdateCart: (updater: (cart: PosCartTab) => PosCartTab) => void;
  onHoldCart: () => void;
  onOpenPaymentModal: () => void;
  onSearchCustomers?: (query: string) => void;
}

export function PosCartPane({
  locale,
  carts,
  activeCart,
  customers,
  selectedCustomer,
  allowWholesalePrice,
  canDiscount,
  maxDiscountPct,
  maxDiscountUsd,
  discountCapAllowed,
  discountCapErrorText,
  cartTotals,
  holdCartLabel,
  payButtonLabel,
  onSelectCart,
  onCloseCart,
  onNewCart,
  onUpdateCart,
  onHoldCart,
  onOpenPaymentModal,
  onSearchCustomers,
}: PosCartPaneProps) {
  const [showExtras, setShowExtras] = useState(
    () => activeCart.discountType !== 'NONE' || activeCart.notes.trim().length > 0,
  );
  const [showCustomerSearch, setShowCustomerSearch] = useState(false);
  const [customerQuery, setCustomerQuery] = useState('');

  const itemCount = activeCart.items.reduce((sum, it) => sum + it.quantityPcs, 0);
  const hasActiveDiscountOrNote =
    activeCart.discountType !== 'NONE' || activeCart.notes.trim().length > 0;
  const extrasExpanded = showExtras || hasActiveDiscountOrNote;

  return (
    <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
      {/* Multi-Cart Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-3 border-b border-slate-200 dark:border-slate-800">
        {carts.map((c) => {
          const isActive = c.localId === activeCart.localId;
          const count = c.items.reduce((s, it) => s + it.quantityPcs, 0);
          return (
            <div
              key={c.localId}
              className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium shrink-0 whitespace-nowrap transition-colors ${
                isActive
                  ? 'bg-teal-700 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700/70'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectCart(c.localId)}
                className="cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
                <span>{c.label}</span>
                {count > 0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded text-[11px] font-semibold tabular-nums ${
                      isActive ? 'bg-black/20 text-white' : 'bg-slate-200/80 dark:bg-slate-700'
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
                  aria-label={`Close ${c.label}`}
                  className="p-0.5 opacity-75 hover:opacity-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={onNewCart}
          className="min-h-[38px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0 whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{locale === 'km' ? 'កន្ត្រកថ្មី' : 'New Cart'}</span>
        </button>
      </div>

      {/* Customer & Pricing Controls */}
      <div className="space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <div className="sm:col-span-6 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5" />
                {locale === 'km' ? 'អតិថិជន' : 'Customer'}
              </span>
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
                  title={locale === 'km' ? 'ស្វែងរកអតិថិជន' : 'Search customers'}
                  aria-label={locale === 'km' ? 'ស្វែងរកអតិថិជន' : 'Search customers'}
                  className="text-[11px] font-medium text-teal-700 dark:text-teal-400 inline-flex items-center gap-1 hover:underline cursor-pointer"
                >
                  <Search className="w-3 h-3" />
                  <span>{locale === 'km' ? 'ស្វែងរក' : 'Find'}</span>
                </button>
              )}
            </div>
            {showCustomerSearch && onSearchCustomers && (
              <input
                type="search"
                value={customerQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setCustomerQuery(val);
                  onSearchCustomers(val);
                }}
                placeholder={
                  locale === 'km'
                    ? 'ឈ្មោះ កូដ ឬលេខទូរស័ព្ទ...'
                    : 'Name, code, or phone...'
                }
                className="w-full min-h-[34px] px-2.5 py-1 rounded-lg border border-teal-700/35 dark:border-teal-500/40 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-700"
              />
            )}
            <select
              aria-label={locale === 'km' ? 'អតិថិជន' : 'Customer'}
              value={activeCart.customerId}
              onChange={(e) => {
                const cid = e.target.value;
                const cust = customers.find((x) => x.id === cid);
                onUpdateCart((cart) => ({
                  ...cart,
                  customerId: cid,
                  priceType:
                    cust && cust.customerType === 'WHOLESALE' && allowWholesalePrice
                      ? 'WHOLESALE'
                      : cart.priceType,
                }));
              }}
              className="w-full min-h-[40px] px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="">
                {locale === 'km' ? 'អតិថិជនទូទៅ (Walk-in)' : 'Walk-in (Full Payment)'}
              </option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.customerCode} · {locale === 'km' ? c.nameKm : c.nameEn}
                </option>
              ))}
            </select>
          </div>

          <label className="sm:col-span-3 block space-y-1">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 block">
              {locale === 'km' ? 'ប្រភេទតម្លៃ' : 'Price'}
            </span>
            <select
              value={activeCart.priceType}
              onChange={(e) =>
                onUpdateCart((cart) => ({
                  ...cart,
                  priceType: e.target.value as PosPriceType,
                }))
              }
              className="w-full min-h-[40px] px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="RETAIL">{locale === 'km' ? 'លក់រាយ' : 'Retail'}</option>
              {allowWholesalePrice && (
                <option value="WHOLESALE">{locale === 'km' ? 'លក់ដុំ' : 'Wholesale'}</option>
              )}
            </select>
          </label>

          <label className="sm:col-span-3 block space-y-1">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 block">
              {locale === 'km' ? 'រូបិយប័ណ្ណ' : 'Currency'}
            </span>
            <select
              value={activeCart.currencyCode}
              onChange={(e) =>
                onUpdateCart((cart) => ({
                  ...cart,
                  currencyCode: e.target.value as CurrencyCode,
                }))
              }
              className="w-full min-h-[40px] px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="USD">USD ($)</option>
              <option value="KHR">KHR (៛)</option>
            </select>
          </label>
        </div>

        {selectedCustomer && (
          <div className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-xs flex flex-wrap justify-between gap-2 tabular-nums">
            <span className="text-slate-600 dark:text-slate-300">
              {locale === 'km' ? 'ជំពាក់បច្ចុប្បន្ន៖ ' : 'Balance: '}
              <strong className="text-amber-700 dark:text-amber-400">
                {formatMoney(selectedCustomer.outstandingBalanceUsd, 'USD')}
              </strong>
            </span>
            <span className="text-slate-600 dark:text-slate-300">
              {locale === 'km' ? 'ឥណទាននៅសល់៖ ' : 'Avail. Credit: '}
              <strong className="text-emerald-700 dark:text-emerald-400">
                {formatMoney(selectedCustomer.availableCreditUsd, 'USD')}
              </strong>
            </span>
          </div>
        )}
      </div>

      {/* Cart Line Items */}
      <div className="border-t border-slate-200 dark:border-slate-800 pt-2">
        <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 pb-2">
          <span>
            {locale === 'km' ? 'បញ្ជីទំនិញក្នុងកន្ត្រក' : 'Cart Items'}
          </span>
          <span className="tabular-nums font-medium">
            {itemCount} {locale === 'km' ? 'ឯកតា' : itemCount === 1 ? 'item' : 'items'}
          </span>
        </div>

        {activeCart.items.length === 0 ? (
          <div className="py-10 px-4 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-1.5">
            <ShoppingCart className="w-6 h-6 mx-auto text-slate-300 dark:text-slate-600" />
            <p className="font-medium text-slate-600 dark:text-slate-300">
              {locale === 'km' ? 'កន្ត្រកទំនេរ' : 'Cart is empty'}
            </p>
            <p>
              {locale === 'km'
                ? 'ចុចលើទំនិញ ឬស្កេន Barcode ដើម្បីបន្ថែម'
                : 'Tap a product or scan a barcode to start billing'}
            </p>
          </div>
        ) : (
          <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 pr-1">
            {activeCart.items.map((item, idx) => {
              const computed = cartTotals.lines[idx];
              const lineTotalUsd = computed?.lineTotalUsd ?? 0;
              const unitUsd = computed?.unitPriceUsd ?? 0;

              return (
                <div
                  key={item.variantId}
                  className="py-3 first:pt-1 last:pb-1 flex flex-col gap-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {locale === 'km' ? item.productNameKm : item.productNameEn}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate tabular-nums">
                        <span className="font-mono">{item.sku}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{item.variantLabel}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{formatMoney(unitUsd, 'USD')}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateCart((cart) => ({
                          ...cart,
                          items: cart.items.filter((x) => x.variantId !== item.variantId),
                        }))
                      }
                      aria-label={`Remove ${item.productNameEn}`}
                      className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    {/* Touch-friendly Quantity Stepper */}
                    <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => {
                          if (item.quantityPcs <= 1) {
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
                        className="w-9 h-9 inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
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
                        className="w-12 h-9 bg-white dark:bg-slate-900 border-x border-slate-200 dark:border-slate-700 text-xs font-semibold text-center tabular-nums focus:outline-none"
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
                        className="w-9 h-9 inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="text-right tabular-nums">
                      <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {formatMoney(lineTotalUsd, 'USD')}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {formatMoney(computed?.lineTotalKhr ?? 0, 'KHR')}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Collapsible Discount & Invoice Note */}
      <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
        <button
          type="button"
          onClick={() => setShowExtras((prev) => !prev)}
          className="w-full min-h-[36px] flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            <Tag className="w-3.5 h-3.5 text-slate-400" />
            <span>
              {locale === 'km' ? 'បញ្ចុះតម្លៃ និងកំណត់សម្គាល់' : 'Discount & Invoice Note'}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-slate-400">
            {cartTotals.discountUsd > 0 && (
              <span className="text-amber-700 dark:text-amber-400 font-semibold tabular-nums mr-1">
                -{formatMoney(cartTotals.discountUsd, 'USD')}
              </span>
            )}
            {extrasExpanded ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </span>
        </button>

        {extrasExpanded && (
          <div className="mt-2.5 space-y-2.5 pt-2">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>{locale === 'km' ? 'ដែនកំណត់សិទ្ធិបញ្ចុះតម្លៃ' : 'Discount Cap'}</span>
              <span className="tabular-nums">
                {canDiscount
                  ? `Max ${maxDiscountPct}% / ${formatMoney(maxDiscountUsd, 'USD')}`
                  : locale === 'km'
                    ? 'គ្មានសិទ្ធិបញ្ចុះតម្លៃ'
                    : 'Not permitted'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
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
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs disabled:opacity-50"
              >
                <option value="NONE">{locale === 'km' ? 'គ្មាន' : 'None'}</option>
                <option value="PERCENTAGE">{locale === 'km' ? 'ភាគរយ (%)' : 'Percentage (%)'}</option>
                <option value="FIXED_AMOUNT">
                  {locale === 'km'
                    ? `ចំនួនថេរ (${activeCart.currencyCode})`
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
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums disabled:opacity-50"
              />
            </div>
            {!discountCapAllowed && (
              <p className="text-xs text-red-600 dark:text-red-400">{discountCapErrorText}</p>
            )}
            <input
              value={activeCart.notes}
              onChange={(e) => onUpdateCart((cart) => ({ ...cart, notes: e.target.value }))}
              placeholder={
                locale === 'km' ? 'កំណត់សម្គាល់វិក្កយបត្រ (ស្រេចចិត្ត)...' : 'Invoice notes (optional)...'
              }
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </div>
        )}
      </div>

      {/* Totals Summary */}
      <div className="space-y-1.5 text-xs border-t border-slate-200 dark:border-slate-800 pt-3 tabular-nums">
        <div className="flex justify-between text-slate-600 dark:text-slate-400">
          <span>{locale === 'km' ? 'សរុបរង' : 'Subtotal'}</span>
          <span className="font-medium text-slate-800 dark:text-slate-200">
            {formatMoney(cartTotals.subtotalUsd, 'USD')}
          </span>
        </div>
        {cartTotals.discountUsd > 0 && (
          <div className="flex justify-between text-amber-700 dark:text-amber-400">
            <span>{locale === 'km' ? 'បញ្ចុះតម្លៃ' : 'Discount'}</span>
            <span className="font-medium">-{formatMoney(cartTotals.discountUsd, 'USD')}</span>
          </div>
        )}
        <div className="flex justify-between items-baseline pt-1.5 text-slate-900 dark:text-slate-100">
          <span className="text-sm font-semibold">{locale === 'km' ? 'សរុបត្រូវបង់' : 'Total Due'}</span>
          <div className="text-right">
            <p className="text-xl font-bold text-teal-700 dark:text-teal-400 leading-tight">
              {formatMoney(cartTotals.totalUsd, 'USD')}
            </p>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
              {formatMoney(cartTotals.totalKhr, 'KHR')}
            </p>
          </div>
        </div>
      </div>

      {/* Primary Action Row */}
      <div className="grid grid-cols-12 gap-2.5 pt-1">
        <button
          type="button"
          disabled={activeCart.items.length === 0}
          onClick={onHoldCart}
          className="col-span-5 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap transition-colors"
        >
          <PauseCircle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{holdCartLabel}</span>
        </button>

        <button
          type="button"
          disabled={activeCart.items.length === 0}
          onClick={onOpenPaymentModal}
          className="col-span-7 min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold disabled:opacity-50 cursor-pointer whitespace-nowrap transition-colors"
        >
          <CreditCard className="w-4 h-4 shrink-0" />
          <span>{payButtonLabel}</span>
          {activeCart.items.length > 0 && (
            <span className="tabular-nums opacity-95">
              · {formatMoney(cartTotals.totalUsd, 'USD')}
            </span>
          )}
        </button>
      </div>
    </div>
  );
}
