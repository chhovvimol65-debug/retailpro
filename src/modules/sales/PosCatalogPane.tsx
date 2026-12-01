import React, { useState } from 'react';
import { Barcode, ChevronRight, PackageOpen, Plus, Search, X } from 'lucide-react';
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
  scanInput: string;
  onScanInputChange: (value: string) => void;
  onScanSubmit: (e: React.FormEvent) => void;
  scanInputRef: React.RefObject<HTMLInputElement | null>;
  filteredProducts: ProductRecord[];
  onAddVariant: (product: ProductRecord, variant: ProductVariantRecord) => void;
  onOpenVariantPicker: (product: ProductRecord) => void;
  onClearFilters: () => void;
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
  const swatchHexes = Array.from(
    new Set(
      (product.variants ?? [])
        .filter((v) => v.isActive && v.colorHex)
        .map((v) => v.colorHex as string),
    ),
  ).slice(0, 4);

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
    <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-slate-100 via-slate-50 to-teal-50/50 dark:from-slate-800/90 dark:via-slate-900 dark:to-teal-950/40 select-none px-2">
      <span
        className={`font-semibold tracking-tight text-slate-500 dark:text-slate-400 ${
          compact ? 'text-sm' : 'text-xl'
        }`}
      >
        {initials}
      </span>
      {!compact && swatchHexes.length > 0 && (
        <div className="mt-2 flex items-center gap-1.5" aria-hidden="true">
          {swatchHexes.map((hex) => (
            <span
              key={hex}
              className="w-2.5 h-2.5 rounded-full border border-black/10 dark:border-white/15"
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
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
      <span className="text-xs font-medium text-red-600 dark:text-red-400 tabular-nums whitespace-nowrap">
        {locale === 'km' ? 'អស់ស្តុក · 0' : 'Out of Stock · 0'}
      </span>
    );
  }

  if (stock.status === 'LOW_STOCK') {
    return (
      <span className="text-xs font-medium text-amber-700 dark:text-amber-400 tabular-nums whitespace-nowrap">
        {locale === 'km'
          ? `ស្តុកទាប · ${stock.totalAvailablePcs}`
          : `Low Stock · ${stock.totalAvailablePcs}`}
      </span>
    );
  }

  return (
    <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
      {locale === 'km'
        ? `មានស្តុក · ${stock.totalAvailablePcs}`
        : `In Stock · ${stock.totalAvailablePcs}`}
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
  scanInput,
  onScanInputChange,
  onScanSubmit,
  scanInputRef,
  filteredProducts,
  onAddVariant,
  onOpenVariantPicker,
  onClearFilters,
}: PosCatalogPaneProps) {
  const isWholesale = priceType === 'WHOLESALE';

  return (
    <div className="space-y-4">
      {/* Search & Barcode Scanner Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <form
          onSubmit={onScanSubmit}
          className="flex items-center gap-2.5 px-3.5 min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-teal-700/35 dark:border-teal-500/40 focus-within:border-teal-700 focus-within:ring-2 focus-within:ring-teal-700/15 transition-colors"
        >
          <Barcode className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
          <input
            ref={scanInputRef}
            value={scanInput}
            onChange={(e) => onScanInputChange(e.target.value)}
            aria-label={locale === 'km' ? 'ស្កេន Barcode ឬ SKU' : 'Scan Barcode or SKU'}
            placeholder={
              locale === 'km'
                ? 'ស្កេន Barcode ឬ SKU រួច Enter...'
                : 'Scan Barcode / SKU & press Enter...'
            }
            className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          {scanInput && (
            <button
              type="button"
              onClick={() => onScanInputChange('')}
              aria-label="Clear barcode"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </form>

        <div className="flex items-center gap-2.5 px-3.5 min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus-within:border-teal-700 focus-within:ring-2 focus-within:ring-teal-700/15 transition-colors">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label={locale === 'km' ? 'ស្វែងរកផលិតផល' : 'Filter products'}
            placeholder={
              locale === 'km'
                ? 'ស្វែងរកឈ្មោះផលិតផល ឬ SKU...'
                : 'Search products by name or SKU...'
            }
            className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Category Filter Bar */}
      <div
        role="tablist"
        aria-label={locale === 'km' ? 'ប្រភេទទំនិញ' : 'Product categories'}
        className="flex items-center gap-2 overflow-x-auto pb-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={selectedCategoryId === 'ALL'}
          onClick={() => onSelectCategory('ALL')}
          className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            selectedCategoryId === 'ALL'
              ? 'bg-teal-700 text-white'
              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <span>{locale === 'km' ? 'ទាំងអស់' : 'All'}</span>
          <span className="ml-1.5 opacity-80 tabular-nums">({totalProductCount})</span>
        </button>

        {categories.map((cat) => {
          const isSelected = selectedCategoryId === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => onSelectCategory(cat.id)}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                isSelected
                  ? 'bg-teal-700 text-white'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <span>{cat.name}</span>
              <span className="ml-1.5 opacity-80 tabular-nums">({cat.count})</span>
            </button>
          );
        })}
      </div>

      {/* Skeleton Loading State */}
      {loading && totalProductCount === 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden animate-pulse"
            >
              <div className="aspect-[4/3] bg-slate-100 dark:bg-slate-800" />
              <div className="p-4 space-y-2.5">
                <div className="h-3 w-2/3 rounded bg-slate-100 dark:bg-slate-800" />
                <div className="h-4 w-5/6 rounded bg-slate-200 dark:bg-slate-700" />
                <div className="pt-2 flex justify-between">
                  <div className="h-4 w-16 rounded bg-slate-200 dark:bg-slate-700" />
                  <div className="h-4 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                </div>
                <div className="h-10 w-full rounded-lg bg-slate-100 dark:bg-slate-800" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredProducts.length === 0 ? (
        <div className="py-12 px-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center space-y-3">
          <PackageOpen className="w-8 h-8 mx-auto text-slate-400" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              {locale === 'km' ? 'រកមិនឃើញផលិតផលត្រូវគ្នាទេ' : 'No matching products found'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {locale === 'km'
                ? 'សូមសាកល្បងប្តូរពាក្យស្វែងរក ឬជ្រើសរើសប្រភេទទំនិញផ្សេង។'
                : 'Try adjusting your search query or switching back to all categories.'}
            </p>
          </div>
          {(searchTerm.trim() !== '' || selectedCategoryId !== 'ALL') && (
            <button
              type="button"
              onClick={onClearFilters}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {locale === 'km' ? 'សម្អាតតម្រង' : 'Clear filters'}
            </button>
          )}
        </div>
      ) : layoutMode === 'GRID' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredProducts.map((product) => {
            const activeVars = (product.variants ?? []).filter((v) => v.isActive);
            const displayUsd = isWholesale ? product.wholesalePriceUsd : product.retailPriceUsd;
            const displayKhr = isWholesale ? product.wholesalePriceKhr : product.retailPriceKhr;
            const resolvedKhr = displayKhr || roundKhr(displayUsd * fxRate);
            const productName = locale === 'km' ? product.nameKm : product.nameEn;
            const categoryLabel =
              (locale === 'km'
                ? product.categoryNameKm || product.categoryNameEn
                : product.categoryNameEn || product.categoryNameKm) || 'General';
            const visibleVariants = activeVars.slice(0, 4);
            const hiddenVariantCount = Math.max(0, activeVars.length - visibleVariants.length);

            return (
              <article
                key={product.id}
                className="group rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 overflow-hidden flex flex-col transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5"
              >
                {/* 4:3 Image Frame */}
                <div className="aspect-[4/3] w-full bg-slate-100 dark:bg-slate-800/70 overflow-hidden border-b border-slate-100 dark:border-slate-800">
                  <ProductMediaTile product={product} locale={locale} />
                </div>

                {/* Product Content */}
                <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                  <div className="space-y-1">
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      <span>{categoryLabel}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono">{product.sku}</span>
                    </p>
                    <h3 className="text-[15px] font-semibold leading-snug text-slate-900 dark:text-slate-100 line-clamp-2 min-h-[2.5rem]">
                      {productName}
                    </h3>
                  </div>

                  <div className="space-y-3">
                    {/* Price & Stock Row */}
                    <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-end justify-between gap-2">
                      <div className="tabular-nums">
                        <p className="text-base font-bold text-teal-700 dark:text-teal-400 leading-tight">
                          {formatMoney(displayUsd, 'USD')}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {formatMoney(resolvedKhr, 'KHR')}
                        </p>
                      </div>
                      <StockStatusText product={product} locale={locale} />
                    </div>

                    {/* Quick Add / Variant Selection */}
                    {activeVars.length === 1 && activeVars[0] ? (
                      <button
                        type="button"
                        onClick={() => onAddVariant(product, activeVars[0]!)}
                        className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-teal-700 hover:text-white dark:hover:bg-teal-700 text-slate-800 dark:text-slate-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          {locale === 'km' ? 'បន្ថែមចូលកន្ត្រក' : 'Add to Cart'}
                        </span>
                      </button>
                    ) : activeVars.length > 1 ? (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap gap-1.5">
                          {visibleVariants.map((variant) => {
                            const stock = variant.totalAvailablePcs ?? 0;
                            const out = stock <= 0;
                            const variantTag = [
                              variant.colorCode ?? variant.sku,
                              variant.sizeCode ?? '',
                            ]
                              .filter(Boolean)
                              .join('/');
                            return (
                              <button
                                key={variant.id}
                                type="button"
                                onClick={() => onAddVariant(product, variant)}
                                className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                                  out
                                    ? 'border-slate-200 dark:border-slate-800 text-slate-400 bg-slate-50 dark:bg-slate-950'
                                    : 'border-slate-200 dark:border-slate-700 hover:border-teal-700 hover:bg-teal-50/70 dark:hover:bg-teal-950/40 text-slate-700 dark:text-slate-200'
                                }`}
                              >
                                {variant.colorHex && (
                                  <span
                                    className="w-2.5 h-2.5 rounded-full border border-slate-300 dark:border-slate-600 shrink-0"
                                    style={{ backgroundColor: variant.colorHex }}
                                  />
                                )}
                                <span>{variantTag}</span>
                                <span
                                  className={`tabular-nums ${
                                    out
                                      ? 'text-red-500'
                                      : 'text-emerald-700 dark:text-emerald-400'
                                  }`}
                                >
                                  ({stock})
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        {hiddenVariantCount > 0 && (
                          <button
                            type="button"
                            onClick={() => onOpenVariantPicker(product)}
                            className="w-full min-h-[34px] inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                          >
                            <span>
                              {locale === 'km'
                                ? `មើល ${activeVars.length} ជម្រើសទាំងអស់`
                                : `View all ${activeVars.length} variants`}
                            </span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400 py-1">
                        {locale === 'km' ? 'មិនទាន់មាន Variant សកម្ម' : 'No active variants'}
                      </p>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* List View */
        <div className="space-y-2.5">
          {filteredProducts.map((product) => {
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
                className="group rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 transition-colors"
              >
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <div className="w-16 h-16 rounded-lg bg-slate-100 dark:bg-slate-800/70 overflow-hidden shrink-0 border border-slate-200/70 dark:border-slate-700/70">
                    <ProductMediaTile product={product} locale={locale} compact />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      <span>{categoryLabel}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono">{product.sku}</span>
                    </p>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {productName}
                    </h3>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-xs font-bold text-teal-700 dark:text-teal-400 tabular-nums">
                        {formatMoney(displayUsd, 'USD')} · {formatMoney(resolvedKhr, 'KHR')}
                      </span>
                      <StockStatusText product={product} locale={locale} />
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 sm:justify-end shrink-0">
                  {activeVars.length === 1 && activeVars[0] ? (
                    <button
                      type="button"
                      onClick={() => onAddVariant(product, activeVars[0]!)}
                      className="min-h-[40px] px-4 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-teal-700 hover:text-white text-slate-800 dark:text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{locale === 'km' ? 'បន្ថែម' : 'Add'}</span>
                    </button>
                  ) : activeVars.length > 1 ? (
                    <>
                      {activeVars.slice(0, 3).map((variant) => {
                        const stock = variant.totalAvailablePcs ?? 0;
                        const out = stock <= 0;
                        return (
                          <button
                            key={variant.id}
                            type="button"
                            onClick={() => onAddVariant(product, variant)}
                            className={`min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                              out
                                ? 'border-slate-200 dark:border-slate-800 text-slate-400 bg-slate-50 dark:bg-slate-950'
                                : 'border-slate-200 dark:border-slate-700 hover:border-teal-700 hover:bg-teal-50/70 dark:hover:bg-teal-950/40 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {variant.colorHex && (
                              <span
                                className="w-2.5 h-2.5 rounded-full border border-slate-300"
                                style={{ backgroundColor: variant.colorHex }}
                              />
                            )}
                            <span>
                              {variant.colorCode ?? variant.sku}/{variant.sizeCode ?? ''}
                            </span>
                            <span
                              className={`tabular-nums ${
                                out ? 'text-red-500' : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              ({stock})
                            </span>
                          </button>
                        );
                      })}
                      {activeVars.length > 3 && (
                        <button
                          type="button"
                          onClick={() => onOpenVariantPicker(product)}
                          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                        >
                          +{activeVars.length - 3}
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="text-xs text-slate-400">
                      {locale === 'km' ? 'គ្មាន Variant' : 'No variants'}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
