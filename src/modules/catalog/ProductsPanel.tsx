import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Barcode,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ImagePlus,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ActionConfirmDialog, type ConfirmActionSpec } from '@/src/components/common/ActionConfirmDialog';
import { CameraBarcodeScannerModal } from '@/src/components/common/CameraBarcodeScannerModal';
import { Phase3SchemaNotice, usePhase3SchemaReady } from '@/src/components/common/Phase3SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { getPrimaryProductImage } from '@/src/lib/utils/posTerminal';
import { uploadProductMediaToPrivateStorage } from '@/src/lib/utils/productMediaStorage';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  BrandRecord,
  CategoryRecord,
  ColorRecord,
  ProductRecord,
  ProductVariantRecord,
  SizeRecord,
  WarehouseLocationRecord,
} from '@/src/types/domain';

interface ProductFormState {
  id?: string;
  sku: string;
  barcode: string;
  nameEn: string;
  nameKm: string;
  descriptionEn: string;
  descriptionKm: string;
  categoryId: string;
  brandId: string;
  retailPriceUsd: number;
  retailPriceKhr: number;
  wholesalePriceUsd: number;
  wholesalePriceKhr: number;
  weightKg: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  defaultLocationId: string;
  imageFileId: string | null;
  externalImageUrl: string;
  imagePreviewUrl: string | null;
  isActive: boolean;
}

const EMPTY_PRODUCT_FORM: ProductFormState = {
  sku: '',
  barcode: '',
  nameEn: '',
  nameKm: '',
  descriptionEn: '',
  descriptionKm: '',
  categoryId: '',
  brandId: '',
  retailPriceUsd: 0,
  retailPriceKhr: 0,
  wholesalePriceUsd: 0,
  wholesalePriceKhr: 0,
  weightKg: '',
  lengthCm: '',
  widthCm: '',
  heightCm: '',
  defaultLocationId: '',
  imageFileId: null,
  externalImageUrl: '',
  imagePreviewUrl: null,
  isActive: true,
};

export function ProductsPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase3SchemaReady();

  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [brands, setBrands] = useState<BrandRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [colors, setColors] = useState<ColorRecord[]>([]);
  const [sizes, setSizes] = useState<SizeRecord[]>([]);
  const [locations, setLocations] = useState<WarehouseLocationRecord[]>([]);

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [showProductForm, setShowProductForm] = useState(false);
  const [productForm, setProductForm] = useState<ProductFormState>(EMPTY_PRODUCT_FORM);
  const [uploadingProductImage, setUploadingProductImage] = useState(false);
  const [expandedProductId, setExpandedProductId] = useState<string | null>(null);

  // Manual Variant Form (Create & Edit)
  const [variantTargetProduct, setVariantTargetProduct] = useState<ProductRecord | null>(null);
  const [editingVariant, setEditingVariant] = useState<ProductVariantRecord | null>(null);
  const [varColorId, setVarColorId] = useState('');
  const [varSizeId, setVarSizeId] = useState('');
  const [varSku, setVarSku] = useState('');
  const [varImageFileId, setVarImageFileId] = useState<string | null>(null);
  const [varImageUrl, setVarImageUrl] = useState('');
  const [varImagePreviewUrl, setVarImagePreviewUrl] = useState<string | null>(null);
  const [uploadingVariantImage, setUploadingVariantImage] = useState(false);
  const [varMinStock, setVarMinStock] = useState(2);
  const [varWeightOverride, setVarWeightOverride] = useState('');
  const [varLocationOverride, setVarLocationOverride] = useState('');
  const [varIsActive, setVarIsActive] = useState(true);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);
  const [cameraTarget, setCameraTarget] = useState<'search' | 'productBarcode' | null>(null);

  const canCreate = hasPermission('products.create');
  const canEdit = hasPermission('products.edit');
  const canDelete = hasPermission('products.delete');

  const loadAll = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: '1', pageSize: '50' });
      if (search.trim()) qs.set('search', search.trim());
      if (categoryFilter) qs.set('categoryId', categoryFilter);

      const [prodRes, metaRes] = await Promise.all([
        apiFetch<{ ok: true; products: ProductRecord[] }>(`/api/products?${qs.toString()}`, {
          accessToken,
          locale,
        }),
        apiFetch<{
          ok: true;
          brands: BrandRecord[];
          categories: CategoryRecord[];
          colors: ColorRecord[];
          sizes: SizeRecord[];
          locations: WarehouseLocationRecord[];
        }>('/api/catalog/meta', { accessToken, locale }),
      ]);

      setProducts(prodRes.products);
      setBrands(metaRes.brands);
      setCategories(metaRes.categories);
      setColors(metaRes.colors);
      setSizes(metaRes.sizes);
      setLocations(metaRes.locations);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, categoryFilter, locale, messages.errors.INTERNAL_ERROR, search]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleGenerateSku = async () => {
    if (!accessToken) return;
    const cat = categories.find((c) => c.id === productForm.categoryId);
    try {
      const res = await apiFetch<{ ok: true; sku: string }>('/api/catalog/sku-generate', {
        method: 'POST',
        accessToken,
        locale,
        body: { entityType: 'PRODUCT', categoryPrefix: cat?.skuPrefix },
      });
      setProductForm((prev) => ({ ...prev, sku: res.sku }));
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleGenerateBarcode = async () => {
    if (!accessToken) return;
    try {
      const res = await apiFetch<{ ok: true; barcode: string }>('/api/barcode/generate', {
        method: 'POST',
        accessToken,
        locale,
      });
      setProductForm((prev) => ({ ...prev, barcode: res.barcode }));
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleProductImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !accessToken) return;
    setError(null);
    setUploadingProductImage(true);
    try {
      const uploaded = await uploadProductMediaToPrivateStorage({
        file,
        accessToken,
        locale,
        entityType: 'PRODUCT',
        entityId: productForm.id ?? null,
      });
      setProductForm((prev) => ({
        ...prev,
        imageFileId: uploaded.fileId,
        externalImageUrl: '',
        imagePreviewUrl: uploaded.previewUrl,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setUploadingProductImage(false);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || uploadingProductImage) return;
    setError(null);
    setNotice(null);

    const payload = {
      sku: productForm.sku.trim(),
      barcode: productForm.barcode.trim() || null,
      nameEn: productForm.nameEn.trim(),
      nameKm: productForm.nameKm.trim(),
      descriptionEn: productForm.descriptionEn.trim(),
      descriptionKm: productForm.descriptionKm.trim(),
      categoryId: productForm.categoryId,
      brandId: productForm.brandId || null,
      retailPriceUsd: Number(productForm.retailPriceUsd),
      retailPriceKhr: Number(productForm.retailPriceKhr),
      wholesalePriceUsd: Number(productForm.wholesalePriceUsd),
      wholesalePriceKhr: Number(productForm.wholesalePriceKhr),
      weightKg: productForm.weightKg ? Number(productForm.weightKg) : null,
      lengthCm: productForm.lengthCm ? Number(productForm.lengthCm) : null,
      widthCm: productForm.widthCm ? Number(productForm.widthCm) : null,
      heightCm: productForm.heightCm ? Number(productForm.heightCm) : null,
      defaultLocationId: productForm.defaultLocationId || null,
      imageFileId: productForm.imageFileId || null,
      imageUrl: productForm.externalImageUrl.trim() || null,
      isActive: productForm.isActive,
    };

    try {
      if (productForm.id) {
        await apiFetch(`/api/products/${productForm.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: payload,
        });
        setNotice(locale === 'km' ? 'បានកែប្រែព័ត៌មានទំនិញ។' : 'Product updated.');
      } else {
        await apiFetch('/api/products', {
          method: 'POST',
          accessToken,
          locale,
          body: payload,
        });
        setNotice(locale === 'km' ? 'បានបង្កើតទំនិញថ្មី។' : 'Product created.');
      }
      setShowProductForm(false);
      setProductForm(EMPTY_PRODUCT_FORM);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const openEditProduct = (p: ProductRecord) => {
    setProductForm({
      id: p.id,
      sku: p.sku,
      barcode: p.barcode ?? '',
      nameEn: p.nameEn,
      nameKm: p.nameKm,
      descriptionEn: p.descriptionEn ?? '',
      descriptionKm: p.descriptionKm ?? '',
      categoryId: p.categoryId,
      brandId: p.brandId ?? '',
      retailPriceUsd: p.retailPriceUsd,
      retailPriceKhr: p.retailPriceKhr,
      wholesalePriceUsd: p.wholesalePriceUsd,
      wholesalePriceKhr: p.wholesalePriceKhr,
      weightKg: p.weightKg != null ? String(p.weightKg) : '',
      lengthCm: p.lengthCm != null ? String(p.lengthCm) : '',
      widthCm: p.widthCm != null ? String(p.widthCm) : '',
      heightCm: p.heightCm != null ? String(p.heightCm) : '',
      defaultLocationId: p.defaultLocationId ?? '',
      imageFileId: p.imageFileId ?? null,
      externalImageUrl: p.externalImageUrl ?? '',
      imagePreviewUrl: p.imageUrl ?? null,
      isActive: p.isActive,
    });
    setShowProductForm(true);
  };

  const openCreateVariant = (p: ProductRecord) => {
    setEditingVariant(null);
    setVariantTargetProduct(p);
    setVarColorId(colors[0]?.id ?? '');
    setVarSizeId(sizes[0]?.id ?? '');
    setVarSku('');
    setVarImageFileId(null);
    setVarImageUrl('');
    setVarImagePreviewUrl(null);
    setVarMinStock(2);
    setVarWeightOverride('');
    setVarLocationOverride('');
    setVarIsActive(true);
  };

  const openEditVariant = (p: ProductRecord, v: ProductVariantRecord) => {
    setEditingVariant(v);
    setVariantTargetProduct(p);
    setVarColorId(v.colorId);
    setVarSizeId(v.sizeId);
    setVarSku(v.sku);
    setVarImageFileId(v.imageFileId ?? null);
    setVarImageUrl(v.externalImageUrl ?? '');
    setVarImagePreviewUrl(v.imageUrl ?? null);
    setVarMinStock(v.minStockPcs ?? 0);
    setVarWeightOverride(v.weightKgOverride != null ? String(v.weightKgOverride) : '');
    setVarLocationOverride(v.locationOverrideId ?? '');
    setVarIsActive(v.isActive);
  };

  const closeVariantDrawer = () => {
    setVariantTargetProduct(null);
    setEditingVariant(null);
    setVarSku('');
    setVarImageFileId(null);
    setVarImageUrl('');
    setVarImagePreviewUrl(null);
    setVarWeightOverride('');
    setVarLocationOverride('');
  };

  const handleVariantImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !accessToken) return;
    setError(null);
    setUploadingVariantImage(true);
    try {
      const uploaded = await uploadProductMediaToPrivateStorage({
        file,
        accessToken,
        locale,
        entityType: 'VARIANT',
        entityId: editingVariant?.id ?? null,
      });
      setVarImageFileId(uploaded.fileId);
      setVarImageUrl('');
      setVarImagePreviewUrl(uploaded.previewUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setUploadingVariantImage(false);
    }
  };

  const handleGenerateVariantSku = async () => {
    if (!accessToken || !variantTargetProduct || editingVariant) return;
    const c = colors.find((item) => item.id === varColorId);
    const s = sizes.find((item) => item.id === varSizeId);
    try {
      const res = await apiFetch<{ ok: true; sku: string }>('/api/catalog/sku-generate', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          entityType: 'VARIANT',
          productSku: variantTargetProduct.sku,
          colorCode: c?.code,
          sizeCode: s?.code,
        },
      });
      setVarSku(res.sku);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleSaveVariant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !variantTargetProduct || uploadingVariantImage) return;
    setError(null);
    setNotice(null);
    try {
      if (editingVariant) {
        await apiFetch(`/api/variants/${editingVariant.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            imageFileId: varImageFileId || null,
            imageUrl: varImageUrl.trim() || null,
            minStockPcs: Number(varMinStock),
            weightKgOverride: varWeightOverride ? Number(varWeightOverride) : null,
            locationOverrideId: varLocationOverride || null,
            isActive: varIsActive,
          },
        });
        setExpandedProductId(variantTargetProduct.id);
        closeVariantDrawer();
        setNotice(
          locale === 'km'
            ? 'បានកែប្រែប្រភេទរងទំនិញដោយជោគជ័យ។'
            : 'Variant updated.',
        );
      } else {
        await apiFetch(`/api/products/${variantTargetProduct.id}/variants`, {
          method: 'POST',
          accessToken,
          locale,
          body: {
            colorId: varColorId,
            sizeId: varSizeId,
            sku: varSku.trim(),
            imageFileId: varImageFileId || null,
            imageUrl: varImageUrl.trim() || null,
            minStockPcs: Number(varMinStock),
            weightKgOverride: varWeightOverride ? Number(varWeightOverride) : null,
            locationOverrideId: varLocationOverride || null,
            isActive: varIsActive,
          },
        });
        setExpandedProductId(variantTargetProduct.id);
        closeVariantDrawer();
        setNotice(
          locale === 'km'
            ? 'បានបង្កើតប្រភេទរងទំនិញថ្មីដោយជោគជ័យ។'
            : 'Variant created manually.',
        );
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleProductActive = (product: ProductRecord) => {
    if (!accessToken) return;
    const nextActive = !product.isActive;
    const displayName = locale === 'km' ? product.nameKm : product.nameEn;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បញ្ជាក់ការបើកដំណើរការទំនិញ'
          : 'Activate Product'
        : locale === 'km'
          ? 'បញ្ជាក់ការបិទដំណើរការទំនិញ'
          : 'Deactivate Product',
      targetLabel: product.sku,
      targetMeta: displayName,
      description: nextActive
        ? locale === 'km'
          ? 'តើអ្នកពិតជាចង់បើកដំណើរការទំនិញនេះឡើងវិញមែនទេ?'
          : 'Re-enable this product so it can be selected in POS and purchasing?'
        : locale === 'km'
          ? 'តើអ្នកពិតជាចង់បិទដំណើរការទំនិញនេះមែនទេ?'
          : 'Deactivate this product from active POS and purchasing lists?',
      impactNotes: [
        locale === 'km'
          ? nextActive
            ? 'ទំនិញនេះនឹងបង្ហាញឡើងវិញក្នុងប្រព័ន្ធលក់ និងការបញ្ជាទិញ។'
            : 'ទំនិញដែលបិទដំណើរការមិនអាចលក់ថ្មីបានទេ ប៉ុន្តែប្រវត្តិស្តុក និងវិក្កយបត្រចាស់ត្រូវបានរក្សាទុក។'
          : nextActive
            ? 'The product will become selectable again in POS and purchasing.'
            : 'Deactivated products cannot be added to new orders, while historical sales and stock ledger records remain intact.',
      ],
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/products/${product.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { isActive: nextActive },
        });
        setNotice(
          nextActive
            ? locale === 'km'
              ? 'បានបើកដំណើរការទំនិញឡើងវិញ។'
              : 'Product activated.'
            : locale === 'km'
              ? 'បានបិទដំណើរការទំនិញ។'
              : 'Product deactivated.',
        );
        await loadAll();
      },
    });
  };

  const requestDeleteProduct = (product: ProductRecord) => {
    if (!accessToken) return;
    const displayName = locale === 'km' ? product.nameKm : product.nameEn;
    setConfirmRequest({
      severity: 'danger',
      title: locale === 'km' ? 'បញ្ជាក់ការលុបទំនិញ' : 'Delete Product',
      targetLabel: product.sku,
      targetMeta: displayName,
      description:
        locale === 'km'
          ? 'ការលុបជាអចិន្ត្រៃយ៍អាចធ្វើបានតែសម្រាប់ទំនិញដែលមិនទាន់មានប្រភេទរង ឬប្រវត្តិស្តុកប៉ុណ្ណោះ។'
          : 'Permanent deletion is only allowed when the product has no variants or transaction history.',
      impactNotes: [
        locale === 'km'
          ? `ប្រភេទរងបច្ចុប្បន្ន៖ ${product.variantCount ?? 0} · ស្តុកសរុប៖ ${product.totalAvailablePcs ?? 0} ឯកតា`
          : `Current variants: ${product.variantCount ?? 0} · Available stock: ${product.totalAvailablePcs ?? 0} PCS`,
        locale === 'km'
          ? 'ប្រសិនបើទំនិញមានប្រភេទរង ឬប្រវត្តិលក់/ស្តុក ប្រព័ន្ធនឹងបដិសេធការលុបដោយស្វ័យប្រវត្តិ (សូមប្រើ "បិទដំណើរការ" ជំនួសវិញ)។'
          : 'If this product has variants or historical records, the server will block deletion — use Deactivate instead.',
      ],
      confirmLabel: messages.controls.delete,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/products/${product.id}`, {
          method: 'DELETE',
          accessToken,
          locale,
        });
        setNotice(locale === 'km' ? 'បានលុបទំនិញដោយជោគជ័យ។' : 'Product deleted.');
        await loadAll();
      },
    });
  };

  const requestToggleVariantActive = (variant: ProductVariantRecord) => {
    if (!accessToken) return;
    const nextActive = !variant.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បញ្ជាក់ការបើកដំណើរការប្រភេទរង'
          : 'Activate Variant'
        : locale === 'km'
          ? 'បញ្ជាក់ការបិទដំណើរការប្រភេទរង'
          : 'Deactivate Variant',
      targetLabel: variant.sku,
      targetMeta: `${locale === 'km' ? variant.colorNameKm : variant.colorNameEn} · ${variant.sizeCode}`,
      description: nextActive
        ? locale === 'km'
          ? 'តើអ្នកចង់បើកដំណើរការប្រភេទរងនេះឡើងវិញមែនទេ?'
          : 'Re-enable this variant for POS and purchasing?'
        : locale === 'km'
          ? 'តើអ្នកចង់បិទដំណើរការប្រភេទរងនេះមែនទេ?'
          : 'Deactivate this variant from new transactions?',
      impactNotes: [
        locale === 'km'
          ? `ស្តុកបច្ចុប្បន្ន៖ ${variant.totalAvailablePcs ?? 0} ឯកតា (ប្រវត្តិស្តុក និងគណនេយ្យត្រូវបានរក្សាទុក)`
          : `Current stock: ${variant.totalAvailablePcs ?? 0} PCS (historical stock & ledger remain intact)`,
      ],
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        setError(null);
        await apiFetch(`/api/variants/${variant.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { isActive: nextActive },
        });
        await loadAll();
      },
    });
  };

  const requestDeleteVariant = (variant: ProductVariantRecord) => {
    if (!accessToken) return;
    setConfirmRequest({
      severity: 'danger',
      title: locale === 'km' ? 'បញ្ជាក់ការលុបប្រភេទរង' : 'Delete Variant',
      targetLabel: variant.sku,
      targetMeta: `${locale === 'km' ? variant.colorNameKm : variant.colorNameEn} · ${variant.sizeCode}`,
      description:
        locale === 'km'
          ? 'ការលុបប្រភេទរងអាចធ្វើបានតែសម្រាប់កូដទំនិញដែលមិនទាន់មានស្តុក ឬប្រវត្តិប្រតិបត្តិការប៉ុណ្ណោះ។'
          : 'Variants can only be permanently deleted if they have never been stocked, purchased, or sold.',
      impactNotes: [
        locale === 'km'
          ? 'ប្រសិនបើមានប្រវត្តិប្រតិបត្តិការរួចហើយ ប្រព័ន្ធនឹងការពារមិនឱ្យលុប (សូមប្រើបិទដំណើរការជំនួស)។'
          : 'If referenced by stock, sales, or purchase orders, deletion will be safely rejected.',
      ],
      confirmLabel: messages.controls.delete,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/variants/${variant.id}`, {
          method: 'DELETE',
          accessToken,
          locale,
        });
        setNotice(locale === 'km' ? 'បានលុបប្រភេទរងដោយជោគជ័យ។' : 'Variant deleted.');
        await loadAll();
      },
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase3.productsTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.phase3.productsSubtitle}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>

          {canCreate && (
            <button
              type="button"
              onClick={() => {
                setProductForm({
                  ...EMPTY_PRODUCT_FORM,
                  categoryId: categories[0]?.id ?? '',
                  brandId: brands[0]?.id ?? '',
                });
                setShowProductForm((prev) => !prev);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase3.newProduct}</span>
            </button>
          )}
        </div>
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

      {/* Create / Edit Product Form */}
      {showProductForm && (
        <form
          onSubmit={handleSaveProduct}
          className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-sm font-semibold">
              {productForm.id
                ? locale === 'km'
                  ? 'កែប្រែព័ត៌មានទំនិញ'
                  : 'Edit Product'
                : messages.phase3.newProduct}
            </h2>
            <button
              type="button"
              onClick={() => setShowProductForm(false)}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ឈ្មោះទំនិញ (ភាសាអង់គ្លេស)' : 'Product Name (English)'}
              </span>
              <input
                required
                value={productForm.nameEn}
                onChange={(e) => setProductForm((p) => ({ ...p, nameEn: e.target.value }))}
                placeholder="Urban Leather Tote"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ឈ្មោះទំនិញ (ភាសាខ្មែរ)' : 'Product Name (Khmer)'}
              </span>
              <input
                required
                value={productForm.nameKm}
                onChange={(e) => setProductForm((p) => ({ ...p, nameKm: e.target.value }))}
                placeholder="កាបូបស្បែកទាន់សម័យ"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ប្រភេទទំនិញ' : 'Category'}
              </span>
              <select
                required
                value={productForm.categoryId}
                onChange={(e) => setProductForm((p) => ({ ...p, categoryId: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                <option value="">--</option>
                {categories
                  .filter((c) => c.isActive)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {locale === 'km' ? c.nameKm : c.nameEn}
                    </option>
                  ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ម៉ាកទំនិញ' : 'Brand'}
              </span>
              <select
                value={productForm.brandId}
                onChange={(e) => setProductForm((p) => ({ ...p, brandId: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                <option value="">--</option>
                {brands
                  .filter((b) => b.isActive)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {locale === 'km' ? b.nameKm : b.nameEn}
                    </option>
                  ))}
              </select>
            </label>

            <div className="space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300 block">
                {messages.phase3.skuLabel}
              </span>
              <div className="flex gap-2">
                <input
                  value={productForm.sku}
                  onChange={(e) => setProductForm((p) => ({ ...p, sku: e.target.value }))}
                  placeholder="BAG-0001"
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono uppercase"
                />
                <button
                  type="button"
                  onClick={() => void handleGenerateSku()}
                  title={messages.phase3.autoSku}
                  className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300 block">
                {messages.phase3.barcodeLabel}
              </span>
              <div className="flex gap-2">
                <input
                  value={productForm.barcode}
                  onChange={(e) => setProductForm((p) => ({ ...p, barcode: e.target.value }))}
                  placeholder="2001234567890"
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                />
                <button
                  type="button"
                  onClick={() => setCameraTarget('productBarcode')}
                  title={locale === 'km' ? 'ស្កេនបាកូដដោយកាមេរ៉ា' : 'Scan Barcode with Camera'}
                  aria-label={locale === 'km' ? 'ស្កេនបាកូដដោយកាមេរ៉ា' : 'Scan Barcode with Camera'}
                  className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleGenerateBarcode()}
                  title={messages.phase3.autoBarcode}
                  className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                >
                  <Barcode className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ទីតាំងលំនាំដើម' : 'Default Location'}
              </span>
              <select
                value={productForm.defaultLocationId}
                onChange={(e) =>
                  setProductForm((p) => ({ ...p, defaultLocationId: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                <option value="">--</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.locationCode} ({loc.rack}/{loc.shelf}/{loc.bin})
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 pt-6 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={productForm.isActive}
                onChange={(e) => setProductForm((p) => ({ ...p, isActive: e.target.checked }))}
              />
              <span>{messages.status.active}</span>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {messages.phase3.retailUsd}
              </span>
              <input
                type="number"
                step="0.01"
                min={0}
                required
                value={productForm.retailPriceUsd}
                onChange={(e) =>
                  setProductForm((p) => ({ ...p, retailPriceUsd: Number(e.target.value) }))
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {messages.phase3.retailKhr}
              </span>
              <input
                type="number"
                step="100"
                min={0}
                required
                value={productForm.retailPriceKhr}
                onChange={(e) =>
                  setProductForm((p) => ({ ...p, retailPriceKhr: Number(e.target.value) }))
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {messages.phase3.wholesaleUsd}
              </span>
              <input
                type="number"
                step="0.01"
                min={0}
                required
                value={productForm.wholesalePriceUsd}
                onChange={(e) =>
                  setProductForm((p) => ({ ...p, wholesalePriceUsd: Number(e.target.value) }))
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {messages.phase3.wholesaleKhr}
              </span>
              <input
                type="number"
                step="100"
                min={0}
                required
                value={productForm.wholesalePriceKhr}
                onChange={(e) =>
                  setProductForm((p) => ({ ...p, wholesalePriceKhr: Number(e.target.value) }))
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ទម្ងន់ (គីឡូក្រាម)' : 'Weight (kg)'}
              </span>
              <input
                type="number"
                step="0.01"
                min={0}
                value={productForm.weightKg}
                onChange={(e) => setProductForm((p) => ({ ...p, weightKg: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'បណ្តោយ × ទទឹង × កម្ពស់ (សម)' : 'L × W × H (cm)'}
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  placeholder={locale === 'km' ? 'បណ្តោយ' : 'L'}
                  value={productForm.lengthCm}
                  onChange={(e) => setProductForm((p) => ({ ...p, lengthCm: e.target.value }))}
                  className="px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  placeholder={locale === 'km' ? 'ទទឹង' : 'W'}
                  value={productForm.widthCm}
                  onChange={(e) => setProductForm((p) => ({ ...p, widthCm: e.target.value }))}
                  className="px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  placeholder={locale === 'km' ? 'កម្ពស់' : 'H'}
                  value={productForm.heightCm}
                  onChange={(e) => setProductForm((p) => ({ ...p, heightCm: e.target.value }))}
                  className="px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </div>
            </label>
          </div>

          {/* Master Product Image Upload + Optional External URL */}
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300 block">
              {locale === 'km' ? 'រូបភាពទំនិញមេ (បង្ហោះពីឧបករណ៍ ឬដាក់តំណ URL)' : 'Master Product Image (Upload or URL)'}
            </span>
            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="relative w-20 h-20 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden shrink-0 p-1">
                {(productForm.imagePreviewUrl || productForm.externalImageUrl.trim()) ? (
                  <>
                    <img
                      src={productForm.imagePreviewUrl || productForm.externalImageUrl.trim()}
                      alt={productForm.nameEn || 'Product'}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain rounded-lg"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setProductForm((prev) => ({
                          ...prev,
                          imageFileId: null,
                          externalImageUrl: '',
                          imagePreviewUrl: null,
                        }))
                      }
                      aria-label={locale === 'km' ? 'លុបរូបភាព' : 'Remove image'}
                      className="absolute top-1 right-1 w-6 h-6 rounded-full bg-slate-900/75 text-white flex items-center justify-center hover:bg-red-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : (
                  <ImagePlus className="w-6 h-6 text-slate-400" />
                )}
              </div>

              <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                <div className="space-y-1.5">
                  <label className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg border border-teal-700/30 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-950/70 text-xs font-medium cursor-pointer">
                    {uploadingProductImage ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Upload className="w-4 h-4" />
                    )}
                    <span>
                      {uploadingProductImage
                        ? locale === 'km'
                          ? 'កំពុងបង្ហោះ...'
                          : 'Uploading...'
                        : locale === 'km'
                          ? 'បង្ហោះរូបភាពពីទូរស័ព្ទ / កុំព្យូទ័រ'
                          : 'Upload from Phone / PC'}
                    </span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/*"
                      disabled={uploadingProductImage}
                      onChange={(e) => void handleProductImageFileChange(e)}
                      className="hidden"
                    />
                  </label>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {productForm.imageFileId
                      ? locale === 'km'
                        ? 'បានភ្ជាប់រូបភាពផ្ទុកក្នុងប្រព័ន្ធ (Storage)'
                        : 'Uploaded to private storage'
                      : locale === 'km'
                        ? 'ទ្រទ្រង់ JPG, PNG, WEBP (បង្ហាប់ទំហំស្វ័យប្រវត្តិ)'
                        : 'Supports JPG, PNG, WEBP (auto-compressed)'}
                  </p>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ឬបញ្ចូលតំណរូបភាព (URL ជំនួស)' : 'Or external image URL (optional)'}
                  </span>
                  <input
                    type="url"
                    value={productForm.externalImageUrl}
                    onChange={(e) => {
                      const val = e.target.value;
                      setProductForm((p) => ({
                        ...p,
                        imageFileId: null,
                        imagePreviewUrl: null,
                        externalImageUrl: val,
                      }));
                    }}
                    placeholder="https://..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowProductForm(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
            <button
              type="submit"
              disabled={uploadingProductImage}
              className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
            >
              {messages.controls.save}
            </button>
          </div>
        </form>
      )}

      {/* Manual Variant Form Drawer (Create & Edit) */}
      {variantTargetProduct && (
        <form
          onSubmit={handleSaveVariant}
          className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-sm font-semibold">
                {editingVariant
                  ? locale === 'km'
                    ? 'កែប្រែប្រភេទរងទំនិញ'
                    : 'Edit Variant'
                  : messages.phase3.addVariant}{' '}
                — {locale === 'km' ? variantTargetProduct.nameKm : variantTargetProduct.nameEn}
              </h2>
              <p className="text-xs text-slate-500 font-mono">
                {editingVariant ? editingVariant.sku : variantTargetProduct.sku}
              </p>
            </div>
            <button
              type="button"
              onClick={closeVariantDrawer}
              className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ពណ៌' : 'Color'}
              </span>
              <select
                required
                disabled={Boolean(editingVariant)}
                value={varColorId}
                onChange={(e) => setVarColorId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60 text-sm"
              >
                <option value="">--</option>
                {colors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} · {locale === 'km' ? c.nameKm : c.nameEn}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ទំហំ' : 'Size'}
              </span>
              <select
                required
                disabled={Boolean(editingVariant)}
                value={varSizeId}
                onChange={(e) => setVarSizeId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60 text-sm"
              >
                <option value="">--</option>
                {sizes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {locale === 'km' ? s.nameKm : s.nameEn}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300 block">
                {locale === 'km' ? 'កូដប្រភេទរង' : 'Variant SKU'}
              </span>
              <div className="flex gap-2">
                <input
                  disabled={Boolean(editingVariant)}
                  value={varSku}
                  onChange={(e) => setVarSku(e.target.value)}
                  placeholder={locale === 'km' ? 'បង្កើតស្វ័យប្រវត្តិ ឬបញ្ចូលដោយដៃ' : 'Auto or custom SKU'}
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60 text-sm font-mono uppercase"
                />
                {!editingVariant && (
                  <button
                    type="button"
                    onClick={() => void handleGenerateVariantSku()}
                    className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {messages.phase3.minStock}
              </span>
              <input
                type="number"
                min={0}
                value={varMinStock}
                onChange={(e) => setVarMinStock(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
              />
            </label>

            <div className="sm:col-span-2 space-y-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300 block">
                {locale === 'km' ? 'រូបភាពប្រភេទរង (បង្ហោះ ឬដាក់ URL)' : 'Variant Image (Upload or URL)'}
              </span>
              <div className="flex items-center gap-3">
                <div className="relative w-16 h-16 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden shrink-0 p-0.5">
                  {(varImagePreviewUrl || varImageUrl.trim()) ? (
                    <>
                      <img
                        src={varImagePreviewUrl || varImageUrl.trim()}
                        alt={varSku || 'Variant'}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain rounded-md"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setVarImageFileId(null);
                          setVarImageUrl('');
                          setVarImagePreviewUrl(null);
                        }}
                        aria-label={locale === 'km' ? 'លុបរូបភាព' : 'Remove image'}
                        className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-slate-900/75 text-white flex items-center justify-center hover:bg-red-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </>
                  ) : (
                    <ImagePlus className="w-5 h-5 text-slate-400" />
                  )}
                </div>

                <div className="flex-1 space-y-2">
                  <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-teal-700/30 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-950/70 text-xs font-medium cursor-pointer">
                    {uploadingVariantImage ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {uploadingVariantImage
                        ? locale === 'km'
                          ? 'កំពុងបង្ហោះ...'
                          : 'Uploading...'
                        : locale === 'km'
                          ? 'បង្ហោះរូបភាព Variant'
                          : 'Upload Variant Photo'}
                    </span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/*"
                      disabled={uploadingVariantImage}
                      onChange={(e) => void handleVariantImageFileChange(e)}
                      className="hidden"
                    />
                  </label>
                  <input
                    type="url"
                    value={varImageUrl}
                    onChange={(e) => {
                      setVarImageFileId(null);
                      setVarImagePreviewUrl(null);
                      setVarImageUrl(e.target.value);
                    }}
                    placeholder="https://..."
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </div>
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'កែប្រែទម្ងន់ (គីឡូក្រាម)' : 'Weight Override (kg)'}
              </span>
              <input
                type="number"
                step="0.01"
                min={0}
                value={varWeightOverride}
                onChange={(e) => setVarWeightOverride(e.target.value)}
                placeholder={locale === 'km' ? 'ប្រើតាមទំនិញមេ' : 'Inherit product'}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'កែប្រែទីតាំងឃ្លាំង' : 'Location Override'}
              </span>
              <select
                value={varLocationOverride}
                onChange={(e) => setVarLocationOverride(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                <option value="">{locale === 'km' ? 'ប្រើតាមទំនិញមេ' : 'Inherit product'}</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.locationCode}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex items-center justify-between pt-2">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={varIsActive}
                onChange={(e) => setVarIsActive(e.target.checked)}
              />
              <span>{messages.status.active}</span>
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={closeVariantDrawer}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                disabled={uploadingVariantImage}
                className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
              >
                {editingVariant ? messages.controls.save : messages.phase3.addVariant}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search & Filter Toolbar */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex items-center gap-2.5 flex-1">
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                locale === 'km'
                  ? 'ស្វែងរកតាមលេខកូដទំនិញ បាកូដ ឬឈ្មោះទំនិញ...'
                  : 'Search by SKU, Barcode, or Product name...'
              }
              className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setCameraTarget('search')}
              title={locale === 'km' ? 'ស្កេនស្វែងរកតាមកាមេរ៉ា' : 'Scan Barcode to Search'}
              aria-label={locale === 'km' ? 'ស្កេនស្វែងរកតាមកាមេរ៉ា' : 'Scan Barcode to Search'}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/30 shrink-0 cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{locale === 'km' ? 'ស្កេន' : 'Scan'}</span>
            </button>
          </div>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">{locale === 'km' ? 'គ្រប់ប្រភេទទំនិញ' : 'All Categories'}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {locale === 'km' ? c.nameKm : c.nameEn}
              </option>
            ))}
          </select>
        </div>

        {/* Mobile Product Cards */}
        <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
          {products.map((p) => {
            const isExpanded = expandedProductId === p.id;
            const prodThumb = getPrimaryProductImage(p);
            const prodImgKey = `mob-prod-${p.id}:${prodThumb ?? ''}`;
            return (
              <div key={p.id} className="p-4 space-y-3">
                <div className="flex items-start gap-3">
                  {prodThumb && !failedImages[prodImgKey] ? (
                    <img
                      src={prodThumb}
                      alt={locale === 'km' ? p.nameKm : p.nameEn}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedImages((prev) => ({ ...prev, [prodImgKey]: true }))
                      }
                      className="w-12 h-12 rounded-lg object-contain p-0.5 border border-slate-200 dark:border-slate-700 shrink-0 bg-white dark:bg-slate-900"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
                      <ShoppingBag className="w-5 h-5 text-slate-400" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {locale === 'km' ? p.nameKm : p.nameEn}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500 truncate">
                      {p.sku} · {p.barcode ?? (locale === 'km' ? 'គ្មានបាកូដ' : 'No barcode')}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {(locale === 'km' ? p.categoryNameKm : p.categoryNameEn) ?? '—'} ·{' '}
                      <span className="font-semibold text-teal-700 dark:text-teal-400">
                        {p.totalAvailablePcs ?? 0} {locale === 'km' ? 'ឯកតា' : 'PCS'}
                      </span>
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 dark:bg-slate-950/60 p-2.5 rounded-lg tabular-nums">
                  <div>
                    <span className="text-[10px] text-slate-500 block">{messages.phase3.retailUsd}</span>
                    <span className="font-semibold">{formatMoney(p.retailPriceUsd, 'USD')}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">{messages.phase3.wholesaleUsd}</span>
                    <span className="font-semibold">{formatMoney(p.wholesalePriceUsd, 'USD')}</span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setExpandedProductId(isExpanded ? null : p.id)}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    <span>
                      {p.variantCount ?? 0} {locale === 'km' ? 'ប្រភេទរង' : 'Variants'}
                    </span>
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => openEditProduct(p)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>{messages.users.edit}</span>
                    </button>
                  )}
                  {canCreate && (
                    <button
                      type="button"
                      onClick={() => openCreateVariant(p)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
                    >
                      {locale === 'km' ? '+ ប្រភេទរង' : '+ Variant'}
                    </button>
                  )}
                </div>

                {isExpanded && (
                  <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                    {(p.variants ?? []).map((v) => (
                      <div
                        key={v.id}
                        className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-mono font-semibold truncate">{v.sku}</p>
                          <p className="text-[11px] text-slate-500">
                            {locale === 'km' ? v.colorNameKm : v.colorNameEn} · {v.sizeCode} ·{' '}
                            {locale === 'km' ? `អប្បបរមា ${v.minStockPcs}` : `Min ${v.minStockPcs}`} ·{' '}
                            <strong
                              className={
                                (v.totalAvailablePcs ?? 0) <= v.minStockPcs
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }
                            >
                              {v.totalAvailablePcs ?? 0} PCS
                            </strong>
                          </p>
                        </div>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => openEditVariant(p, v)}
                            className="shrink-0 min-h-[32px] px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-medium cursor-pointer"
                          >
                            {messages.users.edit}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {!loading && products.length === 0 && (
            <div className="p-6 text-center text-xs text-slate-500">
              {locale === 'km'
                ? 'មិនទាន់មានទំនិញត្រូវនឹងការស្វែងរកទេ។'
                : 'No products matched your filters.'}
            </div>
          )}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3">{locale === 'km' ? 'ទំនិញ' : 'Product'}</th>
                <th className="px-5 py-3">
                  {locale === 'km' ? 'លេខកូដទំនិញ · បាកូដ' : 'SKU · Barcode'}
                </th>
                <th className="px-5 py-3 text-right">{messages.phase3.retailUsd}</th>
                <th className="px-5 py-3 text-right">{messages.phase3.wholesaleUsd}</th>
                <th className="px-5 py-3 text-right">
                  {locale === 'km' ? 'ប្រភេទរង · ចំនួនស្តុក' : 'Variants · PCS'}
                </th>
                <th className="px-5 py-3 text-right">{messages.users.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {products.map((p) => {
                const isExpanded = expandedProductId === p.id;
                const prodThumb = getPrimaryProductImage(p);
                const prodImgKey = `prod-${p.id}:${prodThumb ?? ''}`;
                return (
                  <React.Fragment key={p.id}>
                    <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3.5">
                        <button
                          type="button"
                          onClick={() => setExpandedProductId(isExpanded ? null : p.id)}
                          className="flex items-center gap-2.5 text-left cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                          {prodThumb && !failedImages[prodImgKey] ? (
                            <img
                              src={prodThumb}
                              alt={locale === 'km' ? p.nameKm : p.nameEn}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setFailedImages((prev) => ({ ...prev, [prodImgKey]: true }))
                              }
                              className="w-11 h-11 rounded-lg object-contain p-0.5 border border-slate-200 dark:border-slate-700 shrink-0 bg-white dark:bg-slate-900"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
                              <ShoppingBag className="w-4 h-4 text-slate-400" />
                            </div>
                          )}
                          <div>
                            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {locale === 'km' ? p.nameKm : p.nameEn}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {(locale === 'km' ? p.categoryNameKm : p.categoryNameEn) ?? '—'}
                              {p.brandNameEn
                                ? ` · ${locale === 'km' ? (p.brandNameKm ?? p.brandNameEn) : p.brandNameEn}`
                                : ''}
                              {!p.isActive ? ` · ${messages.status.inactive}` : ''}
                            </p>
                          </div>
                        </button>
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs">
                        <p className="font-medium text-slate-900 dark:text-slate-100">{p.sku}</p>
                        <p className="text-[11px] text-slate-500">{p.barcode ?? '—'}</p>
                      </td>
                      <td className="px-5 py-3.5 text-right text-xs tabular-nums">
                        <p className="font-medium">{formatMoney(p.retailPriceUsd, 'USD')}</p>
                        <p className="text-[11px] text-slate-500">
                          {formatMoney(p.retailPriceKhr, 'KHR')}
                        </p>
                      </td>
                      <td className="px-5 py-3.5 text-right text-xs tabular-nums">
                        <p className="font-medium">{formatMoney(p.wholesalePriceUsd, 'USD')}</p>
                        <p className="text-[11px] text-slate-500">
                          {formatMoney(p.wholesalePriceKhr, 'KHR')}
                        </p>
                      </td>
                      <td className="px-5 py-3.5 text-right text-xs tabular-nums">
                        <span className="font-medium">{p.variantCount ?? 0}</span>
                        <span className="text-slate-400"> · </span>
                        <span className="font-semibold text-teal-700 dark:text-teal-400">
                          {p.totalAvailablePcs ?? 0} {locale === 'km' ? 'ឯកតា' : 'PCS'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-3">
                          {canCreate && (
                            <button
                              type="button"
                              onClick={() => openCreateVariant(p)}
                              className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              {locale === 'km' ? '+ ប្រភេទរង' : '+ Variant'}
                            </button>
                          )}
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => openEditProduct(p)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>{messages.users.edit}</span>
                            </button>
                          )}
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => requestToggleProductActive(p)}
                              className="text-xs font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                            >
                              {p.isActive ? messages.users.deactivate : messages.users.activate}
                            </button>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => requestDeleteProduct(p)}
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

                    {isExpanded && (
                      <tr className="bg-slate-50/70 dark:bg-slate-950/50">
                        <td colSpan={6} className="px-8 py-4">
                          <div className="space-y-3">
                            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                              {messages.phase3.variantsTitle}
                            </p>
                            {(p.variants ?? []).length === 0 ? (
                              <p className="text-xs text-slate-500">
                                {locale === 'km'
                                  ? 'មិនទាន់មានប្រភេទរងនៅឡើយទេ។ សូមចុច + ប្រភេទរង ដើម្បីបង្កើតតាមពណ៌ និងទំហំ។'
                                  : 'No variants created yet. Click + Variant to add Color × Size manually.'}
                              </p>
                            ) : (
                              <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
                                {(p.variants ?? []).map((v) => (
                                  <div
                                    key={v.id}
                                    className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs"
                                  >
                                    <div className="flex items-center gap-3">
                                      {(() => {
                                        const varImg = (v.imageUrl || p.imageUrl || '').trim();
                                        const varImgKey = `${v.id}:${varImg}`;
                                        return varImg && !failedImages[varImgKey] ? (
                                          <img
                                            src={varImg}
                                            alt={v.sku}
                                            referrerPolicy="no-referrer"
                                            onError={() =>
                                              setFailedImages((prev) => ({
                                                ...prev,
                                                [varImgKey]: true,
                                              }))
                                            }
                                            className={`w-10 h-10 rounded-md object-contain p-0.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shrink-0 ${
                                              !v.imageUrl ? 'opacity-80' : ''
                                            }`}
                                          />
                                        ) : (
                                          <div className="w-9 h-9 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
                                            <ShoppingBag className="w-4 h-4 text-slate-400" />
                                          </div>
                                        );
                                      })()}
                                      <div>
                                        <p className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                                          {v.sku}
                                        </p>
                                        <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                                          {v.colorHex && (
                                            <span
                                              className="inline-block w-2.5 h-2.5 rounded-xs border border-slate-300"
                                              style={{ backgroundColor: v.colorHex }}
                                            />
                                          )}
                                          <span>
                                            {locale === 'km' ? v.colorNameKm : v.colorNameEn} ·{' '}
                                            {v.sizeCode}
                                          </span>
                                          <span>
                                            ·{' '}
                                            {locale === 'km'
                                              ? `អប្បបរមា ${v.minStockPcs} ឯកតា`
                                              : `Min ${v.minStockPcs} PCS`}
                                          </span>
                                        </p>
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-5 tabular-nums">
                                      {typeof v.currentWacUsd === 'number' && (
                                        <span>
                                          {locale === 'km' ? 'ថ្លៃដើមមធ្យម៖' : 'WAC:'}{' '}
                                          <strong>{formatMoney(v.currentWacUsd, 'USD')}</strong>
                                        </span>
                                      )}
                                      <span>
                                        {locale === 'km' ? 'ស្តុក៖' : 'Stock:'}{' '}
                                        <strong
                                          className={
                                            (v.totalAvailablePcs ?? 0) <= v.minStockPcs
                                              ? 'text-amber-700 dark:text-amber-400'
                                              : 'text-emerald-700 dark:text-emerald-400'
                                          }
                                        >
                                          {v.totalAvailablePcs ?? 0}{' '}
                                          {locale === 'km' ? 'ឯកតា' : 'PCS'}
                                        </strong>
                                      </span>
                                      {canEdit && (
                                        <button
                                          type="button"
                                          onClick={() => openEditVariant(p, v)}
                                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                                        >
                                          <Pencil className="w-3 h-3" />
                                          <span>{messages.users.edit}</span>
                                        </button>
                                      )}
                                      {canEdit && (
                                        <button
                                          type="button"
                                          onClick={() => requestToggleVariantActive(v)}
                                          className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                                        >
                                          {v.isActive
                                            ? messages.status.active
                                            : messages.status.inactive}
                                        </button>
                                      )}
                                      {canDelete && (
                                        <button
                                          type="button"
                                          onClick={() => requestDeleteVariant(v)}
                                          title={messages.controls.delete}
                                          aria-label={messages.controls.delete}
                                          className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}

              {!loading && products.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-500">
                    {locale === 'km'
                      ? 'មិនទាន់មានទំនិញត្រូវនឹងការស្វែងរកទេ។'
                      : 'No products matched your filters.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <CameraBarcodeScannerModal
        open={Boolean(cameraTarget)}
        locale={locale}
        title={
          cameraTarget === 'productBarcode'
            ? locale === 'km'
              ? 'ស្កេនបាកូដបញ្ចូលក្នុងទំនិញ'
              : 'Scan Barcode into Product'
            : locale === 'km'
              ? 'ស្កេនបាកូដស្វែងរកទំនិញ'
              : 'Scan Barcode to Search Catalog'
        }
        modeDefault="SINGLE"
        showModeToggle={false}
        onClose={() => setCameraTarget(null)}
        onCodeScanned={async (code) => {
          if (cameraTarget === 'productBarcode') {
            setProductForm((prev) => ({ ...prev, barcode: code }));
            return {
              status: 'SUCCESS' as const,
              title: locale === 'km' ? 'បានបញ្ចូលបាកូដរួចរាល់' : 'Barcode Captured',
              subtitle: code,
            };
          }
          setSearch(code);
          return {
            status: 'SUCCESS' as const,
            title: locale === 'km' ? 'កំពុងស្វែងរកតាមបាកូដ' : 'Searching Catalog',
            subtitle: code,
          };
        }}
      />

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
