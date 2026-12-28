import React, { useMemo, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Grid,
  List,
  Minus,
  PackageOpen,
  ScanBarcode,
  Search,
  SlidersHorizontal,
  X,
  Zap,
} from 'lucide-react';
import { formatMoney, roundKhr } from '@/src/lib/utils/currency';
import {
  getPrimaryProductImage,
  getProductInitials,
  getProductStockSummary,
  hasProductStockAnomaly,
  type PosCategorySummary,
  type PosStockFilterMode,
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
  onChangeLayoutMode?: (mode: PosUserPreferenceRecord['layoutMode']) => void;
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
  onUnifiedScanSubmit?: (query: string, trigger?: 'SUBMIT' | 'BUTTON') => void;
  onOpenCameraScanner?: () => void;
  catalogScanInputRef?: React.RefObject<HTMLInputElement | null>;
  cartQtyByProductId?: Map<string, number>;
  stockFilter?: PosStockFilterMode;
  onStockFilterChange?: (mode: PosStockFilterMode) => void;
  stockCounts?: {
    all: number;
    inStock: number;
    lowStock: number;
    outOrAnomaly: number;
  };
  quickSellProducts?: ProductRecord[];
  onDecrementProduct?: (productId: string) => void;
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
  mobileStickyBottomClass?: string;
  mobileContentPaddingClass?: string;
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
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const imageUrl = getPrimaryProductImage(product);
  const imgFailed = Boolean(imageUrl && failedUrl === imageUrl);
  const productName = locale === 'km' ? product.nameKm : product.nameEn;
  const initials = getProductInitials(product.nameEn, product.nameKm);
  const activeOptionCount = (product.variants ?? []).filter((v) => v.isActive).length;

  if (imageUrl && !imgFailed) {
    return (
      <div
        className={`w-full h-full flex items-center justify-center bg-white dark:bg-slate-900 ${
          compact ? 'p-1' : 'p-1.5 sm:p-2'
        }`}
      >
        <img
          src={imageUrl}
          alt={productName}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailedUrl(imageUrl)}
          className="w-full h-full object-contain rounded-md transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.03]"
        />
      </div>
    );
  }

  return (
    <div className="w-full h-full relative flex items-center justify-center bg-gradient-to-br from-slate-100/90 via-slate-50 to-teal-50/50 dark:from-slate-800/90 dark:via-slate-900 dark:to-teal-950/35 select-none px-1.5">
      <div
        className={`flex items-center justify-center rounded-xl bg-white/90 dark:bg-slate-800/90 border border-slate-200/75 dark:border-slate-700/70 text-slate-600 dark:text-slate-300 font-bold tracking-tight shadow-2xs ${
          compact ? 'w-8 h-8 text-[11px]' : 'w-9 h-9 sm:w-11 sm:h-11 text-xs sm:text-sm'
        }`}
      >
        {initials}
      </div>
      {!compact && activeOptionCount > 1 && (
        <span className="absolute bottom-1 left-1.5 text-[11px] sm:text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
          {locale === 'km' ? `${activeOptionCount} ជម្រើស` : `${activeOptionCount} opts`}
        </span>
      )}
    </div>
  );
}

function StockStatusText({
  product,
  locale,
  compact = false,
}: {
  product: ProductRecord;
  locale: Locale;
  compact?: boolean;
}) {
  const stock = getProductStockSummary(product);
  const anomaly = hasProductStockAnomaly(product);

  if (anomaly) {
    return (
      <span
        className={`${
          compact ? 'text-[11px] sm:text-xs' : 'text-xs'
        } font-bold text-red-600 dark:text-red-400 tabular-nums whitespace-nowrap`}
      >
        {locale === 'km' ? 'ស្តុកខុសប្រក្រតី' : 'Anomaly'}
      </span>
    );
  }

  if (stock.status === 'OUT_OF_STOCK') {
    return (
      <span
        className={`${
          compact ? 'text-[11px] sm:text-xs' : 'text-xs'
        } font-semibold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap`}
      >
        {locale === 'km' ? 'អស់ 0' : 'Out 0'}
      </span>
    );
  }

  if (stock.status === 'LOW_STOCK') {
    return (
      <span
        className={`${
          compact ? 'text-[11px] sm:text-xs' : 'text-xs'
        } font-semibold text-amber-600 dark:text-amber-400 tabular-nums whitespace-nowrap`}
      >
        {locale === 'km'
          ? `ទាប ${stock.totalAvailablePcs}`
          : `Low ${stock.totalAvailablePcs}`}
      </span>
    );
  }

  return (
    <span
      className={`${
        compact ? 'text-[11px] sm:text-xs' : 'text-xs'
      } font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap`}
    >
      {locale === 'km'
        ? `ស្តុក ${stock.totalAvailablePcs}`
        : `Qty ${stock.totalAvailablePcs}`}
    </span>
  );
}

export function PosCatalogPane({
  locale,
  loading,
  layoutMode,
  onChangeLayoutMode,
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
  onUnifiedScanSubmit,
  onOpenCameraScanner,
  catalogScanInputRef,
  cartQtyByProductId,
  stockFilter = 'ALL',
  onStockFilterChange,
  stockCounts,
  quickSellProducts = [],
  onDecrementProduct,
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
  mobileStickyBottomClass = 'bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))]',
  mobileContentPaddingClass = 'pb-14 lg:pb-0',
}: PosCatalogPaneProps) {
  const [showCategoryFilterInput, setShowCategoryFilterInput] = useState(false);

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

  const handleUnifiedSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = searchTerm.trim() || scanInput.trim();
    if (!candidate) return;
    if (onUnifiedScanSubmit) {
      onUnifiedScanSubmit(candidate, 'SUBMIT');
      return;
    }
    onScanInputChange(candidate);
    onScanSubmit(e);
  };

  const categoryFilterVisible = showCategoryFilterInput || categorySearchTerm.trim().length > 0;

  return (
    <div className="h-full min-h-0 flex flex-col gap-2.5">
      {/* Unified Smart Search + Barcode Scan Toolbar + Layout Toggle */}
      <div className="shrink-0 space-y-2">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <form
              onSubmit={handleUnifiedSubmit}
              className="flex-1 min-w-0 flex items-center gap-1.5 pl-2.5 pr-1 min-h-[42px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 focus-within:border-[#087F75] focus-within:ring-2 focus-within:ring-[#087F75]/15 transition-colors shadow-2xs"
            >
              <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
              <input
                ref={catalogScanInputRef}
                type="text"
                role="searchbox"
                value={searchTerm}
                onChange={(e) => {
                  const val = e.target.value;
                  onSearchChange(val);
                  onScanInputChange(val);
                }}
                aria-label={
                  locale === 'km'
                    ? 'ស្វែងរកទំនិញ ឬស្កេនបាកូដ'
                    : 'Search products or scan barcode'
                }
                placeholder={
                  locale === 'km'
                    ? 'ស្កេនបាកូដ ឬស្វែងរកឈ្មោះ / កូដទំនិញ...'
                    : 'Scan barcode or search product / SKU...'
                }
                className="w-full min-w-0 bg-transparent text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => {
                    onSearchChange('');
                    onScanInputChange('');
                  }}
                  aria-label={locale === 'km' ? 'សម្អាតការស្វែងរក' : 'Clear product search'}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              {(searchTerm.trim() || scanInput.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    const candidate = searchTerm.trim() || scanInput.trim();
                    if (!candidate) return;
                    if (onUnifiedScanSubmit) {
                      onUnifiedScanSubmit(candidate, 'BUTTON');
                    }
                  }}
                  title={locale === 'km' ? 'ស្កេន / បន្ថែមតាមលេខកូដ' : 'Submit barcode'}
                  aria-label={locale === 'km' ? 'ស្កេនបាកូដ' : 'Submit barcode scan'}
                  className="min-h-[34px] px-2.5 rounded-lg bg-[#087F75]/10 dark:bg-teal-950/60 text-[#087F75] dark:text-teal-300 hover:bg-[#087F75] hover:text-white inline-flex items-center gap-1 text-xs font-semibold transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <ScanBarcode className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">
                    {locale === 'km' ? 'ស្វែងរក' : 'Lookup'}
                  </span>
                </button>
              )}

              {onOpenCameraScanner ? (
                <button
                  type="button"
                  onClick={onOpenCameraScanner}
                  title={
                    locale === 'km'
                      ? 'បើកកាមេរ៉ាស្កេនបាកូដ និង QR'
                      : 'Open camera barcode & QR scanner'
                  }
                  aria-label={
                    locale === 'km'
                      ? 'បើកកាមេរ៉ាស្កេនបាកូដ និង QR'
                      : 'Open camera barcode and QR scanner'
                  }
                  className="min-w-[38px] min-h-[36px] px-2.5 rounded-lg bg-[#087F75]/10 dark:bg-teal-950/60 text-[#087F75] dark:text-teal-300 hover:bg-[#087F75] hover:text-white inline-flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <Camera className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">
                    {locale === 'km' ? 'កាមេរ៉ា' : 'Camera'}
                  </span>
                </button>
              ) : (
                !searchTerm.trim() &&
                !scanInput.trim() && (
                  <button
                    type="button"
                    onClick={() => catalogScanInputRef?.current?.focus()}
                    title={locale === 'km' ? 'ស្កេន / បន្ថែមតាមលេខកូដ' : 'Scan / Add by code'}
                    aria-label={locale === 'km' ? 'ស្កេនបាកូដ' : 'Focus barcode scan input'}
                    className="min-h-[34px] px-2.5 rounded-lg bg-[#087F75]/10 dark:bg-teal-950/60 text-[#087F75] dark:text-teal-300 hover:bg-[#087F75] hover:text-white inline-flex items-center gap-1 text-xs font-semibold transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <ScanBarcode className="w-4 h-4 shrink-0" />
                    <span className="hidden sm:inline">
                      {locale === 'km' ? 'ស្កេន' : 'Scan'}
                    </span>
                  </button>
                )
              )}
            </form>

            {onChangeLayoutMode && (
              <div
                role="group"
                aria-label={locale === 'km' ? 'ទម្រង់បង្ហាញទំនិញ' : 'Product view mode'}
                className="inline-flex items-center p-0.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shrink-0 shadow-2xs"
              >
                <button
                  type="button"
                  onClick={() => onChangeLayoutMode('GRID')}
                  aria-pressed={layoutMode === 'GRID'}
                  title={locale === 'km' ? 'បង្ហាញជាកាត' : 'Grid view'}
                  aria-label={locale === 'km' ? 'បង្ហាញជាកាត' : 'Grid view'}
                  className={`min-w-[36px] min-h-[38px] inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                    layoutMode === 'GRID'
                      ? 'bg-[#087F75] text-white'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Grid className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onChangeLayoutMode('LIST')}
                  aria-pressed={layoutMode === 'LIST'}
                  title={locale === 'km' ? 'បង្ហាញជាបញ្ជី' : 'List view'}
                  aria-label={locale === 'km' ? 'បង្ហាញជាបញ្ជី' : 'List view'}
                  className={`min-w-[36px] min-h-[38px] inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                    layoutMode === 'LIST'
                      ? 'bg-[#087F75] text-white'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <List className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Horizontal Category Tabs + Collapsible Category Filter */}
          <div className="flex items-center gap-1.5 min-w-0">
            <div
              role="tablist"
              aria-label={locale === 'km' ? 'ប្រភេទទំនិញ' : 'Product categories'}
              className="flex-1 flex items-center gap-1.5 overflow-x-auto pb-0.5 min-w-0"
            >
              <button
                type="button"
                onClick={() => {
                  onSelectCategory('ALL');
                  onCategorySearchChange('');
                }}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-[13px] font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-1 transition-colors cursor-pointer ${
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
                    className={`min-h-[34px] px-3 py-1 rounded-lg text-[13px] font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#087F75] text-white'
                        : 'bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <span>{cat.name}</span>
                    <span className="ml-1 opacity-75 tabular-nums">({cat.count})</span>
                  </button>
                );
              })}

              {visibleCategories.length === 0 && (
                <span className="px-2 py-1 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                  {locale === 'km' ? 'គ្មានប្រភេទត្រូវគ្នា' : 'No matching category'}
                </span>
              )}
            </div>

            {categories.length > 4 && (
              <button
                type="button"
                onClick={() => setShowCategoryFilterInput((prev) => !prev)}
                aria-expanded={categoryFilterVisible}
                title={locale === 'km' ? 'ស្វែងរកប្រភេទ' : 'Filter categories'}
                aria-label={locale === 'km' ? 'ស្វែងរកប្រភេទ' : 'Filter categories'}
                className={`min-w-[34px] min-h-[34px] inline-flex items-center justify-center rounded-lg border transition-colors cursor-pointer shrink-0 ${
                  categoryFilterVisible
                    ? 'bg-[#087F75] border-[#087F75] text-white'
                    : 'bg-white dark:bg-slate-900 border-slate-200/85 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-800'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {categoryFilterVisible && (
            <div className="flex items-center gap-2 px-3 min-h-[38px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 focus-within:border-[#087F75] transition-colors">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
              <input
                type="text"
                role="searchbox"
                value={categorySearchTerm}
                onChange={(e) => onCategorySearchChange(e.target.value)}
                aria-label={locale === 'km' ? 'ស្វែងរកប្រភេទទំនិញ' : 'Search categories'}
                placeholder={locale === 'km' ? 'វាយឈ្មោះប្រភេទ...' : 'Filter category...'}
                className="w-full min-w-0 bg-transparent text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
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
          )}

          {/* Stock Availability Filter Strip */}
          {onStockFilterChange && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 tabular-nums">
              {(
                [
                  {
                    key: 'ALL' as const,
                    label: locale === 'km' ? 'ស្តុកទាំងអស់' : 'All Stock',
                    count: stockCounts?.all,
                    activeCls: 'bg-slate-800 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-800 dark:border-slate-100',
                  },
                  {
                    key: 'IN_STOCK' as const,
                    label: locale === 'km' ? 'មានស្តុក' : 'In Stock',
                    count: stockCounts?.inStock,
                    activeCls: 'bg-emerald-700 text-white border-emerald-700',
                  },
                  {
                    key: 'LOW_STOCK' as const,
                    label: locale === 'km' ? 'ជិតអស់' : 'Low Stock',
                    count: stockCounts?.lowStock,
                    activeCls: 'bg-amber-600 text-white border-amber-600',
                  },
                  {
                    key: 'OUT_OR_ANOMALY' as const,
                    label: locale === 'km' ? 'អស់ / ខុសប្រក្រតី' : 'Out / Anomaly',
                    count: stockCounts?.outOrAnomaly,
                    activeCls: 'bg-rose-600 text-white border-rose-600',
                  },
                ]
              ).map((tab) => {
                const isSelected = stockFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => onStockFilterChange(isSelected && tab.key !== 'ALL' ? 'ALL' : tab.key)}
                    className={`min-h-[30px] px-2.5 py-0.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      isSelected
                        ? tab.activeCls
                        : 'bg-white dark:bg-slate-900 border-slate-200/85 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    {tab.label}
                    {typeof tab.count === 'number' ? ` (${tab.count})` : ''}
                  </button>
                );
              })}
            </div>
          )}

          {/* Quick-Sell Strip (1-tap frequent/recent items when browsing unfiltered) */}
          {quickSellProducts.length > 0 &&
            !searchTerm.trim() &&
            selectedCategoryId === 'ALL' &&
            stockFilter === 'ALL' && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#087F75] dark:text-teal-400 whitespace-nowrap shrink-0 pr-0.5">
                  <Zap className="w-3.5 h-3.5 shrink-0" />
                  <span>{locale === 'km' ? 'លក់រហ័ស' : 'Quick'}</span>
                </span>
                {quickSellProducts.map((qp) => {
                  const activeVars = (qp.variants ?? []).filter((v) => v.isActive);
                  const displayUsd = isWholesale ? qp.wholesalePriceUsd : qp.retailPriceUsd;
                  const shortName = locale === 'km' ? qp.nameKm : qp.nameEn;
                  return (
                    <button
                      key={`quick-${qp.id}`}
                      type="button"
                      disabled={activeVars.length === 0}
                      onClick={() => handleCardQuickTap(qp, activeVars)}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg bg-teal-50/75 dark:bg-teal-950/35 border border-teal-200/80 dark:border-teal-800/70 hover:border-[#087F75] text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      <span className="max-w-[110px] truncate">{shortName}</span>
                      <span className="font-bold text-[#087F75] dark:text-teal-300 tabular-nums">
                        {formatMoney(displayUsd, 'USD')}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
      </div>

      {/* Scrollable Product Grid / List Area */}
      <div className={`flex-1 min-h-0 lg:overflow-y-auto lg:pr-0.5 ${mobileContentPaddingClass}`}>
        {/* Skeleton / Empty / Compact 3-Col Mobile & 4-Col Desktop Product Grid or List */}
        {loading && totalProductCount === 0 ? (
          <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-4 xl:grid-cols-5 gap-2 sm:gap-2.5">
            {Array.from({ length: 12 }).map((_, idx) => (
              <div
                key={idx}
                className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 overflow-hidden animate-pulse"
              >
                <div className="aspect-square w-full bg-slate-100 dark:bg-slate-800" />
                <div className="p-2 space-y-1.5">
                  <div className="h-2.5 w-2/3 rounded bg-slate-100 dark:bg-slate-800" />
                  <div className="h-3.5 w-5/6 rounded bg-slate-200 dark:bg-slate-700" />
                  <div className="pt-1 flex justify-between">
                    <div className="h-3.5 w-12 rounded bg-slate-200 dark:bg-slate-700" />
                    <div className="h-3 w-10 rounded bg-slate-100 dark:bg-slate-800" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : pagedProducts.length === 0 ? (
          <div className="py-12 px-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 text-center space-y-3">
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
              selectedCategoryId !== 'ALL' ||
              stockFilter !== 'ALL') && (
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
          <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-4 xl:grid-cols-5 gap-2 sm:gap-2.5 content-start">
            {pagedProducts.map((product) => {
              const activeVars = (product.variants ?? []).filter((v) => v.isActive);
              const displayUsd = isWholesale ? product.wholesalePriceUsd : product.retailPriceUsd;
              const displayKhr = isWholesale ? product.wholesalePriceKhr : product.retailPriceKhr;
              const resolvedKhr = displayKhr || roundKhr(displayUsd * fxRate);
              const productName = locale === 'km' ? product.nameKm : product.nameEn;
              const canTapCard = activeVars.length > 0;
              const inCartQty = cartQtyByProductId?.get(product.id) ?? 0;

              return (
                <div
                  key={product.id}
                  className={`group relative rounded-xl bg-white dark:bg-slate-900 border overflow-hidden flex flex-col transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                    inCartQty > 0
                      ? 'border-[#087F75]/75 dark:border-teal-500/70 ring-1 ring-[#087F75]/15'
                      : 'border-slate-200/85 dark:border-slate-800'
                  } ${
                    canTapCard
                      ? 'hover:border-[#087F75]/75 dark:hover:border-teal-500/60 hover:-translate-y-0.5 hover:shadow-sm'
                      : 'opacity-60'
                  }`}
                >
                  {inCartQty > 0 && onDecrementProduct && (
                    <button
                      type="button"
                      onClick={() => onDecrementProduct(product.id)}
                      title={locale === 'km' ? 'ដក ១ ពីកន្ត្រក' : 'Remove 1 from cart'}
                      aria-label={locale === 'km' ? `ដក ១ ${productName}` : `Decrease ${productName} in cart`}
                      className="absolute top-1.5 left-1.5 z-10 w-7 h-7 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-rose-500 hover:text-rose-600 inline-flex items-center justify-center shadow-xs cursor-pointer"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {inCartQty > 0 && (
                    <span
                      aria-label={locale === 'km' ? `ក្នុងកន្ត្រក ${inCartQty}` : `${inCartQty} in cart`}
                      className="pointer-events-none absolute top-1.5 right-1.5 z-10 min-w-[22px] h-5 px-1.5 rounded-md bg-[#087F75] text-white text-xs font-bold tabular-nums inline-flex items-center justify-center shadow-xs"
                    >
                      ×{inCartQty}
                    </span>
                  )}

                  <button
                    type="button"
                    disabled={!canTapCard}
                    onClick={() => handleCardQuickTap(product, activeVars)}
                    title={
                      !canTapCard
                        ? locale === 'km'
                          ? 'មិនទាន់មានជម្រើស'
                          : 'No active variants'
                        : activeVars.length > 1
                          ? resolvedSelectLabel
                          : resolvedAddLabel
                    }
                    className={`flex-1 w-full flex flex-col text-left active:scale-[0.98] transition-transform ${
                      canTapCard ? 'cursor-pointer' : 'cursor-not-allowed'
                    }`}
                  >
                    {/* Full-Frame Square Media Header */}
                    <div className="aspect-square w-full bg-white dark:bg-slate-900 overflow-hidden border-b border-slate-100 dark:border-slate-800">
                      <ProductMediaTile product={product} locale={locale} />
                    </div>

                    {/* Compact Card Body */}
                    <div className="p-2 sm:p-2.5 flex-1 w-full flex flex-col justify-between gap-1.5">
                      <div className="space-y-0.5">
                        <p className="text-[11px] sm:text-xs font-mono text-slate-400 dark:text-slate-500 truncate">
                          {product.sku}
                        </p>
                        <h3 className="text-xs sm:text-sm font-semibold leading-snug text-slate-800 dark:text-slate-100 group-hover:text-[#087F75] dark:group-hover:text-teal-400 transition-colors line-clamp-2 min-h-[2.2rem] sm:min-h-[2.5rem]">
                          {productName}
                        </h3>
                      </div>

                      <div className="pt-1 border-t border-slate-100 dark:border-slate-800 flex items-end justify-between gap-1">
                        <div className="tabular-nums min-w-0">
                          <p className="text-sm sm:text-base font-bold text-[#087F75] dark:text-teal-400 leading-tight truncate">
                            {formatMoney(displayUsd, 'USD')}
                          </p>
                          <p className="text-[11px] sm:text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            {formatMoney(resolvedKhr, 'KHR')}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          {!canTapCard ? (
                            <span className="text-[11px] sm:text-xs font-medium text-slate-400 dark:text-slate-500">
                              {locale === 'km' ? 'គ្មាន' : 'N/A'}
                            </span>
                          ) : (
                            <StockStatusText product={product} locale={locale} compact />
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          /* Dense Tappable List View */
          <div className="space-y-1.5">
            {pagedProducts.map((product) => {
              const activeVars = (product.variants ?? []).filter((v) => v.isActive);
              const displayUsd = isWholesale ? product.wholesalePriceUsd : product.retailPriceUsd;
              const displayKhr = isWholesale ? product.wholesalePriceKhr : product.retailPriceKhr;
              const resolvedKhr = displayKhr || roundKhr(displayUsd * fxRate);
              const productName = locale === 'km' ? product.nameKm : product.nameEn;
              const categoryLabel =
                (locale === 'km'
                  ? product.categoryNameKm || product.categoryNameEn
                  : product.categoryNameEn || product.categoryNameKm) ||
                (locale === 'km' ? 'ទូទៅ' : 'General');
              const canTapRow = activeVars.length > 0;
              const inCartQty = cartQtyByProductId?.get(product.id) ?? 0;

              return (
                <div
                  key={product.id}
                  className={`w-full group rounded-xl bg-white dark:bg-slate-900 border px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                    inCartQty > 0
                      ? 'border-[#087F75]/75 dark:border-teal-500/70 bg-teal-50/20 dark:bg-teal-950/15'
                      : 'border-slate-200/85 dark:border-slate-800'
                  } ${
                    canTapRow
                      ? 'hover:border-[#087F75]/65 dark:hover:border-teal-500/50'
                      : 'opacity-60'
                  }`}
                >
                  <button
                    type="button"
                    disabled={!canTapRow}
                    onClick={() => handleCardQuickTap(product, activeVars)}
                    className={`flex-1 min-w-0 flex items-center justify-between gap-2.5 text-left ${
                      canTapRow ? 'cursor-pointer active:scale-[0.995]' : 'cursor-not-allowed'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="relative w-12 h-12 rounded-lg bg-white dark:bg-slate-900 overflow-hidden shrink-0 border border-slate-200/80 dark:border-slate-700/70">
                        <ProductMediaTile product={product} locale={locale} compact />
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <h3 className="text-sm sm:text-[15px] font-semibold text-slate-800 dark:text-slate-100 group-hover:text-[#087F75] dark:group-hover:text-teal-400 truncate">
                            {productName}
                          </h3>
                          {inCartQty > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-[#087F75] text-white text-xs font-bold tabular-nums shrink-0">
                              ×{inCartQty}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-400 dark:text-slate-500 truncate">
                          <span>{categoryLabel}</span>
                          <span aria-hidden="true"> · </span>
                          <span className="font-mono">{product.sku}</span>
                          {activeVars.length > 1 && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="text-[#087F75] dark:text-teal-400 font-medium">
                                {locale === 'km'
                                  ? `${activeVars.length} ជម្រើស`
                                  : `${activeVars.length} opts`}
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0 tabular-nums space-y-0.5">
                      <p className="text-sm sm:text-base font-bold text-[#087F75] dark:text-teal-400">
                        {formatMoney(displayUsd, 'USD')}{' '}
                        <span className="text-xs font-medium text-slate-400 dark:text-slate-500">
                          · {formatMoney(resolvedKhr, 'KHR')}
                        </span>
                      </p>
                      <StockStatusText product={product} locale={locale} />
                    </div>
                  </button>

                  {inCartQty > 0 && onDecrementProduct && (
                    <button
                      type="button"
                      onClick={() => onDecrementProduct(product.id)}
                      title={locale === 'km' ? 'ដក ១ ពីកន្ត្រក' : 'Remove 1 from cart'}
                      aria-label={locale === 'km' ? `ដក ១ ${productName}` : `Decrease ${productName} in cart`}
                      className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:border-rose-500 hover:text-rose-600 inline-flex items-center justify-center shrink-0 cursor-pointer"
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Sticky Above-Bottom-Bar Pagination on Mobile / Bottom-Pinned Footer on Desktop */}
      {totalFilteredCount > 0 && (
        <div
          className={`fixed ${mobileStickyBottomClass} inset-x-0 z-30 lg:static lg:inset-auto lg:z-auto lg:mt-auto shrink-0 px-3 py-1.5 lg:px-0 lg:pt-2 lg:pb-0 bg-white/95 dark:bg-slate-900/95 lg:bg-transparent lg:dark:bg-transparent backdrop-blur-md lg:backdrop-blur-none border-t border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-3`}
        >
          <p className="text-[13px] sm:text-sm font-medium text-slate-500 dark:text-slate-400 tabular-nums">
            {locale === 'km'
              ? `សរុប ${totalFilteredCount} មុខ`
              : `${totalFilteredCount} items`}
          </p>

          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => onPageChange(Math.max(1, currentPage - 1))}
              aria-label={locale === 'km' ? 'ទំព័រមុន' : 'Previous page'}
              className="min-w-[36px] min-h-[34px] px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-[#087F75] hover:text-[#087F75] disabled:opacity-45 disabled:hover:border-slate-200 disabled:hover:text-slate-500 text-slate-700 dark:text-slate-200 text-[13px] sm:text-sm font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-4 h-4" />
              <span className="hidden sm:inline">{locale === 'km' ? 'មុន' : 'Prev'}</span>
            </button>

            <span className="px-2 text-[13px] sm:text-sm font-semibold text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap">
              {currentPage} / {totalPages}
            </span>

            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
              aria-label={locale === 'km' ? 'ទំព័របន្ទាប់' : 'Next page'}
              className="min-w-[36px] min-h-[34px] px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-[#087F75] hover:text-[#087F75] disabled:opacity-45 disabled:hover:border-slate-200 disabled:hover:text-slate-500 text-slate-700 dark:text-slate-200 text-[13px] sm:text-sm font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:cursor-not-allowed"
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
