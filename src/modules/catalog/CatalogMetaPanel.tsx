import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Phase3SchemaNotice, usePhase3SchemaReady } from '@/src/components/common/Phase3SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  BrandRecord,
  CategoryRecord,
  ColorRecord,
  SizeRecord,
} from '@/src/types/domain';

interface SkuSettingsState {
  defaultProductPrefix: string;
  numericDigitLength: number;
  variantSeparator: string;
  nextSequenceNumber: number;
}

type MetaSubTab = 'brands' | 'categories' | 'specs' | 'sku';

export function CatalogMetaPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase3SchemaReady();

  const [subTab, setSubTab] = useState<MetaSubTab>('brands');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [brands, setBrands] = useState<BrandRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [colors, setColors] = useState<ColorRecord[]>([]);
  const [sizes, setSizes] = useState<SizeRecord[]>([]);
  const [skuSettings, setSkuSettings] = useState<SkuSettingsState>({
    defaultProductPrefix: 'BAG',
    numericDigitLength: 4,
    variantSeparator: '-',
    nextSequenceNumber: 1,
  });

  // Brand create state
  const [brandCode, setBrandCode] = useState('');
  const [brandNameEn, setBrandNameEn] = useState('');
  const [brandNameKm, setBrandNameKm] = useState('');

  // Category create state
  const [catCode, setCatCode] = useState('');
  const [catPrefix, setCatPrefix] = useState('BAG');
  const [catParentId, setCatParentId] = useState('');
  const [catNameEn, setCatNameEn] = useState('');
  const [catNameKm, setCatNameKm] = useState('');

  // Color create state
  const [colorCode, setColorCode] = useState('');
  const [colorNameEn, setColorNameEn] = useState('');
  const [colorNameKm, setColorNameKm] = useState('');
  const [colorHex, setColorHex] = useState('#0f766e');

  // Size create state
  const [sizeCode, setSizeCode] = useState('');
  const [sizeNameEn, setSizeNameEn] = useState('');
  const [sizeNameKm, setSizeNameKm] = useState('');
  const [sizeOrder, setSizeOrder] = useState(1);

  const canCreate = hasPermission('products.create');
  const canEdit = hasPermission('products.edit');
  const canDelete = hasPermission('products.delete');
  const canManageSettings = hasPermission('settings.manage');

  const loadMeta = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        ok: true;
        brands: BrandRecord[];
        categories: CategoryRecord[];
        colors: ColorRecord[];
        sizes: SizeRecord[];
        skuSettings: SkuSettingsState | null;
      }>('/api/catalog/meta', { accessToken, locale });
      setBrands(res.brands);
      setCategories(res.categories);
      setColors(res.colors);
      setSizes(res.sizes);
      if (res.skuSettings) {
        setSkuSettings(res.skuSettings);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const handleCreateBrand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/catalog/brands', {
        method: 'POST',
        accessToken,
        locale,
        body: { code: brandCode, nameEn: brandNameEn, nameKm: brandNameKm, isActive: true },
      });
      setBrandCode('');
      setBrandNameEn('');
      setBrandNameKm('');
      setNotice(locale === 'km' ? 'បានបង្កើតម៉ាកថ្មីដោយជោគជ័យ។' : 'Brand created successfully.');
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleToggleBrandActive = async (brand: BrandRecord) => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch(`/api/catalog/brands/${brand.id}`, {
        method: 'PATCH',
        accessToken,
        locale,
        body: { isActive: !brand.isActive },
      });
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/catalog/categories', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          code: catCode,
          skuPrefix: catPrefix,
          parentId: catParentId || null,
          nameEn: catNameEn,
          nameKm: catNameKm,
          isActive: true,
        },
      });
      setCatCode('');
      setCatPrefix('BAG');
      setCatParentId('');
      setCatNameEn('');
      setCatNameKm('');
      setNotice(locale === 'km' ? 'បានបង្កើតប្រភេទទំនិញថ្មី។' : 'Category created successfully.');
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleToggleCategoryActive = async (cat: CategoryRecord) => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch(`/api/catalog/categories/${cat.id}`, {
        method: 'PATCH',
        accessToken,
        locale,
        body: { isActive: !cat.isActive },
      });
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleDeleteCategory = async (cat: CategoryRecord) => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch(`/api/catalog/categories/${cat.id}`, {
        method: 'DELETE',
        accessToken,
        locale,
      });
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCreateColor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch('/api/catalog/colors', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          code: colorCode,
          nameEn: colorNameEn,
          nameKm: colorNameKm,
          hexCode: colorHex,
        },
      });
      setColorCode('');
      setColorNameEn('');
      setColorNameKm('');
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCreateSize = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch('/api/catalog/sizes', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          code: sizeCode,
          nameEn: sizeNameEn,
          nameKm: sizeNameKm,
          sortOrder: Number(sizeOrder),
        },
      });
      setSizeCode('');
      setSizeNameEn('');
      setSizeNameKm('');
      setSizeOrder((prev) => prev + 1);
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleSaveSkuSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/catalog/sku-settings', {
        method: 'PATCH',
        accessToken,
        locale,
        body: {
          defaultProductPrefix: skuSettings.defaultProductPrefix,
          numericDigitLength: Number(skuSettings.numericDigitLength),
          variantSeparator: skuSettings.variantSeparator,
        },
      });
      setNotice(
        locale === 'km'
          ? 'បានរក្សាទុកការកំណត់ SKU ដោយជោគជ័យ។'
          : 'SKU settings updated successfully.',
      );
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const sampleSeq = String(skuSettings.nextSequenceNumber).padStart(
    skuSettings.numericDigitLength,
    '0',
  );
  const sampleProductSku = `${skuSettings.defaultProductPrefix.toUpperCase()}${skuSettings.variantSeparator}${sampleSeq}`;
  const sampleVariantSku = `${sampleProductSku}${skuSettings.variantSeparator}BLK${skuSettings.variantSeparator}M`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase3.catalogMetaTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.phase3.catalogMetaSubtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadMeta()}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{messages.controls.refresh}</span>
        </button>
      </div>

      <Phase3SchemaNotice schemaReady={schemaReady} />

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Interactive Segmented Tabs */}
      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
        {(
          [
            ['brands', locale === 'km' ? 'ម៉ាកទំនិញ' : 'Brands'],
            ['categories', locale === 'km' ? 'ប្រភេទទំនិញ' : 'Categories'],
            ['specs', locale === 'km' ? 'ពណ៌ និងទំហំ' : 'Colors & Sizes'],
            ['sku', locale === 'km' ? 'ការកំណត់ SKU' : 'SKU Rules'],
          ] as Array<[MetaSubTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === key
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 'brands' && (
        <div className="space-y-6">
          {canCreate && (
            <form
              onSubmit={handleCreateBrand}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-4 gap-4 items-end"
            >
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {locale === 'km' ? 'លេខកូដម៉ាក' : 'Brand Code'}
                </span>
                <input
                  required
                  value={brandCode}
                  onChange={(e) => setBrandCode(e.target.value)}
                  placeholder="SAMSONITE"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm uppercase"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {locale === 'km' ? 'ឈ្មោះ (EN)' : 'Name (EN)'}
                </span>
                <input
                  required
                  value={brandNameEn}
                  onChange={(e) => setBrandNameEn(e.target.value)}
                  placeholder="Samsonite"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {locale === 'km' ? 'ឈ្មោះ (KM)' : 'Name (KM)'}
                </span>
                <input
                  required
                  value={brandNameKm}
                  onChange={(e) => setBrandNameKm(e.target.value)}
                  placeholder="សាំសូណៃ"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </label>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{messages.controls.create}</span>
              </button>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">Code</th>
                    <th className="px-5 py-3">{locale === 'km' ? 'ឈ្មោះ (EN)' : 'Name (EN)'}</th>
                    <th className="px-5 py-3">{locale === 'km' ? 'ឈ្មោះ (KM)' : 'Name (KM)'}</th>
                    <th className="px-5 py-3">{messages.users.status}</th>
                    {canEdit && <th className="px-5 py-3 text-right">{messages.users.actions}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {brands.map((brand) => (
                    <tr key={brand.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3 font-mono text-xs font-medium">{brand.code}</td>
                      <td className="px-5 py-3 text-xs">{brand.nameEn}</td>
                      <td className="px-5 py-3 text-xs">{brand.nameKm}</td>
                      <td className="px-5 py-3 text-xs">
                        <span
                          className={
                            brand.isActive
                              ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                              : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {brand.isActive ? messages.status.active : messages.status.inactive}
                        </span>
                      </td>
                      {canEdit && (
                        <td className="px-5 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => void handleToggleBrandActive(brand)}
                            className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                          >
                            {brand.isActive
                              ? messages.users.deactivate
                              : messages.users.activate}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {!loading && brands.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                        {locale === 'km' ? 'មិនទាន់មានម៉ាកទំនិញនៅឡើយទេ។' : 'No brands recorded yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'categories' && (
        <div className="space-y-6">
          {canCreate && (
            <form
              onSubmit={handleCreateCategory}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-4 items-end"
            >
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Code</span>
                <input
                  required
                  value={catCode}
                  onChange={(e) => setCatCode(e.target.value)}
                  placeholder="BACKPACK"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm uppercase"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  SKU Prefix
                </span>
                <input
                  required
                  value={catPrefix}
                  onChange={(e) => setCatPrefix(e.target.value)}
                  placeholder="BPK"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm uppercase"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {locale === 'km' ? 'ប្រភេទមេ' : 'Parent Category'}
                </span>
                <select
                  value={catParentId}
                  onChange={(e) => setCatParentId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="">{locale === 'km' ? 'គ្មាន (កម្រិតដំបូង)' : 'None (Root)'}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {locale === 'km' ? c.nameKm : c.nameEn}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {locale === 'km' ? 'ឈ្មោះ (EN)' : 'Name (EN)'}
                </span>
                <input
                  required
                  value={catNameEn}
                  onChange={(e) => setCatNameEn(e.target.value)}
                  placeholder="Backpack"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {locale === 'km' ? 'ឈ្មោះ (KM)' : 'Name (KM)'}
                </span>
                <input
                  required
                  value={catNameKm}
                  onChange={(e) => setCatNameKm(e.target.value)}
                  placeholder="កាបូបស្ពាយខ្នង"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </label>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{messages.controls.create}</span>
              </button>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">Code · Prefix</th>
                    <th className="px-5 py-3">{locale === 'km' ? 'ឈ្មោះ (EN / KM)' : 'Name'}</th>
                    <th className="px-5 py-3">{locale === 'km' ? 'ប្រភេទមេ' : 'Parent'}</th>
                    <th className="px-5 py-3">{messages.users.status}</th>
                    <th className="px-5 py-3 text-right">{messages.users.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {categories.map((cat) => {
                    const parent = categories.find((p) => p.id === cat.parentId);
                    return (
                      <tr key={cat.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-5 py-3 font-mono text-xs">
                          <span className="font-semibold">{cat.code}</span>
                          <span className="text-slate-400"> · {cat.skuPrefix}</span>
                        </td>
                        <td className="px-5 py-3 text-xs">
                          <span className="font-medium">{cat.nameEn}</span>
                          <span className="text-slate-500"> · {cat.nameKm}</span>
                        </td>
                        <td className="px-5 py-3 text-xs text-slate-500 dark:text-slate-400">
                          {parent ? (locale === 'km' ? parent.nameKm : parent.nameEn) : '—'}
                        </td>
                        <td className="px-5 py-3 text-xs">
                          <span
                            className={
                              cat.isActive
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {cat.isActive ? messages.status.active : messages.status.inactive}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-right space-x-3 whitespace-nowrap">
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => void handleToggleCategoryActive(cat)}
                              className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              {cat.isActive ? messages.users.deactivate : messages.users.activate}
                            </button>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteCategory(cat)}
                              title="Safe delete (blocked if referenced)"
                              className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {!loading && categories.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                        {locale === 'km'
                          ? 'មិនទាន់មានប្រភេទទំនិញនៅឡើយទេ។'
                          : 'No categories created yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'specs' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Colors */}
          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold">
                {locale === 'km' ? 'ពណ៌កាបូប (Colors)' : 'Colors'}
              </h2>
            </div>
            {canCreate && (
              <form
                onSubmit={handleCreateColor}
                className="p-4 border-b border-slate-200 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-5 gap-2.5 items-end"
              >
                <input
                  required
                  value={colorCode}
                  onChange={(e) => setColorCode(e.target.value)}
                  placeholder="BLK"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs uppercase"
                />
                <input
                  required
                  value={colorNameEn}
                  onChange={(e) => setColorNameEn(e.target.value)}
                  placeholder="Black"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <input
                  required
                  value={colorNameKm}
                  onChange={(e) => setColorNameKm(e.target.value)}
                  placeholder="ខ្មៅ"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <input
                  type="color"
                  value={colorHex}
                  onChange={(e) => setColorHex(e.target.value)}
                  className="h-8 w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 cursor-pointer"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.controls.create}
                </button>
              </form>
            )}
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {colors.map((c) => (
                <div key={c.id} className="px-5 py-3 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="w-3.5 h-3.5 rounded-sm border border-slate-300 dark:border-slate-700 shrink-0"
                      style={{ backgroundColor: c.hexCode ?? '#64748b' }}
                    />
                    <span className="font-mono font-semibold">{c.code}</span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {c.nameEn} · {c.nameKm}
                    </span>
                  </div>
                  <span className="font-mono text-slate-400">{c.hexCode ?? '—'}</span>
                </div>
              ))}
            </div>
          </section>

          {/* Sizes */}
          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold">
                {locale === 'km' ? 'ទំហំកាបូប (Sizes)' : 'Sizes'}
              </h2>
            </div>
            {canCreate && (
              <form
                onSubmit={handleCreateSize}
                className="p-4 border-b border-slate-200 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-5 gap-2.5 items-end"
              >
                <input
                  required
                  value={sizeCode}
                  onChange={(e) => setSizeCode(e.target.value)}
                  placeholder="XL"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs uppercase"
                />
                <input
                  required
                  value={sizeNameEn}
                  onChange={(e) => setSizeNameEn(e.target.value)}
                  placeholder="Extra Large"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <input
                  required
                  value={sizeNameKm}
                  onChange={(e) => setSizeNameKm(e.target.value)}
                  placeholder="ធំពិសេស"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <input
                  type="number"
                  min={0}
                  value={sizeOrder}
                  onChange={(e) => setSizeOrder(Number(e.target.value))}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.controls.create}
                </button>
              </form>
            )}
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {sizes.map((s) => (
                <div key={s.id} className="px-5 py-3 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono font-semibold">{s.code}</span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {s.nameEn} · {s.nameKm}
                    </span>
                  </div>
                  <span className="font-mono text-slate-400 tabular-nums">#{s.sortOrder}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {subTab === 'sku' && (
        <section className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5 max-w-3xl">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">
              {locale === 'km'
                ? 'ការកំណត់លេខកូដ SKU ដោយ Admin (ដាច់ដោយឡែកពី Document Numbering)'
                : 'Admin SKU Rules (Isolated from Document Numbering)'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {locale === 'km'
                ? 'SKU ដែលបានបង្កើត ឬបិទដំណើរការ មិនអាចយកមកប្រើឡើងវិញបានទេ។'
                : 'Issued and retired SKUs are permanently tracked in issued_sku_registry and never reused.'}
            </p>
          </div>

          <form onSubmit={handleSaveSkuSettings} className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'បុព្វបទលំនាំដើម (Prefix)' : 'Default Prefix'}
              </span>
              <input
                disabled={!canManageSettings}
                value={skuSettings.defaultProductPrefix}
                onChange={(e) =>
                  setSkuSettings((prev) => ({ ...prev, defaultProductPrefix: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm uppercase font-mono"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ចំនួនខ្ទង់លេខ' : 'Digit Length (3–8)'}
              </span>
              <input
                type="number"
                min={3}
                max={8}
                disabled={!canManageSettings}
                value={skuSettings.numericDigitLength}
                onChange={(e) =>
                  setSkuSettings((prev) => ({
                    ...prev,
                    numericDigitLength: Number(e.target.value),
                  }))
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'សញ្ញាខណ្ឌ (Separator)' : 'Separator'}
              </span>
              <input
                maxLength={3}
                disabled={!canManageSettings}
                value={skuSettings.variantSeparator}
                onChange={(e) =>
                  setSkuSettings((prev) => ({ ...prev, variantSeparator: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
              />
            </label>

            <div className="sm:col-span-3 pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="text-xs text-slate-600 dark:text-slate-400 space-y-1 font-mono">
                <p>Product SKU Preview: {sampleProductSku}</p>
                <p>Variant SKU Preview: {sampleVariantSku}</p>
              </div>
              {canManageSettings && (
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer self-start"
                >
                  {messages.controls.save}
                </button>
              )}
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
