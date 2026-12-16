import React, { useMemo, useState } from 'react';
import {
  Barcode,
  ChevronLeft,
  ChevronRight,
  Layers,
  PackageOpen,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { formatMoney, roundKhr } from '@/src/lib/utils/currency';
import {
  getPrimaryProductImage,
  getProductInitials,
  getProductStockSummary,
  type PosCategorySummary,
} from '@/src/lib/utils/posTerminal';
import type {
  Locale,
  PosPriceType,
  PosUserPreferenceRecord,
  ProductRecord,
  ProductVariantRecord,
} from '@/src/types/domain';

interface PosCatalogPaneProps {
  locale: Locale;
  loading: boolean;
  layoutMode: PosUserPreferenceRecord['layoutMode'];
  priceType: PosPriceType;
  fxRate: number;
  totalProductCount: number;
  categories: PosCategorySummary[];
  selectedCategoryId: string;
  onSelectCategory: (categoryId: string) => void;
  searchTerm: string;
  onSearchChange: (value: string) => void;
  categorySearchTerm: string;
  onCategorySearchChange: (value: string) => void;
  scanInput: string;
  onScanInputChange: (value: string) => void;
  onScanSubmit: (e: React.FormEvent) => void;
  pagedProducts: ProductRecord[];
  totalFilteredCount: number;
  currentPage: number;
  totalPages: number;
  onPageChange: (nextPage: number) => void;
  onAddVariant: (product: ProductRecord, variant: ProductVariantRecord) => void;
  onOpenVariantPicker: (product: ProductRecord) => void;
  onClearFilters: () => void;
  addToCartLabel?: string;
  selectOptionLabel?: string;
}

function ProductMediaTile({
  product,
  locale,
  compact = false,
}: {
  product: ProductRecord;
  locale: Locale;
  compact?: boolean;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const imageUrl = getPrimaryProductImage(product);
  const productName = locale === 'km' ? product.nameKm : product.nameEn;
  const initials = getProductInitials(product.nameEn, product.nameKm);
  const activeOptionCount = (product.variants ?? []).filter((v) => v.isActive).length;

  if (imageUrl && !imgFailed) {
    return (
      <img
        src={imageUrl}
        alt={productName}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setImgFailed(true)}
        className="w-full h-full object-cover transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.03]"
      />
    );
  }

  return (
    <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-slate-100/80 via-slate-50 to-teal-50/40 dark:from-slate-800/90 dark:via-slate-900 dark:to-teal-950/35 select-none px-2">
      <div
        className={`flex items-center justify-center rounded-xl bg-white/85 dark:bg-slate-800/85 border border-slate-200/70 dark:border-slate-700/70 text-slate-600 dark:text-slate-300 font-bold tracking-tight shadow-2xs ${
          compact ? 'w-9 h-9 text-xs' : 'w-12 h-12 text-base'
        }`}
      >
        {initials}
      </div>
      {!compact && activeOptionCount > 1 && (
        <span className="mt-1.5 text-[10px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
          {locale === 'km' ? `${activeOptionCount} ជម្រើស` : `${activeOptionCount} options`}
        </span>
      )}
    </div>
  );
}

function StockStatusText({
  product,
  locale,
}: {
  product: ProductRecord;
  locale: Locale;
}) {
  const stock = getProductStockSummary(product);

  if (stock.status === 'OUT_OF_STOCK') {
    return (
      <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
        {locale === 'km' ? 'អស់ស្តុក · 0' : 'Out · 0'}
      </span>
    );
  }

  if (stock.status === 'LOW_STOCK') {
    return (
      <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 tabular-nums whitespace-nowrap">
        {locale === 'km'
          ? `ស្តុកទាប · ${stock.totalAvailablePcs}`
          : `Low · ${stock.totalAvailablePcs}`}
      </span>
    );
  }

  return (
    <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
      {locale === 'km'
        ? `ស្តុក · ${stock.totalAvailablePcs}`
        : `Stock · ${stock.totalAvailablePcs}`}
    </span>
  );
}

export function PosCatalogPane({
  locale,
  loading,
  layoutMode,
  priceType,
  fxRate,
  totalProductCount,
  categories,
  selectedCategoryId,
  onSelectCategory,
  searchTerm,
  onSearchChange,
  categorySearchTerm,
  onCategorySearchChange,
  scanInput,
  onScanInputChange,
  onScanSubmit,
  pagedProducts,
  totalFilteredCount,
  currentPage,
  totalPages,
  onPageChange,
  onAddVariant,
  onOpenVariantPicker,
  onClearFilters,
  addToCartLabel,
  selectOptionLabel,
}: PosCatalogPaneProps) {
  const isWholesale = priceType === 'WHOLESALE';
  const resolvedAddLabel = addToCartLabel ?? (locale === 'km' ? 'បន្ថែម' : 'Add');
  const resolvedSelectLabel =
    selectOptionLabel ?? (locale === 'km' ? 'ជ្រើសជម្រើស' : 'Options');

  const visibleCategories = useMemo(() => {
    const q = categorySearchTerm.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter((c) => c.name.toLowerCase().includes(q));
  }, [categories, categorySearchTerm]);

  const handleCardQuickTap = (product: ProductRecord, activeVars: ProductVariantRecord[]) => {
    if (activeVars.length === 1 && activeVars[0]) {
      onAddVariant(product, activeVars[0]);
    } else if (activeVars.length > 1) {
      onOpenVariantPicker(product);
    }
  };

  return (
    <div className="space-y-3">
      {/* Minimal Retail Search + Category Filter Toolbar */}
      <div className="space-y-2">
        {/* Mobile Quick Barcode Scan */}
        <form
          onSubmit={onScanSubmit}
          className="lg:hidden flex items-center gap-2 px-3 min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-[#087F75]/45 dark:border-teal-500/45 focus-within:border-[#087F75] focus-within:ring-2 focus-within:ring-[#087F75]/15 transition-colors"
        >
          <Barcode className="w-4 h-4 text-[#087F75] dark:text-teal-400 shrink-0" />
          <input
            type="text"
            value={scanInput}
            onChange={(e) => onScanInputChange(e.target.value)}
            aria-label={locale === 'km' ? 'ស្កេន Barcode ឬ SKU' : 'Scan Barcode or SKU'}
            placeholder={
              locale === 'km'
                ? 'ស្កេន Barcode ឬ SKU រួច Enter...'
                : 'Scan Barcode / SKU & press Enter...'
            }
            className="w-full min-w-0 bg-transparent text-xs sm:text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
          />
          {scanInput && (
            <button
              type="button"
              onClick={() => onScanInputChange('')}
              aria-label="Clear barcode"
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </form>

        {/* Unified Search Bar Row */}
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <div className="sm:col-span-8 flex items-center gap-2 px-3 min-h-[40px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 focus-within:border-[#087F75] focus-within:ring-2 focus-within:ring-[#087F75]/15 transition-colors">
            <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
            <input
              type="text"
              role="searchbox"
              value={searchTerm}
              onChange={(e) => onSearchChange(e.target.value)}
              aria-label={locale === 'km' ? 'ស្វែងរកផលិតផល' : 'Search products'}
              placeholder={
                locale === 'km'
                  ? 'ស្វែងរកលេខកូដ ឈ្មោះផលិតផល ឬ SKU...'
                  : 'Search product code, SKU, or name...'
              }
              className="w-full min-w-0 bg-transparent text-xs sm:text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear product search"
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="sm:col-span-4 flex items-center gap-2 px-3 min-h-[40px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 focus-within:border-[#087F75] focus-within:ring-2 focus-within:ring-[#087F75]/15 transition-colors">
            <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
            <input
              type="text"
              role="searchbox"
              value={categorySearchTerm}
              onChange={(e) => onCategorySearchChange(e.target.value)}
              aria-label={locale === 'km' ? 'ស្វែងរកប្រភេទទំនិញ' : 'Search categories'}
              placeholder={locale === 'km' ? 'តម្រងប្រភេទ...' : 'Filter category...'}
              className="w-full min-w-0 bg-transparent text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
            />
            {categorySearchTerm && (
              <button
                type="button"
                onClick={() => onCategorySearchChange('')}
                aria-label="Clear category search"
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Clean Horizontal Category Tabs */}
        <div
          role="tablist"
          aria-label={locale === 'km' ? 'ប្រភេទទំនិញ' : 'Product categories'}
          className="flex items-center gap-1.5 overflow-x-auto pb-0.5 min-w-0"
        >
          <button
            type="button"
            onClick={() => {
              onSelectCategory('ALL');
              onCategorySearchChange('');
            }}
            className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              selectedCategoryId === 'ALL'
                ? 'bg-[#087F75] text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <span>{locale === 'km' ? 'ទាំងអស់' : 'All'}</span>
            <span className="tabular-nums opacity-80">({totalProductCount})</span>
          </button>

          {visibleCategories.map((cat) => {
            const isSelected = selectedCategoryId === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => onSelectCategory(isSelected ? 'ALL' : cat.id)}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[#087F75] text-white'
                    : 'bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <span>{cat.name}</span>
                <span className="ml-1.5 opacity-75 tabular-nums">({cat.count})</span>
              </button>
            );
          })}

          {visibleCategories.length === 0 && (
            <span className="px-2 py-1 text-xs text-slate-500 dark:text-slate-400">
              {locale === 'km' ? 'គ្មានប្រភេទត្រូវគ្នា' : 'No matching category'}
            </span>
          )}
        </div>
      </div>

      {/* Skeleton / Empty / Minimal Retail Product Grid or List */}
      {loading && totalProductCount === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 overflow-hidden animate-pulse"
            >
              <div className="aspect-[4/3] bg-slate-100 dark:bg-slate-800" />
              <div className="p-3 space-y-2">
                <div className="h-3 w-2/3 rounded bg-slate-100 dark:bg-slate-800" />
                <div className="h-4 w-5/6 rounded bg-slate-200 dark:bg-slate-700" />
                <div className="pt-2 flex justify-between">
                  <div className="h-4 w-16 rounded bg-slate-200 dark:bg-slate-700" />
                  <div className="h-4 w-14 rounded bg-slate-100 dark:bg-slate-800" />
                </div>
                <div className="h-9 w-full rounded-lg bg-slate-100 dark:bg-slate-800" />
              </div>
            </div>
          ))}
        </div>
      ) : pagedProducts.length === 0 ? (
        <div className="py-14 px-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 text-center space-y-3">
          <PackageOpen className="w-8 h-8 mx-auto text-slate-400" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              {locale === 'km' ? 'រកមិនឃើញផលិតផលត្រូវគ្នាទេ' : 'No matching products found'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {locale === 'km'
                ? 'សូមសាកល្បងប្តូរពាក្យស្វែងរក ឬជ្រើសរើសប្រភេទទំនិញទាំងអស់។'
                : 'Try adjusting your search query or switching back to all categories.'}
            </p>
          </div>
          {(searchTerm.trim() !== '' ||
            categorySearchTerm.trim() !== '' ||
            selectedCategoryId !== 'ALL') && (
            <button
              type="button"
              onClick={onClearFilters}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {locale === 'km' ? 'សម្អាតតម្រង' : 'Clear filters'}
            </button>
          )}
        </div>
      ) : layoutMode === 'GRID' ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {pagedProducts.map((product) => {
            const activeVars = (product.variants ?? []).filter((v) => v.isActive);
            const displayUsd = isWholesale ? product.wholesalePriceUsd : product.retailPriceUsd;
            const displayKhr = isWholesale ? product.wholesalePriceKhr : product.retailPriceKhr;
            const resolvedKhr = displayKhr || roundKhr(displayUsd * fxRate);
            const productName = locale === 'km' ? product.nameKm : product.nameEn;
            const categoryLabel =
              (locale === 'km'
                ? product.categoryNameKm || product.categoryNameEn
                : product.categoryNameEn || product.categoryNameKm) || 'General';
            const canTapCard = activeVars.length > 0;

            return (
              <article
                key={product.id}
                className="group rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 hover:border-[#087F75]/60 dark:hover:border-teal-500/50 overflow-hidden flex flex-col transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:shadow-sm"
              >
                {/* Tappable Crisp 4:3 Image Header */}
                <button
                  type="button"
                  disabled={!canTapCard}
                  onClick={() => handleCardQuickTap(product, activeVars)}
                  className={`aspect-[4/3] w-full bg-slate-50 dark:bg-slate-800/70 overflow-hidden border-b border-slate-100 dark:border-slate-800 text-left ${
                    canTapCard ? 'cursor-pointer' : 'cursor-default'
                  }`}
                >
                  <ProductMediaTile product={product} locale={locale} />
                </button>

                {/* Card Body */}
                <div className="p-2.5 sm:p-3 flex-1 flex flex-col justify-between gap-2">
                  <div className="space-y-0.5">
                    <p className="text-[10px] sm:text-[11px] text-slate-400 dark:text-slate-500 truncate">
                      <span>{categoryLabel}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono">{product.sku}</span>
                    </p>
                    <h3 className="text-xs sm:text-[13px] font-semibold leading-snug text-slate-800 dark:text-slate-100 line-clamp-2 min-h-[2.2rem]">
                      {productName}
                    </h3>
                  </div>

                  <div className="space-y-2">
                    {/* Dual Currency USD / KHR + Unboxed Stock */}
                    <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 flex items-end justify-between gap-1.5">
                      <div className="tabular-nums min-w-0">
                        <p className="text-sm sm:text-base font-bold text-[#087F75] dark:text-teal-400 leading-tight truncate">
                          {formatMoney(displayUsd, 'USD')}
                        </p>
                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                          {formatMoney(resolvedKhr, 'KHR')}
                        </p>
                      </div>
                      <StockStatusText product={product} locale={locale} />
                    </div>

                    {/* Minimal Touch-Accessible Action Button */}
                    {activeVars.length === 1 && activeVars[0] ? (
                      <button
                        type="button"
                        onClick={() => onAddVariant(product, activeVars[0]!)}
                        className="w-full min-h-[40px] lg:min-h-[34px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200/85 dark:border-slate-700 hover:bg-[#087F75] hover:border-[#087F75] hover:text-white dark:hover:bg-[#087F75] dark:hover:border-[#087F75] text-slate-700 dark:text-slate-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{resolvedAddLabel}</span>
                      </button>
                    ) : activeVars.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => onOpenVariantPicker(product)}
                        className="w-full min-h-[40px] lg:min-h-[34px] px-2.5 py-1 rounded-lg bg-teal-50/50 dark:bg-teal-950/30 border border-[#087F75]/30 dark:border-teal-500/40 hover:bg-[#087F75] hover:border-[#087F75] hover:text-white dark:hover:bg-[#087F75] dark:hover:border-[#087F75] text-[#087F75] dark:text-teal-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer whitespace-nowrap"
                      >
                        <Layers className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          {resolvedSelectLabel} ({activeVars.length})
                        </span>
                      </button>
                    ) : (
                      <div className="w-full min-h-[40px] lg:min-h-[34px] px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-400 dark:text-slate-500 inline-flex items-center justify-center">
                        {locale === 'km' ? 'មិនទាន់មាន Variant' : 'No active variants'}
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* Refined List View */
        <div className="space-y-2">
          {pagedProducts.map((product) => {
            const activeVars = (product.variants ?? []).filter((v) => v.isActive);
            const displayUsd = isWholesale ? product.wholesalePriceUsd : product.retailPriceUsd;
            const displayKhr = isWholesale ? product.wholesalePriceKhr : product.retailPriceKhr;
            const resolvedKhr = displayKhr || roundKhr(displayUsd * fxRate);
            const productName = locale === 'km' ? product.nameKm : product.nameEn;
            const categoryLabel =
              (locale === 'km'
                ? product.categoryNameKm || product.categoryNameEn
                : product.categoryNameEn || product.categoryNameKm) || 'General';

            return (
              <article
                key={product.id}
                className="group rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 hover:border-[#087F75]/55 dark:hover:border-slate-700 p-2.5 sm:p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="w-14 h-14 rounded-lg bg-slate-50 dark:bg-slate-800/70 overflow-hidden shrink-0 border border-slate-200/80 dark:border-slate-700/70">
                    <ProductMediaTile product={product} locale={locale} compact />
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-[11px] text-slate-400 dark:text-slate-500 truncate">
                      <span>{categoryLabel}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono">{product.sku}</span>
                    </p>
                    <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">
                      {productName}
                    </h3>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pt-0.5">
                      <span className="text-xs sm:text-sm font-bold text-[#087F75] dark:text-teal-400 tabular-nums">
                        {formatMoney(displayUsd, 'USD')} · {formatMoney(resolvedKhr, 'KHR')}
                      </span>
                      <StockStatusText product={product} locale={locale} />
                    </div>
                  </div>
                </div>

                <div className="flex items-center sm:justify-end shrink-0">
                  {activeVars.length === 1 && activeVars[0] ? (
                    <button
                      type="button"
                      onClick={() => onAddVariant(product, activeVars[0]!)}
                      className="w-full sm:w-auto min-h-[40px] lg:min-h-[34px] px-4 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200/85 dark:border-slate-700 hover:bg-[#087F75] hover:border-[#087F75] hover:text-white dark:hover:bg-[#087F75] text-slate-700 dark:text-slate-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5 shrink-0" />
                      <span>{resolvedAddLabel}</span>
                    </button>
                  ) : activeVars.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => onOpenVariantPicker(product)}
                      className="w-full sm:w-auto min-h-[40px] lg:min-h-[34px] px-4 py-1.5 rounded-lg bg-teal-50/50 dark:bg-teal-950/30 border border-[#087F75]/30 dark:border-teal-500/40 hover:bg-[#087F75] hover:border-[#087F75] hover:text-white dark:hover:bg-[#087F75] text-[#087F75] dark:text-teal-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Layers className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {resolvedSelectLabel} ({activeVars.length})
                      </span>
                    </button>
                  ) : (
                    <span className="text-xs text-slate-400 dark:text-slate-500">
                      {locale === 'km' ? 'គ្មាន Variant' : 'No variants'}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Compact Minimal Pagination Bar */}
      {totalFilteredCount > 0 && (
        <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/80 flex items-center justify-between gap-3">
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {locale === 'km'
              ? `សរុប ${totalFilteredCount} មុខទំនិញ`
              : `${totalFilteredCount} items`}
          </p>

          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => onPageChange(Math.max(1, currentPage - 1))}
              aria-label={locale === 'km' ? 'ទំព័រមុន' : 'Previous page'}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-[#087F75] hover:text-[#087F75] disabled:opacity-45 disabled:hover:border-slate-200 disabled:hover:text-slate-500 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-4 h-4" />
              <span className="hidden sm:inline">{locale === 'km' ? 'មុន' : 'Prev'}</span>
            </button>

            <span className="px-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap">
              {currentPage} / {totalPages}
            </span>

            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
              aria-label={locale === 'km' ? 'ទំព័របន្ទាប់' : 'Next page'}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-[#087F75] hover:text-[#087F75] disabled:opacity-45 disabled:hover:border-slate-200 disabled:hover:text-slate-500 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <span className="hidden sm:inline">{locale === 'km' ? 'បន្ទាប់' : 'Next'}</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
