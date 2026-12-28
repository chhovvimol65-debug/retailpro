import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Plus, Printer, RefreshCw, Save, Trash2 } from 'lucide-react';
import { Code128BarcodeSvg } from '@/src/components/common/Code128BarcodeSvg';
import { Phase3SchemaNotice, usePhase3SchemaReady } from '@/src/components/common/Phase3SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { BarcodeLabelTemplateRecord, ProductRecord } from '@/src/types/domain';

interface BarcodePrintQueueItem {
  id: string;
  barcodeValue: string;
  name: string;
  sku: string;
  priceText: string;
  copies: number;
}

const PRESET_DIMENSIONS: Record<'40x30' | '50x30' | '60x40', { widthMm: number; heightMm: number }> =
  {
    '40x30': { widthMm: 40, heightMm: 30 },
    '50x30': { widthMm: 50, heightMm: 30 },
    '60x40': { widthMm: 60, heightMm: 40 },
  };

export function BarcodeDesignerPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase3SchemaReady();

  const [templates, setTemplates] = useState<BarcodeLabelTemplateRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [copies, setCopies] = useState(6);
  const [currencyDisplay, setCurrencyDisplay] = useState<'USD' | 'KHR' | 'BOTH'>('BOTH');
  const [showCutBorder, setShowCutBorder] = useState(true);
  const [printQueue, setPrintQueue] = useState<BarcodePrintQueueItem[]>([]);

  const [draft, setDraft] = useState<Omit<BarcodeLabelTemplateRecord, 'id' | 'isActive'>>({
    name: locale === 'km' ? 'គំរូលំនាំដើម 50x30មម' : 'Standard 50x30mm',
    presetCode: '50x30',
    widthMm: 50,
    heightMm: 30,
    columns: 2,
    columnGapMm: 2,
    marginTopMm: 2,
    marginRightMm: 2,
    marginBottomMm: 2,
    marginLeftMm: 2,
    paddingMm: 1.5,
    fontSizePt: 8.5,
    textPosition: 'BOTTOM',
    textAlign: 'center',
    showName: true,
    showSku: true,
    showPrice: true,
    isDefault: false,
  });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canEdit = hasPermission('products.edit');

  const loadData = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [tplRes, prodRes] = await Promise.all([
        apiFetch<{ ok: true; templates: BarcodeLabelTemplateRecord[] }>('/api/barcode/templates', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; products: ProductRecord[] }>('/api/products?page=1&pageSize=50', {
          accessToken,
          locale,
        }),
      ]);

      setTemplates(tplRes.templates);
      if (tplRes.templates.length > 0) {
        const def = tplRes.templates.find((t) => t.isDefault) ?? tplRes.templates[0];
        if (def) {
          setDraft({
            name: def.name,
            presetCode: def.presetCode,
            widthMm: def.widthMm,
            heightMm: def.heightMm,
            columns: def.columns,
            columnGapMm: def.columnGapMm,
            marginTopMm: def.marginTopMm,
            marginRightMm: def.marginRightMm,
            marginBottomMm: def.marginBottomMm,
            marginLeftMm: def.marginLeftMm,
            paddingMm: def.paddingMm,
            fontSizePt: def.fontSizePt,
            textPosition: def.textPosition,
            textAlign: def.textAlign,
            showName: def.showName,
            showSku: def.showSku,
            showPrice: def.showPrice,
            isDefault: def.isDefault,
          });
        }
      }

      setProducts(prodRes.products);
      if (prodRes.products.length > 0 && !selectedProductId) {
        const first = prodRes.products[0];
        if (first) {
          setSelectedProductId(first.id);
          setSelectedVariantId(first.variants?.[0]?.id ?? '');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR, selectedProductId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) ?? null,
    [products, selectedProductId],
  );

  const selectedVariant = useMemo(
    () =>
      selectedProduct?.variants?.find((v) => v.id === selectedVariantId) ??
      selectedProduct?.variants?.[0] ??
      null,
    [selectedProduct, selectedVariantId],
  );

  const barcodeValue =
    selectedProduct?.barcode || selectedVariant?.sku || selectedProduct?.sku || 'RP-BAG-0001';
  const displayName = selectedProduct
    ? locale === 'km'
      ? selectedProduct.nameKm
      : selectedProduct.nameEn
    : locale === 'km'
      ? 'កាបូបគំរូ'
      : 'Sample Bag';
  const displaySku = selectedVariant?.sku || selectedProduct?.sku || 'BAG-0001-BLK-M';
  const displayPrice = selectedProduct
    ? currencyDisplay === 'USD'
      ? formatMoney(selectedProduct.retailPriceUsd, 'USD')
      : currencyDisplay === 'KHR'
        ? formatMoney(selectedProduct.retailPriceKhr, 'KHR')
        : `${formatMoney(selectedProduct.retailPriceUsd, 'USD')} · ${formatMoney(selectedProduct.retailPriceKhr, 'KHR')}`
    : '$45.00 · 184,500៛';

  const handleSelectPreset = (preset: '40x30' | '50x30' | '60x40' | 'CUSTOM') => {
    if (preset === 'CUSTOM') {
      setDraft((prev) => ({ ...prev, presetCode: 'CUSTOM' }));
      return;
    }
    const dim = PRESET_DIMENSIONS[preset];
    setDraft((prev) => ({
      ...prev,
      presetCode: preset,
      widthMm: dim.widthMm,
      heightMm: dim.heightMm,
    }));
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/barcode/templates', {
        method: 'POST',
        accessToken,
        locale,
        body: draft,
      });
      setNotice(
        locale === 'km'
          ? 'បានរក្សាទុកទម្រង់ស្លាកលេខកូដថ្មី។'
          : 'Barcode template saved.',
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleAddToPrintQueue = () => {
    const safeCopies = Math.max(1, Math.min(48, copies || 1));
    setPrintQueue((prev) => {
      const existing = prev.find(
        (item) => item.barcodeValue === barcodeValue && item.sku === displaySku,
      );
      if (existing) {
        return prev.map((item) =>
          item.id === existing.id
            ? {
                ...item,
                name: displayName,
                priceText: displayPrice,
                copies: Math.min(96, item.copies + safeCopies),
              }
            : item,
        );
      }
      return [
        ...prev,
        {
          id: `${barcodeValue}-${displaySku}-${Date.now()}`,
          barcodeValue,
          name: displayName,
          sku: displaySku,
          priceText: displayPrice,
          copies: safeCopies,
        },
      ];
    });
  };

  const labelsToRender = useMemo(() => {
    if (printQueue.length > 0) {
      return printQueue.flatMap((item) =>
        Array.from({ length: item.copies }, (_, idx) => ({
          key: `${item.id}-${idx}`,
          barcodeValue: item.barcodeValue,
          name: item.name,
          sku: item.sku,
          priceText: item.priceText,
        })),
      );
    }
    return Array.from({ length: copies }, (_, idx) => ({
      key: `single-${idx}`,
      barcodeValue,
      name: displayName,
      sku: displaySku,
      priceText: displayPrice,
    }));
  }, [barcodeValue, copies, displayName, displayPrice, displaySku, printQueue]);

  const renderLabelText = (name: string, sku: string, priceText: string) => (
    <div
      className="leading-tight space-y-0.5 text-slate-900"
      style={{
        fontSize: `${draft.fontSizePt}pt`,
        textAlign: draft.textAlign,
      }}
    >
      {draft.showName && <p className="font-semibold truncate">{name}</p>}
      {draft.showSku && <p className="font-mono text-[0.85em] truncate">{sku}</p>}
      {draft.showPrice && <p className="font-semibold tabular-nums truncate">{priceText}</p>}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 no-print">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase3.barcodesTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.phase3.barcodesSubtitle}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer tabular-nums"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>
              {messages.phase3.printLabels} ({labelsToRender.length})
            </span>
          </button>
        </div>
      </div>

      <div className="no-print">
        <Phase3SchemaNotice schemaReady={schemaReady} />
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-700 dark:text-red-300 no-print">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs text-emerald-700 dark:text-emerald-300 no-print">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Designer Config Form */}
        <form
          onSubmit={handleSaveTemplate}
          className="lg:col-span-5 p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 no-print"
        >
          {templates.length > 0 && (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ទម្រង់ដែលបានរក្សាទុក' : 'Saved Templates'}
              </span>
              <select
                onChange={(e) => {
                  const found = templates.find((t) => t.id === e.target.value);
                  if (found) {
                    setDraft({
                      name: found.name,
                      presetCode: found.presetCode,
                      widthMm: found.widthMm,
                      heightMm: found.heightMm,
                      columns: found.columns,
                      columnGapMm: found.columnGapMm,
                      marginTopMm: found.marginTopMm,
                      marginRightMm: found.marginRightMm,
                      marginBottomMm: found.marginBottomMm,
                      marginLeftMm: found.marginLeftMm,
                      paddingMm: found.paddingMm,
                      fontSizePt: found.fontSizePt,
                      textPosition: found.textPosition,
                      textAlign: found.textAlign,
                      showName: found.showName,
                      showSku: found.showSku,
                      showPrice: found.showPrice,
                      isDefault: found.isDefault,
                    });
                  }
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.widthMm}×{t.heightMm}mm)
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300 block">
              {locale === 'km' ? 'ទំហំលំនាំដើម' : 'Label Size Preset'}
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {(['40x30', '50x30', '60x40', 'CUSTOM'] as const).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleSelectPreset(preset)}
                  className={`py-1.5 px-2 rounded-lg border text-xs font-medium cursor-pointer ${
                    draft.presetCode === preset
                      ? 'border-teal-700 bg-teal-50 text-teal-800 dark:bg-teal-950/50 dark:text-teal-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {preset === 'CUSTOM' && locale === 'km' ? 'កំណត់ផ្ទាល់' : preset}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1 col-span-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ឈ្មោះទម្រង់' : 'Template Name'}
              </span>
              <input
                required
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ទទឹង (មម)' : 'Width (mm)'}
              </span>
              <input
                type="number"
                min={20}
                max={200}
                value={draft.widthMm}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, presetCode: 'CUSTOM', widthMm: Number(e.target.value) }))
                }
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'កម្ពស់ (មម)' : 'Height (mm)'}
              </span>
              <input
                type="number"
                min={15}
                max={200}
                value={draft.heightMm}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, presetCode: 'CUSTOM', heightMm: Number(e.target.value) }))
                }
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ជួរឈរ (១–៦)' : 'Columns (1–6)'}
              </span>
              <input
                type="number"
                min={1}
                max={6}
                value={draft.columns}
                onChange={(e) => setDraft((d) => ({ ...d, columns: Number(e.target.value) }))}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'គម្លាតជួរឈរ (មម)' : 'Column Gap (mm)'}
              </span>
              <input
                type="number"
                step="0.5"
                min={0}
                value={draft.columnGapMm}
                onChange={(e) => setDraft((d) => ({ ...d, columnGapMm: Number(e.target.value) }))}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ទំហំអក្សរ' : 'Font Size (pt)'}
              </span>
              <input
                type="number"
                step="0.5"
                min={5}
                max={24}
                value={draft.fontSizePt}
                onChange={(e) => setDraft((d) => ({ ...d, fontSizePt: Number(e.target.value) }))}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'គម្លាតខាងក្នុង (មម)' : 'Padding (mm)'}
              </span>
              <input
                type="number"
                step="0.5"
                min={0}
                value={draft.paddingMm}
                onChange={(e) => setDraft((d) => ({ ...d, paddingMm: Number(e.target.value) }))}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ទីតាំងអក្សរ' : 'Text Position'}
              </span>
              <select
                value={draft.textPosition}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    textPosition: e.target.value as 'TOP' | 'BOTTOM' | 'BOTH',
                  }))
                }
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="TOP">{locale === 'km' ? 'ខាងលើ' : 'Top'}</option>
                <option value="BOTTOM">{locale === 'km' ? 'ខាងក្រោម' : 'Bottom'}</option>
                <option value="BOTH">{locale === 'km' ? 'ទាំងលើ និងក្រោម' : 'Both'}</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ការតម្រឹមអក្សរ' : 'Alignment'}
              </span>
              <select
                value={draft.textAlign}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    textAlign: e.target.value as 'left' | 'center' | 'right',
                  }))
                }
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="left">{locale === 'km' ? 'ឆ្វេង' : 'Left'}</option>
                <option value="center">{locale === 'km' ? 'កណ្តាល' : 'Center'}</option>
                <option value="right">{locale === 'km' ? 'ស្តាំ' : 'Right'}</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap gap-4 text-xs">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={draft.showName}
                onChange={(e) => setDraft((d) => ({ ...d, showName: e.target.checked }))}
              />
              <span>{locale === 'km' ? 'បង្ហាញឈ្មោះទំនិញ' : 'Show Name'}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={draft.showSku}
                onChange={(e) => setDraft((d) => ({ ...d, showSku: e.target.checked }))}
              />
              <span>{locale === 'km' ? 'បង្ហាញលេខកូដទំនិញ' : 'Show SKU'}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={draft.showPrice}
                onChange={(e) => setDraft((d) => ({ ...d, showPrice: e.target.checked }))}
              />
              <span>{locale === 'km' ? 'បង្ហាញតម្លៃ' : 'Show Price'}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={showCutBorder}
                onChange={(e) => setShowCutBorder(e.target.checked)}
              />
              <span>{locale === 'km' ? 'បង្ហាញស៊ុមកាត់' : 'Show Cut Border'}</span>
            </label>
          </div>

          {canEdit && (
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-slate-900 dark:bg-teal-700 hover:bg-slate-800 dark:hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{messages.controls.save}</span>
            </button>
          )}
        </form>

        {/* Live Preview & Print Sheet */}
        <div className="lg:col-span-7 space-y-4">
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-4 gap-3 no-print">
            <label className="block space-y-1 sm:col-span-2">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ជ្រើសរើសទំនិញ' : 'Target Product'}
              </span>
              <select
                value={selectedProductId}
                onChange={(e) => {
                  setSelectedProductId(e.target.value);
                  const found = products.find((p) => p.id === e.target.value);
                  setSelectedVariantId(found?.variants?.[0]?.id ?? '');
                }}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                {products.length === 0 && (
                  <option value="">{locale === 'km' ? 'ទំនិញគំរូ' : 'Sample Preview Item'}</option>
                )}
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} · {locale === 'km' ? p.nameKm : p.nameEn}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ប្រភេទរង' : 'Variant'}
              </span>
              <select
                value={selectedVariantId}
                onChange={(e) => setSelectedVariantId(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                {(selectedProduct?.variants ?? []).length === 0 && (
                  <option value="">{locale === 'km' ? 'លំនាំដើមទំនិញ' : 'Product Default'}</option>
                )}
                {(selectedProduct?.variants ?? []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.colorCode}/{v.sizeCode}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ចំនួនច្បាប់' : 'Copies'}
                </span>
                <input
                  type="number"
                  min={1}
                  max={48}
                  value={copies}
                  onChange={(e) => setCopies(Math.max(1, Math.min(48, Number(e.target.value))))}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'តម្លៃ' : 'Price'}
                </span>
                <select
                  value={currencyDisplay}
                  onChange={(e) =>
                    setCurrencyDisplay(e.target.value as 'USD' | 'KHR' | 'BOTH')
                  }
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="BOTH">{locale === 'km' ? 'ទាំងពីរ' : 'Both'}</option>
                  <option value="USD">{locale === 'km' ? 'ដុល្លារ' : 'USD'}</option>
                  <option value="KHR">{locale === 'km' ? 'រៀល' : 'KHR'}</option>
                </select>
              </label>
            </div>

            <div className="sm:col-span-4 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {locale === 'km' ? 'ចំនួនរហ័ស៖' : 'Quick Copies:'}
                </span>
                {[1, 6, 12, 24].map((presetQty) => (
                  <button
                    key={presetQty}
                    type="button"
                    onClick={() => setCopies(presetQty)}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium tabular-nums border cursor-pointer ${
                      copies === presetQty
                        ? 'border-teal-700 bg-teal-50 text-teal-800 dark:bg-teal-950/50 dark:text-teal-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {presetQty}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={handleAddToPrintQueue}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-teal-700 hover:bg-slate-800 dark:hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {locale === 'km' ? 'បន្ថែមចូលបញ្ជីព្រីន' : 'Add to Print Queue'}
                </span>
              </button>
            </div>
          </div>

          {printQueue.length > 0 && (
            <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-900/60 space-y-2.5 no-print">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                  {locale === 'km'
                    ? `បញ្ជីត្រៀមព្រីន (${printQueue.length} មុខ · ${labelsToRender.length} សន្លឹក)`
                    : `Print Queue (${printQueue.length} items · ${labelsToRender.length} labels)`}
                </p>
                <button
                  type="button"
                  onClick={() => setPrintQueue([])}
                  className="text-[11px] font-medium text-red-600 hover:text-red-700 dark:text-red-400 cursor-pointer"
                >
                  {locale === 'km' ? 'សម្អាតទាំងអស់' : 'Clear Queue'}
                </button>
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                {printQueue.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 dark:border-slate-800 px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {item.name}
                      </p>
                      <p className="text-[10px] font-mono text-slate-500 truncate">
                        {item.sku} · {item.barcodeValue}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0 tabular-nums">
                      <button
                        type="button"
                        onClick={() =>
                          setPrintQueue((prev) =>
                            prev
                              .map((q) =>
                                q.id === item.id ? { ...q, copies: q.copies - 1 } : q,
                              )
                              .filter((q) => q.copies > 0),
                          )
                        }
                        className="w-6 h-6 rounded border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                        aria-label="Decrease copies"
                      >
                        -
                      </button>
                      <span className="w-7 text-center font-semibold">{item.copies}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setPrintQueue((prev) =>
                            prev.map((q) =>
                              q.id === item.id ? { ...q, copies: Math.min(96, q.copies + 1) } : q,
                            ),
                          )
                        }
                        className="w-6 h-6 rounded border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                        aria-label="Increase copies"
                      >
                        +
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setPrintQueue((prev) => prev.filter((q) => q.id !== item.id))
                        }
                        className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                        aria-label="Remove queued label"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 print-only-sheet overflow-x-auto">
            <div
              className="grid bg-white mx-auto print-barcode-sheet"
              style={{
                gridTemplateColumns: `repeat(${draft.columns}, ${draft.widthMm}mm)`,
                columnGap: `${draft.columnGapMm}mm`,
                rowGap: `${draft.columnGapMm}mm`,
                paddingTop: `${draft.marginTopMm}mm`,
                paddingRight: `${draft.marginRightMm}mm`,
                paddingBottom: `${draft.marginBottomMm}mm`,
                paddingLeft: `${draft.marginLeftMm}mm`,
                width: 'fit-content',
              }}
            >
              {labelsToRender.map((item) => (
                <div
                  key={item.key}
                  className={`barcode-label-cell bg-white flex flex-col justify-between overflow-hidden ${
                    showCutBorder
                      ? 'border border-slate-300'
                      : 'border border-dashed border-slate-200 print:border-0'
                  }`}
                  style={{
                    width: `${draft.widthMm}mm`,
                    height: `${draft.heightMm}mm`,
                    padding: `${draft.paddingMm}mm`,
                  }}
                >
                  {(draft.textPosition === 'TOP' || draft.textPosition === 'BOTH') &&
                    renderLabelText(item.name, item.sku, item.priceText)}
                  <div className="my-auto">
                    <Code128BarcodeSvg value={item.barcodeValue} heightPx={26} />
                    <p
                      className="font-mono text-[7pt] text-slate-800 tracking-wider mt-0.5"
                      style={{ textAlign: draft.textAlign }}
                    >
                      {item.barcodeValue}
                    </p>
                  </div>
                  {(draft.textPosition === 'BOTTOM' || draft.textPosition === 'BOTH') &&
                    renderLabelText(item.name, item.sku, item.priceText)}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
