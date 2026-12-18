import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { ActionConfirmDialog, type ConfirmActionSpec } from '@/src/components/common/ActionConfirmDialog';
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

  // Brand create/edit state
  const [editingBrandId, setEditingBrandId] = useState<string | null>(null);
  const [brandCode, setBrandCode] = useState('');
  const [brandNameEn, setBrandNameEn] = useState('');
  const [brandNameKm, setBrandNameKm] = useState('');

  // Category create/edit state
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [catCode, setCatCode] = useState('');
  const [catPrefix, setCatPrefix] = useState('BAG');
  const [catParentId, setCatParentId] = useState('');
  const [catNameEn, setCatNameEn] = useState('');
  const [catNameKm, setCatNameKm] = useState('');

  // Color create/edit state
  const [editingColorId, setEditingColorId] = useState<string | null>(null);
  const [colorCode, setColorCode] = useState('');
  const [colorNameEn, setColorNameEn] = useState('');
  const [colorNameKm, setColorNameKm] = useState('');
  const [colorHex, setColorHex] = useState('#0f766e');

  // Size create/edit state
  const [editingSizeId, setEditingSizeId] = useState<string | null>(null);
  const [sizeCode, setSizeCode] = useState('');
  const [sizeNameEn, setSizeNameEn] = useState('');
  const [sizeNameKm, setSizeNameKm] = useState('');
  const [sizeOrder, setSizeOrder] = useState(1);

  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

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

  const resetBrandForm = () => {
    setEditingBrandId(null);
    setBrandCode('');
    setBrandNameEn('');
    setBrandNameKm('');
  };

  const handleSaveBrand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      if (editingBrandId) {
        await apiFetch(`/api/catalog/brands/${editingBrandId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { code: brandCode.trim(), nameEn: brandNameEn.trim(), nameKm: brandNameKm.trim() },
        });
        setNotice(locale === 'km' ? 'បានកែប្រែព័ត៌មានម៉ាកទំនិញ។' : 'Brand updated successfully.');
      } else {
        await apiFetch('/api/catalog/brands', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            code: brandCode.trim(),
            nameEn: brandNameEn.trim(),
            nameKm: brandNameKm.trim(),
            isActive: true,
          },
        });
        setNotice(locale === 'km' ? 'បានបង្កើតម៉ាកថ្មីដោយជោគជ័យ។' : 'Brand created successfully.');
      }
      resetBrandForm();
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleBrandActive = (brand: BrandRecord) => {
    if (!accessToken) return;
    const nextActive = !brand.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការម៉ាកទំនិញ'
          : 'Activate Brand'
        : locale === 'km'
          ? 'បិទដំណើរការម៉ាកទំនិញ'
          : 'Deactivate Brand',
      targetLabel: brand.code,
      targetMeta: locale === 'km' ? brand.nameKm : brand.nameEn,
      description: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការម៉ាកនេះឡើងវិញសម្រាប់ទំនិញថ្មី។'
          : 'Re-enable this brand for product selection.'
        : locale === 'km'
          ? 'ម៉ាកដែលបិទដំណើរការមិនបង្ហាញសម្រាប់ទំនិញថ្មីទេ ប៉ុន្តែទំនិញចាស់នៅរក្សាដដែល។'
          : 'Deactivated brands are hidden from new products while existing products remain intact.',
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        setError(null);
        await apiFetch(`/api/catalog/brands/${brand.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { isActive: nextActive },
        });
        await loadMeta();
      },
    });
  };

  const requestDeleteBrand = (brand: BrandRecord) => {
    if (!accessToken) return;
    setConfirmRequest({
      severity: 'danger',
      title: locale === 'km' ? 'បញ្ជាក់ការលុបម៉ាកទំនិញ' : 'Delete Brand',
      targetLabel: brand.code,
      targetMeta: locale === 'km' ? brand.nameKm : brand.nameEn,
      description:
        locale === 'km'
          ? 'ការលុបអាចធ្វើបានតែប្រសិនបើម៉ាកនេះមិនទាន់ត្រូវបានភ្ជាប់ជាមួយទំនិញណាមួយឡើយ។'
          : 'Brands can only be deleted if no products reference them.',
      impactNotes: [
        locale === 'km'
          ? 'ប្រសិនបើមានទំនិញប្រើប្រាស់ម៉ាកនេះរួចហើយ ប្រព័ន្ធនឹងបដិសេធការលុប។'
          : 'Deletion is blocked by the server if any products reference this brand.',
      ],
      confirmLabel: messages.controls.delete,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/catalog/brands/${brand.id}`, {
          method: 'DELETE',
          accessToken,
          locale,
        });
        setNotice(locale === 'km' ? 'បានលុបម៉ាកទំនិញ។' : 'Brand deleted.');
        await loadMeta();
      },
    });
  };

  const resetCategoryForm = () => {
    setEditingCatId(null);
    setCatCode('');
    setCatPrefix('BAG');
    setCatParentId('');
    setCatNameEn('');
    setCatNameKm('');
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      if (editingCatId) {
        await apiFetch(`/api/catalog/categories/${editingCatId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            code: catCode.trim(),
            skuPrefix: catPrefix.trim(),
            parentId: catParentId || null,
            nameEn: catNameEn.trim(),
            nameKm: catNameKm.trim(),
          },
        });
        setNotice(locale === 'km' ? 'បានកែប្រែប្រភេទទំនិញ។' : 'Category updated successfully.');
      } else {
        await apiFetch('/api/catalog/categories', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            code: catCode.trim(),
            skuPrefix: catPrefix.trim(),
            parentId: catParentId || null,
            nameEn: catNameEn.trim(),
            nameKm: catNameKm.trim(),
            isActive: true,
          },
        });
        setNotice(locale === 'km' ? 'បានបង្កើតប្រភេទទំនិញថ្មី។' : 'Category created successfully.');
      }
      resetCategoryForm();
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleCategoryActive = (cat: CategoryRecord) => {
    if (!accessToken) return;
    const nextActive = !cat.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការប្រភេទទំនិញ'
          : 'Activate Category'
        : locale === 'km'
          ? 'បិទដំណើរការប្រភេទទំនិញ'
          : 'Deactivate Category',
      targetLabel: cat.code,
      targetMeta: locale === 'km' ? cat.nameKm : cat.nameEn,
      description: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការប្រភេទទំនិញនេះឡើងវិញ។'
          : 'Re-enable this category for new products.'
        : locale === 'km'
          ? 'បិទដំណើរការប្រភេទទំនិញនេះពីជម្រើសបង្កើតទំនិញថ្មី។'
          : 'Deactivate this category from new product forms while preserving existing items.',
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        setError(null);
        await apiFetch(`/api/catalog/categories/${cat.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { isActive: nextActive },
        });
        await loadMeta();
      },
    });
  };

  const requestDeleteCategory = (cat: CategoryRecord) => {
    if (!accessToken) return;
    setConfirmRequest({
      severity: 'danger',
      title: locale === 'km' ? 'បញ្ជាក់ការលុបប្រភេទទំនិញ' : 'Delete Category',
      targetLabel: cat.code,
      targetMeta: locale === 'km' ? cat.nameKm : cat.nameEn,
      description:
        locale === 'km'
          ? 'ការលុបអាចធ្វើបានតែប្រសិនបើគ្មានទំនិញ ឬប្រភេទរងកំពុងប្រើប្រាស់ប្រភេទនេះ។'
          : 'Categories can only be deleted when no products or child categories reference them.',
      confirmLabel: messages.controls.delete,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/catalog/categories/${cat.id}`, {
          method: 'DELETE',
          accessToken,
          locale,
        });
        setNotice(locale === 'km' ? 'បានលុបប្រភេទទំនិញ។' : 'Category deleted.');
        await loadMeta();
      },
    });
  };

  const resetColorForm = () => {
    setEditingColorId(null);
    setColorCode('');
    setColorNameEn('');
    setColorNameKm('');
    setColorHex('#0f766e');
  };

  const handleSaveColor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      if (editingColorId) {
        await apiFetch(`/api/catalog/colors/${editingColorId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            code: colorCode.trim(),
            nameEn: colorNameEn.trim(),
            nameKm: colorNameKm.trim(),
            hexCode: colorHex,
          },
        });
        setNotice(locale === 'km' ? 'បានកែប្រែពណ៌ទំនិញ។' : 'Color updated.');
      } else {
        await apiFetch('/api/catalog/colors', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            code: colorCode.trim(),
            nameEn: colorNameEn.trim(),
            nameKm: colorNameKm.trim(),
            hexCode: colorHex,
          },
        });
        setNotice(locale === 'km' ? 'បានបង្កើតពណ៌ថ្មី។' : 'Color created.');
      }
      resetColorForm();
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleColorActive = (color: ColorRecord) => {
    if (!accessToken) return;
    const nextActive = !color.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការពណ៌'
          : 'Activate Color'
        : locale === 'km'
          ? 'បិទដំណើរការពណ៌'
          : 'Deactivate Color',
      targetLabel: color.code,
      targetMeta: locale === 'km' ? color.nameKm : color.nameEn,
      description: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការពណ៌នេះឡើងវិញ។'
          : 'Re-enable this color option.'
        : locale === 'km'
          ? 'បិទដំណើរការពណ៌នេះសម្រាប់ជម្រើសថ្មីៗ។'
          : 'Hide this color from new variants while keeping existing variants intact.',
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        setError(null);
        await apiFetch(`/api/catalog/colors/${color.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { isActive: nextActive },
        });
        await loadMeta();
      },
    });
  };

  const requestDeleteColor = (color: ColorRecord) => {
    if (!accessToken) return;
    setConfirmRequest({
      severity: 'danger',
      title: locale === 'km' ? 'បញ្ជាក់ការលុបពណ៌' : 'Delete Color',
      targetLabel: color.code,
      targetMeta: locale === 'km' ? color.nameKm : color.nameEn,
      description:
        locale === 'km'
          ? 'ការលុបពណ៌អាចធ្វើបានតែប្រសិនបើមិនទាន់មានទំនិញប្រើប្រាស់ពណ៌នេះ។'
          : 'Colors can only be deleted when no product variants reference them.',
      confirmLabel: messages.controls.delete,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/catalog/colors/${color.id}`, {
          method: 'DELETE',
          accessToken,
          locale,
        });
        setNotice(locale === 'km' ? 'បានលុបពណ៌។' : 'Color deleted.');
        await loadMeta();
      },
    });
  };

  const resetSizeForm = () => {
    setEditingSizeId(null);
    setSizeCode('');
    setSizeNameEn('');
    setSizeNameKm('');
    setSizeOrder(sizes.length + 1);
  };

  const handleSaveSize = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      if (editingSizeId) {
        await apiFetch(`/api/catalog/sizes/${editingSizeId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            code: sizeCode.trim(),
            nameEn: sizeNameEn.trim(),
            nameKm: sizeNameKm.trim(),
            sortOrder: Number(sizeOrder),
          },
        });
        setNotice(locale === 'km' ? 'បានកែប្រែទំហំទំនិញ។' : 'Size updated.');
      } else {
        await apiFetch('/api/catalog/sizes', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            code: sizeCode.trim(),
            nameEn: sizeNameEn.trim(),
            nameKm: sizeNameKm.trim(),
            sortOrder: Number(sizeOrder),
          },
        });
        setNotice(locale === 'km' ? 'បានបង្កើតទំហំថ្មី។' : 'Size created.');
      }
      resetSizeForm();
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleSizeActive = (size: SizeRecord) => {
    if (!accessToken) return;
    const nextActive = !size.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការទំហំ'
          : 'Activate Size'
        : locale === 'km'
          ? 'បិទដំណើរការទំហំ'
          : 'Deactivate Size',
      targetLabel: size.code,
      targetMeta: locale === 'km' ? size.nameKm : size.nameEn,
      description: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការទំហំនេះឡើងវិញ។'
          : 'Re-enable this size option.'
        : locale === 'km'
          ? 'បិទដំណើរការទំហំនេះសម្រាប់ជម្រើសថ្មីៗ។'
          : 'Hide this size from new variants while keeping existing variants intact.',
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        setError(null);
        await apiFetch(`/api/catalog/sizes/${size.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { isActive: nextActive },
        });
        await loadMeta();
      },
    });
  };

  const requestDeleteSize = (size: SizeRecord) => {
    if (!accessToken) return;
    setConfirmRequest({
      severity: 'danger',
      title: locale === 'km' ? 'បញ្ជាក់ការលុបទំហំ' : 'Delete Size',
      targetLabel: size.code,
      targetMeta: locale === 'km' ? size.nameKm : size.nameEn,
      description:
        locale === 'km'
          ? 'ការលុបទំហំអាចធ្វើបានតែប្រសិនបើមិនទាន់មានទំនិញប្រើប្រាស់ទំហំនេះ។'
          : 'Sizes can only be deleted when no product variants reference them.',
      confirmLabel: messages.controls.delete,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/catalog/sizes/${size.id}`, {
          method: 'DELETE',
          accessToken,
          locale,
        });
        setNotice(locale === 'km' ? 'បានលុបទំហំ។' : 'Size deleted.');
        await loadMeta();
      },
    });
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
          ? 'បានរក្សាទុកការកំណត់លេខកូដទំនិញដោយជោគជ័យ។'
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
            ['sku', locale === 'km' ? 'ការកំណត់លេខកូដទំនិញ' : 'SKU Rules'],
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
          {(canCreate || editingBrandId) && (
            <form
              onSubmit={handleSaveBrand}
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
                  {locale === 'km' ? 'ឈ្មោះ (ភាសាអង់គ្លេស)' : 'Name (English)'}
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
                  {locale === 'km' ? 'ឈ្មោះ (ភាសាខ្មែរ)' : 'Name (Khmer)'}
                </span>
                <input
                  required
                  value={brandNameKm}
                  onChange={(e) => setBrandNameKm(e.target.value)}
                  placeholder="សាំសូណៃ"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{editingBrandId ? messages.controls.save : messages.controls.create}</span>
                </button>
                {editingBrandId && (
                  <button
                    type="button"
                    onClick={resetBrandForm}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                  >
                    {messages.controls.cancel}
                  </button>
                )}
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">{locale === 'km' ? 'លេខកូដ' : 'Code'}</th>
                    <th className="px-5 py-3">{locale === 'km' ? 'ឈ្មោះ' : 'Name'}</th>
                    <th className="px-5 py-3">{messages.users.status}</th>
                    {(canEdit || canDelete) && (
                      <th className="px-5 py-3 text-right">{messages.users.actions}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {brands.map((brand) => (
                    <tr key={brand.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3 font-mono text-xs font-medium">{brand.code}</td>
                      <td className="px-5 py-3 text-xs">
                        {locale === 'km' ? brand.nameKm : brand.nameEn}
                      </td>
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
                      {(canEdit || canDelete) && (
                        <td className="px-5 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-3">
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingBrandId(brand.id);
                                  setBrandCode(brand.code);
                                  setBrandNameEn(brand.nameEn);
                                  setBrandNameKm(brand.nameKm);
                                }}
                                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>{messages.users.edit}</span>
                              </button>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => requestToggleBrandActive(brand)}
                                className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                              >
                                {brand.isActive
                                  ? messages.users.deactivate
                                  : messages.users.activate}
                              </button>
                            )}
                            {canDelete && (
                              <button
                                type="button"
                                onClick={() => requestDeleteBrand(brand)}
                                title={messages.controls.delete}
                                aria-label={messages.controls.delete}
                                className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                  {!loading && brands.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-5 py-8 text-center text-xs text-slate-500">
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
          {(canCreate || editingCatId) && (
            <form
              onSubmit={handleSaveCategory}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-4 items-end"
            >
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {locale === 'km' ? 'លេខកូដ' : 'Code'}
                </span>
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
                  {locale === 'km' ? 'បុព្វបទកូដទំនិញ' : 'SKU Prefix'}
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
                  {categories
                    .filter((c) => c.id !== editingCatId)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {locale === 'km' ? c.nameKm : c.nameEn}
                      </option>
                    ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {locale === 'km' ? 'ឈ្មោះ (ភាសាអង់គ្លេស)' : 'Name (English)'}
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
                  {locale === 'km' ? 'ឈ្មោះ (ភាសាខ្មែរ)' : 'Name (Khmer)'}
                </span>
                <input
                  required
                  value={catNameKm}
                  onChange={(e) => setCatNameKm(e.target.value)}
                  placeholder="កាបូបស្ពាយខ្នង"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{editingCatId ? messages.controls.save : messages.controls.create}</span>
                </button>
                {editingCatId && (
                  <button
                    type="button"
                    onClick={resetCategoryForm}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                  >
                    {messages.controls.cancel}
                  </button>
                )}
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">
                      {locale === 'km' ? 'លេខកូដ · បុព្វបទ' : 'Code · Prefix'}
                    </th>
                    <th className="px-5 py-3">{locale === 'km' ? 'ឈ្មោះ' : 'Name'}</th>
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
                        <td className="px-5 py-3 text-xs font-medium">
                          {locale === 'km' ? cat.nameKm : cat.nameEn}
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
                        <td className="px-5 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-3">
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCatId(cat.id);
                                  setCatCode(cat.code);
                                  setCatPrefix(cat.skuPrefix);
                                  setCatParentId(cat.parentId ?? '');
                                  setCatNameEn(cat.nameEn);
                                  setCatNameKm(cat.nameKm);
                                }}
                                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>{messages.users.edit}</span>
                              </button>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => requestToggleCategoryActive(cat)}
                                className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                              >
                                {cat.isActive ? messages.users.deactivate : messages.users.activate}
                              </button>
                            )}
                            {canDelete && (
                              <button
                                type="button"
                                onClick={() => requestDeleteCategory(cat)}
                                title={messages.controls.delete}
                                aria-label={messages.controls.delete}
                                className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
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
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold">
                {locale === 'km' ? 'ពណ៌កាបូប' : 'Colors'}
              </h2>
              {editingColorId && (
                <button
                  type="button"
                  onClick={resetColorForm}
                  className="text-xs text-slate-500 hover:underline cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
              )}
            </div>
            {(canCreate || editingColorId) && (
              <form
                onSubmit={handleSaveColor}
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
                  placeholder={locale === 'km' ? 'ឈ្មោះពណ៌ (អង់គ្លេស)' : 'Black'}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <input
                  required
                  value={colorNameKm}
                  onChange={(e) => setColorNameKm(e.target.value)}
                  placeholder={locale === 'km' ? 'ខ្មៅ' : 'Khmer name'}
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
                  {editingColorId ? messages.controls.save : messages.controls.create}
                </button>
              </form>
            )}
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {colors.map((c) => (
                <div key={c.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3.5 h-3.5 rounded-sm border border-slate-300 dark:border-slate-700 shrink-0"
                      style={{ backgroundColor: c.hexCode ?? '#64748b' }}
                    />
                    <span className="font-mono font-semibold">{c.code}</span>
                    <span className="text-slate-600 dark:text-slate-300 truncate">
                      {locale === 'km' ? c.nameKm : c.nameEn}
                    </span>
                    {!c.isActive && (
                      <span className="text-[11px] text-slate-400">({messages.status.inactive})</span>
                    )}
                  </div>
                  <div className="inline-flex items-center gap-2.5 shrink-0">
                    <span className="font-mono text-slate-400 hidden sm:inline">{c.hexCode ?? '—'}</span>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingColorId(c.id);
                          setColorCode(c.code);
                          setColorNameEn(c.nameEn);
                          setColorNameKm(c.nameKm);
                          setColorHex(c.hexCode ?? '#0f766e');
                        }}
                        title={messages.users.edit}
                        aria-label={messages.users.edit}
                        className="text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => requestToggleColorActive(c)}
                        className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        {c.isActive ? messages.users.deactivate : messages.users.activate}
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => requestDeleteColor(c)}
                        title={messages.controls.delete}
                        aria-label={messages.controls.delete}
                        className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Sizes */}
          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold">
                {locale === 'km' ? 'ទំហំកាបូប' : 'Sizes'}
              </h2>
              {editingSizeId && (
                <button
                  type="button"
                  onClick={resetSizeForm}
                  className="text-xs text-slate-500 hover:underline cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
              )}
            </div>
            {(canCreate || editingSizeId) && (
              <form
                onSubmit={handleSaveSize}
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
                  placeholder={locale === 'km' ? 'ឈ្មោះទំហំ (អង់គ្លេស)' : 'Extra Large'}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <input
                  required
                  value={sizeNameKm}
                  onChange={(e) => setSizeNameKm(e.target.value)}
                  placeholder={locale === 'km' ? 'ធំពិសេស' : 'Khmer name'}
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
                  {editingSizeId ? messages.controls.save : messages.controls.create}
                </button>
              </form>
            )}
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {sizes.map((s) => (
                <div key={s.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-mono font-semibold">{s.code}</span>
                    <span className="text-slate-600 dark:text-slate-300 truncate">
                      {locale === 'km' ? s.nameKm : s.nameEn}
                    </span>
                    {!s.isActive && (
                      <span className="text-[11px] text-slate-400">({messages.status.inactive})</span>
                    )}
                  </div>
                  <div className="inline-flex items-center gap-2.5 shrink-0">
                    <span className="font-mono text-slate-400 tabular-nums">#{s.sortOrder}</span>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSizeId(s.id);
                          setSizeCode(s.code);
                          setSizeNameEn(s.nameEn);
                          setSizeNameKm(s.nameKm);
                          setSizeOrder(s.sortOrder);
                        }}
                        title={messages.users.edit}
                        aria-label={messages.users.edit}
                        className="text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => requestToggleSizeActive(s)}
                        className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        {s.isActive ? messages.users.deactivate : messages.users.activate}
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => requestDeleteSize(s)}
                        title={messages.controls.delete}
                        aria-label={messages.controls.delete}
                        className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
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
                ? 'ការកំណត់លេខកូដទំនិញដោយអ្នកគ្រប់គ្រង'
                : 'Admin SKU Rules (Isolated from Document Numbering)'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {locale === 'km'
                ? 'កូដទំនិញដែលបានបង្កើត ឬបិទដំណើរការ មិនអាចយកមកប្រើឡើងវិញបានទេ។'
                : 'Issued and retired SKUs are permanently tracked in issued_sku_registry and never reused.'}
            </p>
          </div>

          <form onSubmit={handleSaveSkuSettings} className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'បុព្វបទលំនាំដើម' : 'Default Prefix'}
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
                {locale === 'km' ? 'ចំនួនខ្ទង់លេខ (៣–៨)' : 'Digit Length (3–8)'}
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
                {locale === 'km' ? 'សញ្ញាខណ្ឌ' : 'Separator'}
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
                <p>
                  {locale === 'km' ? 'គំរូកូដទំនិញ៖' : 'Product SKU Preview:'} {sampleProductSku}
                </p>
                <p>
                  {locale === 'km' ? 'គំរូកូដប្រភេទរង៖' : 'Variant SKU Preview:'} {sampleVariantSku}
                </p>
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
      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
