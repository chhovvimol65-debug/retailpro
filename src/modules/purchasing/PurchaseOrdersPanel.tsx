import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  PackagePlus,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import {
  ActionConfirmDialog,
  type ConfirmActionSpec,
} from '@/src/components/common/ActionConfirmDialog';
import { CameraBarcodeScannerModal } from '@/src/components/common/CameraBarcodeScannerModal';
import { Phase4SchemaNotice, usePhase4SchemaReady } from '@/src/components/common/Phase4SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import {
  buildLowStockPoSuggestions,
  type LowStockBalanceInput,
  type LowStockPoLineSuggestion,
} from '@/src/lib/utils/purchasing';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  CategoryRecord,
  CostVarianceRuleRecord,
  CurrencyCode,
  ProductRecord,
  PurchaseBudgetRecord,
  SupplierRecord,
} from '@/src/types/domain';

interface PoRow {
  id: string;
  po_number: string;
  supplier_id: string;
  budget_id: string | null;
  status: string;
  currency_code: CurrencyCode;
  fx_rate_snapshot: number;
  subtotal_usd: number;
  reserved_budget_usd: number;
  expected_delivery_date: string | null;
  notes: string | null;
  attachment_url: string | null;
  revision_number: number;
  created_by: string;
  created_at: string;
  suppliers?: { code?: string; name_en?: string; name_km?: string } | null;
  purchase_budgets?: { name_en?: string; name_km?: string } | null;
  items?: Array<{
    id: string;
    variant_id: string;
    ordered_qty_pcs: number;
    received_qty_pcs: number;
    returned_qty_pcs: number;
    unit_cost_usd: number;
    unit_cost_khr: number;
    line_total_usd: number;
    product_variants?: {
      sku?: string;
      products?: { name_en?: string; name_km?: string };
    } | null;
  }>;
  revisions?: Array<{
    id: string;
    revision_number: number;
    status: string;
    reason: string;
    previous_subtotal_usd: number;
    proposed_subtotal_usd: number;
    requested_by: string;
    created_at: string;
  }>;
}

type PoSubTab = 'orders' | 'budgets' | 'varianceRules';

export function PurchaseOrdersPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const schemaReady = usePhase4SchemaReady();

  const [subTab, setSubTab] = useState<PoSubTab>('orders');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [orders, setOrders] = useState<PoRow[]>([]);
  const [budgets, setBudgets] = useState<PurchaseBudgetRecord[]>([]);
  const [rules, setRules] = useState<CostVarianceRuleRecord[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);

  // Create / Edit PO Form
  const [showPoForm, setShowPoForm] = useState(false);
  const [editingPoId, setEditingPoId] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [budgetId, setBudgetId] = useState('');
  const [currencyCode, setCurrencyCode] = useState<CurrencyCode>('USD');
  const [expectedDate, setExpectedDate] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [attachmentUrl, setAttachmentUrl] = useState('');
  const [submitNow, setSubmitNow] = useState(true);
  const [poItems, setPoItems] = useState<Array<{ variantId: string; orderedQtyPcs: number; unitCost: number }>>([
    { variantId: '', orderedQtyPcs: 10, unitCost: 12 },
  ]);
  const [showLowStockPicker, setShowLowStockPicker] = useState(false);
  const [lowStockLoading, setLowStockLoading] = useState(false);
  const [lowStockItems, setLowStockItems] = useState<LowStockPoLineSuggestion[]>([]);
  const [selectedLowStockIds, setSelectedLowStockIds] = useState<Record<string, boolean>>({});
  const [showPoCameraScanner, setShowPoCameraScanner] = useState(false);

  // Revision Modal Form
  const [revTargetPo, setRevTargetPo] = useState<PoRow | null>(null);
  const [revReason, setRevReason] = useState('');
  const [revItems, setRevItems] = useState<Array<{ variantId: string; orderedQtyPcs: number; unitCost: number }>>([]);

  // Create / Edit Budget Form
  const [showBudgetForm, setShowBudgetForm] = useState(false);
  const [editingBudgetId, setEditingBudgetId] = useState<string | null>(null);
  const [budgetNameEn, setBudgetNameEn] = useState('');
  const [budgetNameKm, setBudgetNameKm] = useState('');
  const [periodType, setPeriodType] = useState<'MONTHLY' | 'QUARTERLY' | 'ANNUAL'>('MONTHLY');
  const [periodYear, setPeriodYear] = useState(String(new Date().getUTCFullYear()));
  const [periodNumber, setPeriodNumber] = useState(String(new Date().getUTCMonth() + 1));
  const [budgetCategoryId, setBudgetCategoryId] = useState('');
  const [totalBudgetUsd, setTotalBudgetUsd] = useState('5000');

  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

  // Create Variance Rule Form
  const [showRuleForm, setShowRuleForm] = useState(false);
  const [ruleNameEn, setRuleNameEn] = useState('');
  const [ruleNameKm, setRuleNameKm] = useState('');
  const [ruleScope, setRuleScope] = useState<'DEFAULT' | 'SUPPLIER' | 'CATEGORY' | 'PRODUCT'>('SUPPLIER');
  const [ruleSupplierId, setRuleSupplierId] = useState('');
  const [ruleCategoryId, setRuleCategoryId] = useState('');
  const [ruleProductId, setRuleProductId] = useState('');
  const [rulePct, setRulePct] = useState('5');
  const [ruleFixedUsd, setRuleFixedUsd] = useState('2');
  const [rulePriority, setRulePriority] = useState('20');

  const canCreate = hasPermission('purchases.create');
  const canApprove = hasPermission('purchases.approve');
  const canManageSettings = hasPermission('settings.manage');
  const isAdmin = profile?.roleKey === 'admin';

  const canInventoryView = hasPermission('inventory.view');

  const allVariants = products.flatMap((p) =>
    (p.variants ?? []).map((v) => ({
      id: v.id,
      sku: v.sku,
      productSku: p.sku,
      barcode: p.barcode ?? null,
      wacUsd: typeof v.currentWacUsd === 'number' ? v.currentWacUsd : 0,
      label: `${v.sku} · ${locale === 'km' ? p.nameKm : p.nameEn}`,
    })),
  );

  const loadAll = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [poRes, budRes, ruleRes, supRes, prodRes, catRes] = await Promise.all([
        apiFetch<{ ok: true; purchaseOrders: PoRow[] }>('/api/purchase-orders', { accessToken, locale }),
        apiFetch<{ ok: true; budgets: PurchaseBudgetRecord[] }>('/api/purchase-budgets', { accessToken, locale }),
        apiFetch<{ ok: true; rules: CostVarianceRuleRecord[] }>('/api/cost-variance-rules', { accessToken, locale }),
        apiFetch<{ ok: true; suppliers: SupplierRecord[] }>('/api/suppliers', { accessToken, locale }),
        apiFetch<{ ok: true; products: ProductRecord[] }>('/api/products', { accessToken, locale }),
        apiFetch<{ ok: true; categories: CategoryRecord[] }>('/api/categories', { accessToken, locale }),
      ]);
      setOrders(poRes.purchaseOrders);
      setBudgets(budRes.budgets);
      setRules(ruleRes.rules);
      setSuppliers(supRes.suppliers);
      setProducts(prodRes.products);
      setCategories(catRes.categories);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openCreatePoForm = () => {
    setEditingPoId(null);
    setSupplierId('');
    setBudgetId('');
    setCurrencyCode('USD');
    setExpectedDate('');
    setPoNotes('');
    setAttachmentUrl('');
    setSubmitNow(true);
    setPoItems([{ variantId: '', orderedQtyPcs: 10, unitCost: 12 }]);
    setShowLowStockPicker(false);
    setShowPoForm(true);
  };

  const handleLoadLowStockSuggestions = async () => {
    if (!accessToken) return;
    setLowStockLoading(true);
    setShowLowStockPicker(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: true; balances: LowStockBalanceInput[] }>(
        '/api/inventory/balances?condition=AVAILABLE',
        { accessToken, locale },
      );
      const suggestions = buildLowStockPoSuggestions(res.balances);
      setLowStockItems(suggestions);
      const nextSelected: Record<string, boolean> = {};
      for (const item of suggestions) {
        nextSelected[item.variantId] = true;
      }
      setSelectedLowStockIds(nextSelected);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
      setShowLowStockPicker(false);
    } finally {
      setLowStockLoading(false);
    }
  };

  const handleApplyLowStockItems = () => {
    const picked = lowStockItems.filter((item) => selectedLowStockIds[item.variantId]);
    if (picked.length === 0) return;
    setPoItems((prev) => {
      const cleaned = prev.filter((line) => line.variantId !== '');
      const byVariant = new Map(cleaned.map((line) => [line.variantId, { ...line }]));
      for (const item of picked) {
        const defaultCost =
          currencyCode === 'KHR' ? Math.round(item.unitCostUsd * 4100) : item.unitCostUsd;
        const existing = byVariant.get(item.variantId);
        if (existing) {
          existing.orderedQtyPcs = Math.max(existing.orderedQtyPcs, item.suggestedQtyPcs);
        } else {
          byVariant.set(item.variantId, {
            variantId: item.variantId,
            orderedQtyPcs: item.suggestedQtyPcs,
            unitCost: defaultCost,
          });
        }
      }
      return Array.from(byVariant.values());
    });
    setShowLowStockPicker(false);
    setNotice(
      locale === 'km'
        ? `បានបញ្ចូលទំនិញស្តុកទាប ${picked.length} មុខទៅក្នុងការបញ្ជាទិញ`
        : `Added ${picked.length} low-stock item(s) to PO lines`,
    );
  };

  const handlePoBarcodeScanned = async (rawCode: string) => {
    const code = rawCode.trim().toLowerCase();
    const match = allVariants.find(
      (v) =>
        v.sku.toLowerCase() === code ||
        v.productSku.toLowerCase() === code ||
        (v.barcode && v.barcode.toLowerCase() === code),
    );
    if (!match) {
      return {
        status: 'NOT_FOUND' as const,
        title: locale === 'km' ? 'រកមិនឃើញទំនិញក្នុងកាតាឡុក' : 'Variant not found in catalog',
        subtitle: rawCode,
      };
    }

    const defaultCost = currencyCode === 'KHR' ? Math.round(match.wacUsd * 4100) : match.wacUsd;
    setPoItems((prev) => {
      const cleaned = prev.filter((line) => line.variantId !== '');
      const existingIdx = cleaned.findIndex((line) => line.variantId === match.id);
      if (existingIdx >= 0) {
        return cleaned.map((line, idx) =>
          idx === existingIdx ? { ...line, orderedQtyPcs: line.orderedQtyPcs + 1 } : line,
        );
      }
      return [...cleaned, { variantId: match.id, orderedQtyPcs: 5, unitCost: defaultCost }];
    });

    return {
      status: 'SUCCESS' as const,
      title: locale === 'km' ? 'បានបន្ថែមចូលបញ្ជីបញ្ជាទិញ' : 'Added to PO Lines',
      subtitle: match.label,
    };
  };

  const openEditPoDraft = (po: PoRow) => {
    setEditingPoId(po.id);
    setSupplierId(po.supplier_id);
    setBudgetId(po.budget_id ?? '');
    setCurrencyCode(po.currency_code);
    setExpectedDate(po.expected_delivery_date ?? '');
    setPoNotes(po.notes ?? '');
    setAttachmentUrl(po.attachment_url ?? '');
    setPoItems(
      (po.items ?? []).length > 0
        ? (po.items ?? []).map((it) => ({
            variantId: it.variant_id,
            orderedQtyPcs: it.ordered_qty_pcs,
            unitCost:
              po.currency_code === 'KHR' ? Number(it.unit_cost_khr) : Number(it.unit_cost_usd),
          }))
        : [{ variantId: '', orderedQtyPcs: 1, unitCost: 0 }],
    );
    setShowPoForm(true);
  };

  const handleSavePo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const validItems = poItems.filter((it) => it.variantId);
      if (editingPoId) {
        await apiFetch(`/api/purchase-orders/${editingPoId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            supplierId,
            budgetId: budgetId || null,
            currencyCode,
            expectedDeliveryDate: expectedDate || null,
            notes: poNotes.trim(),
            attachmentUrl: attachmentUrl.trim(),
            items: validItems,
          },
        });
        setShowPoForm(false);
        setEditingPoId(null);
        setPoNotes('');
        setAttachmentUrl('');
        setNotice(
          locale === 'km'
            ? 'បានកែប្រែពង្រាងការបញ្ជាទិញរួចរាល់'
            : 'Purchase order draft updated.',
        );
      } else {
        const res = await apiFetch<{ ok: true; autoApproved?: boolean }>('/api/purchase-orders', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            supplierId,
            budgetId: budgetId || null,
            currencyCode,
            expectedDeliveryDate: expectedDate || null,
            notes: poNotes.trim(),
            attachmentUrl: attachmentUrl.trim(),
            submitImmediately: submitNow,
            items: validItems,
          },
        });
        setShowPoForm(false);
        setPoNotes('');
        setAttachmentUrl('');
        setNotice(
          res.autoApproved
            ? locale === 'km'
              ? 'បានបង្កើត និងអនុម័តការបញ្ជាទិញដោយស្វ័យប្រវត្តិ។'
              : 'Purchase order created & auto-approved (Admin).'
            : locale === 'km'
              ? 'បានបង្កើតការបញ្ជាទិញរួចរាល់។'
              : 'Purchase order created',
        );
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const executePoAction = async (
    poId: string,
    action: 'submit' | 'approve' | 'reject' | 'close-early' | 'cancel',
    reason?: string,
  ) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    const res = await apiFetch<{ ok: true; autoApproved?: boolean }>(
      `/api/purchase-orders/${poId}/${action}`,
      {
        method: 'POST',
        accessToken,
        locale,
        body: reason ? { reason } : {},
      },
    );
    const kmActionLabel: Record<typeof action, string> = {
      submit: 'បានដាក់ស្នើការបញ្ជាទិញរួចរាល់។',
      approve: 'បានអនុម័តការបញ្ជាទិញរួចរាល់។',
      reject: 'បានបដិសេធការបញ្ជាទិញរួចរាល់។',
      'close-early': 'បានបិទការបញ្ជាទិញមុនកំណត់រួចរាល់។',
      cancel: 'បានបោះបង់ការបញ្ជាទិញរួចរាល់។',
    };
    setNotice(
      res.autoApproved
        ? locale === 'km'
          ? 'បានដាក់ស្នើ និងអនុម័តការបញ្ជាទិញដោយស្វ័យប្រវត្តិ។'
          : 'PO submitted & auto-approved (Admin).'
        : locale === 'km'
          ? kmActionLabel[action]
          : `${action.toUpperCase()} completed`,
    );
    await loadAll();
  };

  const requestPoAction = (
    po: PoRow,
    action: 'submit' | 'approve' | 'reject' | 'close-early' | 'cancel',
  ) => {
    const subtotalText = formatMoney(Number(po.subtotal_usd), 'USD');
    const reservedText = formatMoney(Number(po.reserved_budget_usd), 'USD');
    const specMap: Record<
      typeof action,
      Omit<ConfirmActionSpec, 'onConfirm'>
    > = {
      submit: {
        severity: 'info',
        title: locale === 'km' ? 'បញ្ជាក់ការដាក់ស្នើការបញ្ជាទិញ' : 'Confirm PO Submission',
        targetLabel: po.po_number,
        targetMeta: subtotalText,
        description:
          locale === 'km'
            ? 'តើអ្នកពិតជាចង់ដាក់ស្នើការបញ្ជាទិញនេះទៅកាន់ការអនុម័តមែនទេ?'
            : 'Submit this purchase order draft for approval?',
        impactNotes:
          po.budget_id
            ? [
                locale === 'km'
                  ? `នឹងស្នើប្រើប្រាស់ថវិកា (${po.purchase_budgets?.name_km ?? po.purchase_budgets?.name_en ?? 'ថវិកា'})`
                  : `Linked to budget (${po.purchase_budgets?.name_en ?? 'Budget'})`,
              ]
            : undefined,
        confirmLabel: messages.phase3.submit,
      },
      approve: {
        severity: 'info',
        title: locale === 'km' ? 'បញ្ជាក់ការអនុម័តការបញ្ជាទិញ' : 'Confirm PO Approval',
        targetLabel: po.po_number,
        targetMeta: subtotalText,
        description:
          locale === 'km'
            ? 'ការអនុម័តការបញ្ជាទិញនឹងបម្រុងទុកថវិកា និងអនុញ្ញាតឱ្យទទួលទំនិញចូលឃ្លាំង។'
            : 'Approving this PO reserves linked budget and unlocks warehouse receiving.',
        impactNotes: [
          locale === 'km'
            ? `ចំនួនទឹកប្រាក់បញ្ជាទិញ៖ ${subtotalText}`
            : `PO subtotal: ${subtotalText}`,
        ],
        confirmLabel: messages.phase3.approve,
      },
      reject: {
        severity: 'danger',
        title: locale === 'km' ? 'បដិសេធការបញ្ជាទិញ' : 'Reject Purchase Order',
        targetLabel: po.po_number,
        targetMeta: subtotalText,
        description:
          locale === 'km'
            ? 'ការបញ្ជាទិញនឹងត្រឡប់ទៅស្ថានភាពបដិសេធ ហើយអ្នកបង្កើតអាចកែប្រែ ឬបោះបង់បាន។'
            : 'The PO will move to REJECTED so the buyer can revise or cancel it.',
        requireReason: true,
        minReasonLength: 3,
        confirmLabel: messages.phase3.reject,
      },
      'close-early': {
        severity: 'warning',
        title: locale === 'km' ? 'បិទការបញ្ជាទិញមុនកំណត់' : 'Close Purchase Order Early',
        targetLabel: po.po_number,
        targetMeta: `${subtotalText} · ${locale === 'km' ? 'បម្រុងទុក' : 'Reserved'} ${reservedText}`,
        description:
          locale === 'km'
            ? 'បិទការបញ្ជាទិញមុនទទួលគ្រប់ចំនួន ហើយបញ្ចេញថវិកាបម្រុងដែលនៅសល់ត្រឡប់ទៅថវិកាវិញ។'
            : 'Close this PO before full delivery and release any remaining reserved budget.',
        impactNotes: [
          locale === 'km'
            ? `ថវិកាបម្រុងបច្ចុប្បន្ន (${reservedText}) នឹងត្រូវដោះលែងសម្រាប់ផ្នែកមិនទាន់ទទួល។`
            : `Unused budget reservation (${reservedText}) will be released.`,
        ],
        requireReason: true,
        minReasonLength: 3,
        confirmLabel: locale === 'km' ? 'បិទមុនកំណត់' : 'Close Early',
      },
      cancel: {
        severity: 'danger',
        title: locale === 'km' ? 'បោះបង់ការបញ្ជាទិញ' : 'Cancel Purchase Order',
        targetLabel: po.po_number,
        targetMeta: `${po.status} · ${subtotalText}`,
        description:
          locale === 'km'
            ? 'សកម្មភាពនេះនឹងបោះបង់ការបញ្ជាទិញ ដោយរក្សាប្រវត្តិសវនកម្ម និងដោះលែងថវិកាដែលបានបម្រុងទុក។'
            : 'This cancels the purchase order while preserving audit history and releasing any reserved budget.',
        impactNotes: [
          locale === 'km'
            ? 'មិនអាចទទួលទំនិញលើការបញ្ជាទិញដែលបានបោះបង់ទៀតទេ។'
            : 'Canceled POs cannot receive stock.',
          ...(Number(po.reserved_budget_usd) > 0
            ? [
                locale === 'km'
                  ? `ថវិកាបម្រុង ${reservedText} នឹងត្រូវដោះលែងវិញ។`
                  : `Reserved budget of ${reservedText} will be released.`,
              ]
            : []),
        ],
        requireReason: true,
        minReasonLength: 3,
        confirmLabel: locale === 'km' ? 'បោះបង់ការបញ្ជាទិញ' : 'Cancel PO',
      },
    };

    const spec = specMap[action];
    setConfirmRequest({
      ...spec,
      onConfirm: async (reason) => {
        try {
          await executePoAction(po.id, action, reason);
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const openRevisionForm = (po: PoRow) => {
    setRevTargetPo(po);
    setRevReason('');
    setRevItems(
      (po.items ?? []).map((it) => ({
        variantId: it.variant_id,
        orderedQtyPcs: it.ordered_qty_pcs,
        unitCost: po.currency_code === 'KHR' ? Number(it.unit_cost_khr) : Number(it.unit_cost_usd),
      })),
    );
  };

  const handleCreateRevision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !revTargetPo) return;
    setError(null);
    try {
      const res = await apiFetch<{ ok: true; autoApproved?: boolean }>(
        `/api/purchase-orders/${revTargetPo.id}/revisions`,
        {
          method: 'POST',
          accessToken,
          locale,
          body: { reason: revReason.trim(), items: revItems },
        },
      );
      setRevTargetPo(null);
      setNotice(
        res.autoApproved
          ? locale === 'km'
            ? 'បានកែប្រែ និងអនុម័តការបញ្ជាទិញដោយស្វ័យប្រវត្តិ។'
            : 'PO revision auto-approved and applied.'
          : locale === 'km'
            ? 'បានដាក់ស្នើកែប្រែការបញ្ជាទិញ។'
            : 'PO revision submitted for re-approval',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestRevisionDecision = (
    po: PoRow,
    rev: NonNullable<PoRow['revisions']>[number],
    action: 'approve' | 'reject',
  ) => {
    setConfirmRequest({
      severity: action === 'reject' ? 'danger' : 'info',
      title:
        action === 'approve'
          ? locale === 'km'
            ? 'អនុម័តការកែប្រែការបញ្ជាទិញ'
            : 'Approve PO Revision'
          : locale === 'km'
            ? 'បដិសេធការកែប្រែការបញ្ជាទិញ'
            : 'Reject PO Revision',
      targetLabel: `${po.po_number} · v${rev.revision_number}`,
      targetMeta: `${formatMoney(Number(rev.previous_subtotal_usd), 'USD')} → ${formatMoney(Number(rev.proposed_subtotal_usd), 'USD')}`,
      description:
        action === 'approve'
          ? locale === 'km'
            ? 'ការអនុម័តនឹងធ្វើបច្ចុប្បន្នភាពបរិមាណ ថ្លៃដើម និងថវិកាបម្រុងរបស់ការបញ្ជាទិញ។'
            : 'Approving updates PO line quantities, unit costs, and budget reservations.'
          : locale === 'km'
            ? 'បដិសេធសំណើកែប្រែ ហើយរក្សាបន្ទាត់បញ្ជាទិញចាស់ដដែល។'
            : 'Rejects this revision and keeps current PO terms unchanged.',
      impactNotes: rev.reason ? [rev.reason] : undefined,
      requireReason: action === 'reject',
      minReasonLength: 3,
      confirmLabel: action === 'approve' ? messages.phase3.approve : messages.phase3.reject,
      onConfirm: async (reason) => {
        if (!accessToken) return;
        setError(null);
        try {
          await apiFetch(`/api/purchase-order-revisions/${rev.id}/${action}`, {
            method: 'POST',
            accessToken,
            locale,
            body: reason ? { reason } : {},
          });
          await loadAll();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const openCreateBudgetForm = () => {
    setEditingBudgetId(null);
    setBudgetNameEn('');
    setBudgetNameKm('');
    setPeriodType('MONTHLY');
    setPeriodYear(String(new Date().getUTCFullYear()));
    setPeriodNumber(String(new Date().getUTCMonth() + 1));
    setBudgetCategoryId('');
    setTotalBudgetUsd('5000');
    setShowBudgetForm(true);
  };

  const openEditBudget = (b: PurchaseBudgetRecord) => {
    setEditingBudgetId(b.id);
    setBudgetNameEn(b.nameEn);
    setBudgetNameKm(b.nameKm);
    setPeriodType(b.periodType);
    setPeriodYear(String(b.periodYear));
    setPeriodNumber(String(b.periodNumber));
    setBudgetCategoryId(b.categoryId ?? '');
    setTotalBudgetUsd(String(b.totalBudgetUsd));
    setShowBudgetForm(true);
  };

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      if (editingBudgetId) {
        await apiFetch(`/api/purchase-budgets/${editingBudgetId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            nameEn: budgetNameEn.trim(),
            nameKm: budgetNameKm.trim(),
            totalBudgetUsd: Number(totalBudgetUsd),
          },
        });
        setNotice(locale === 'km' ? 'បានកែប្រែថវិកាបញ្ជាទិញ' : 'Purchase budget updated.');
      } else {
        await apiFetch('/api/purchase-budgets', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            nameEn: budgetNameEn.trim(),
            nameKm: budgetNameKm.trim(),
            periodType,
            periodYear: Number(periodYear),
            periodNumber: periodType === 'ANNUAL' ? 1 : Number(periodNumber),
            categoryId: budgetCategoryId || null,
            totalBudgetUsd: Number(totalBudgetUsd),
          },
        });
        setNotice(locale === 'km' ? 'បានបង្កើតថវិកាបញ្ជាទិញ' : 'Purchase budget created.');
      }
      setShowBudgetForm(false);
      setEditingBudgetId(null);
      setBudgetNameEn('');
      setBudgetNameKm('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleBudget = (b: PurchaseBudgetRecord) => {
    const nextActive = !b.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការថវិកាឡើងវិញ'
          : 'Reactivate Purchase Budget'
        : locale === 'km'
          ? 'បិទដំណើរការថវិកាបញ្ជាទិញ'
          : 'Deactivate Purchase Budget',
      targetLabel: locale === 'km' ? b.nameKm : b.nameEn,
      targetMeta: `${b.periodType} ${b.periodYear}-${b.periodNumber} · ${formatMoney(b.totalBudgetUsd, 'USD')}`,
      description: nextActive
        ? locale === 'km'
          ? 'ថវិកានេះនឹងអាចជ្រើសរើសប្រើសម្រាប់ការបញ្ជាទិញថ្មីបានវិញ។'
          : 'This budget will be selectable on new purchase orders.'
        : locale === 'km'
          ? 'ការបិទថវិកានឹងមិនឱ្យជ្រើសរើសលើការបញ្ជាទិញថ្មីទេ ប៉ុន្តែរក្សាទិន្នន័យចាស់ទុកដដែល។'
          : 'Deactivating hides this budget from new purchase orders while preserving historical PO allocations.',
      impactNotes: [
        locale === 'km'
          ? `បម្រុងទុក៖ ${formatMoney(b.reservedAmountUsd, 'USD')} · ចំណាយជាក់ស្តែង៖ ${formatMoney(b.actualSpendUsd, 'USD')}`
          : `Reserved: ${formatMoney(b.reservedAmountUsd, 'USD')} · Actual Spend: ${formatMoney(b.actualSpendUsd, 'USD')}`,
      ],
      showReason: !nextActive,
      confirmLabel: nextActive ? messages.status.active : messages.status.inactive,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        try {
          await apiFetch(`/api/purchase-budgets/${b.id}`, {
            method: 'PATCH',
            accessToken,
            locale,
            body: { isActive: nextActive },
          });
          await loadAll();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch('/api/cost-variance-rules', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          nameEn: ruleNameEn.trim(),
          nameKm: ruleNameKm.trim(),
          scopeType: ruleScope,
          supplierId: ruleScope === 'SUPPLIER' ? ruleSupplierId || null : null,
          categoryId: ruleScope === 'CATEGORY' ? ruleCategoryId || null : null,
          productId: ruleScope === 'PRODUCT' ? ruleProductId || null : null,
          pctThreshold: Number(rulePct),
          fixedUsdThreshold: Number(ruleFixedUsd),
          priority: Number(rulePriority),
          isDefault: ruleScope === 'DEFAULT',
        },
      });
      setShowRuleForm(false);
      setRuleNameEn('');
      setRuleNameKm('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  return (
    <div className="space-y-6">
      <Phase4SchemaNotice schemaReady={schemaReady} />

      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase4.poTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {messages.phase4.poSubtitle}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
          {subTab === 'orders' && canCreate && (
            <button
              type="button"
              onClick={() => (showPoForm ? setShowPoForm(false) : openCreatePoForm())}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase4.newPo}</span>
            </button>
          )}
          {subTab === 'budgets' && canApprove && (
            <button
              type="button"
              onClick={() => (showBudgetForm ? setShowBudgetForm(false) : openCreateBudgetForm())}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase4.newBudget}</span>
            </button>
          )}
          {subTab === 'varianceRules' && canManageSettings && (
            <button
              type="button"
              onClick={() => setShowRuleForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'បន្ថែមច្បាប់គម្លាត' : 'New Variance Rule'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 dark:border-slate-800 pb-2">
        {(
          [
            { id: 'orders', label: locale === 'km' ? 'ការបញ្ជាទិញ និងការកែប្រែ' : 'Purchase Orders & Revisions' },
            { id: 'budgets', label: locale === 'km' ? 'ថវិកាបញ្ជាទិញ' : 'Purchase Budgets' },
            { id: 'varianceRules', label: locale === 'km' ? 'ច្បាប់គម្លាតថ្លៃដើម' : 'Cost Variance Rules' },
          ] as Array<{ id: PoSubTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer ${
              subTab === tab.id
                ? 'bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {subTab === 'orders' && (
        <div className="space-y-5">
          {showPoForm && (
            <form
              onSubmit={(e) => void handleSavePo(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">
                  {editingPoId
                    ? locale === 'km'
                      ? 'កែប្រែពង្រាងការបញ្ជាទិញ'
                      : 'Edit Purchase Order Draft'
                    : messages.phase4.newPo}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setShowPoForm(false);
                    setEditingPoId(null);
                  }}
                  className="p-1 text-slate-500 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'អ្នកផ្គត់ផ្គង់ *' : 'Supplier *'}
                  </span>
                  <select
                    required
                    value={supplierId}
                    onChange={(e) => setSupplierId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  >
                    <option value="">
                      {locale === 'km' ? 'ជ្រើសរើសអ្នកផ្គត់ផ្គង់...' : 'Select supplier...'}
                    </option>
                    {suppliers
                      .filter((s) => s.isActive || s.id === supplierId)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code} · {locale === 'km' ? s.nameKm : s.nameEn}
                          {!s.isActive ? ` (${messages.status.inactive})` : ''}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'ថវិកាបញ្ជាទិញ' : 'Purchase Budget'}
                  </span>
                  <select
                    value={budgetId}
                    onChange={(e) => setBudgetId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  >
                    <option value="">
                      {locale === 'km' ? 'គ្មានកម្រិតថវិកា' : 'No budget constraint'}
                    </option>
                    {budgets
                      .filter((b) => b.isActive)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {locale === 'km' ? b.nameKm : b.nameEn} ({locale === 'km' ? 'នៅសល់៖' : 'Avail:'}{' '}
                          {formatMoney(b.availableBudgetUsd, 'USD')})
                        </option>
                      ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'រូបិយប័ណ្ណ' : 'Currency'}
                  </span>
                  <select
                    value={currencyCode}
                    onChange={(e) => setCurrencyCode(e.target.value as CurrencyCode)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  >
                    <option value="USD">{locale === 'km' ? 'ដុល្លារ' : 'USD'}</option>
                    <option value="KHR">{locale === 'km' ? 'រៀល' : 'KHR'}</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'ថ្ងៃរំពឹងទទួលទំនិញ' : 'Expected Delivery'}
                  </span>
                  <input
                    type="date"
                    value={expectedDate}
                    onChange={(e) => setExpectedDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold">
                    {locale === 'km' ? 'បញ្ជីមុខទំនិញ' : 'Line Items'} ({poItems.filter((i) => i.variantId).length})
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {canInventoryView && (
                      <button
                        type="button"
                        onClick={() => void handleLoadLowStockSuggestions()}
                        className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/50 cursor-pointer"
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>{locale === 'km' ? 'ទាញទំនិញស្តុកទាបស្វ័យប្រវត្តិ' : 'Load Low-Stock Items'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowPoCameraScanner(true)}
                      className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                      <span>{locale === 'km' ? 'ស្កេនបាកូដ' : 'Scan Barcode'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPoItems((prev) => [...prev, { variantId: '', orderedQtyPcs: 1, unitCost: 0 }])
                      }
                      className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/30 cursor-pointer"
                    >
                      {locale === 'km' ? '+ បន្ថែមជួរទំនិញ' : '+ Add Line'}
                    </button>
                  </div>
                </div>

                {showLowStockPicker && (
                  <div className="p-4 rounded-xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <PackagePlus className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {locale === 'km'
                            ? 'ជ្រើសរើសទំនិញស្តុកទាប ឬអស់ស្តុក ដើម្បីបញ្ចូលក្នុង PO'
                            : 'Select Low / Out-of-Stock Variants to Add to PO'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowLowStockPicker(false)}
                        className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
                      >
                        {messages.controls.cancel}
                      </button>
                    </div>

                    {lowStockLoading ? (
                      <p className="text-xs text-slate-500">
                        {locale === 'km' ? 'កំពុងទាញទិន្នន័យស្តុកទាប...' : 'Loading low-stock balances...'}
                      </p>
                    ) : lowStockItems.length === 0 ? (
                      <p className="text-xs text-emerald-700 dark:text-emerald-400">
                        {locale === 'km'
                          ? 'មិនមានទំនិញទាបជាងស្តុកអប្បបរមាទេ។'
                          : 'No variants are currently below minimum stock threshold.'}
                      </p>
                    ) : (
                      <>
                        <div className="max-h-60 overflow-y-auto divide-y divide-amber-200/70 dark:divide-amber-900/50 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-900">
                          {lowStockItems.map((item) => (
                            <label
                              key={item.variantId}
                              className="flex items-center justify-between gap-3 px-3 py-2 text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={Boolean(selectedLowStockIds[item.variantId])}
                                  onChange={(e) =>
                                    setSelectedLowStockIds((prev) => ({
                                      ...prev,
                                      [item.variantId]: e.target.checked,
                                    }))
                                  }
                                />
                                <div className="min-w-0">
                                  <p className="font-mono font-semibold truncate">
                                    {item.variantSku} · {locale === 'km' ? item.productNameKm : item.productNameEn}
                                  </p>
                                  <p className="text-[11px] text-slate-500 tabular-nums">
                                    {locale === 'km' ? 'ស្តុកបច្ចុប្បន្ន៖' : 'Stock:'} {item.currentQtyPcs} /{' '}
                                    {locale === 'km' ? 'អប្បបរមា៖' : 'Min:'} {item.minStockPcs}
                                  </p>
                                </div>
                              </div>
                              <span className="shrink-0 font-semibold text-teal-700 dark:text-teal-400 tabular-nums">
                                +{item.suggestedQtyPcs} {locale === 'km' ? 'ឯកតា' : 'PCS'}
                              </span>
                            </label>
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                const all: Record<string, boolean> = {};
                                lowStockItems.forEach((it) => {
                                  all[it.variantId] = true;
                                });
                                setSelectedLowStockIds(all);
                              }}
                              className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              {locale === 'km' ? 'ជ្រើសទាំងអស់' : 'Select All'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedLowStockIds({})}
                              className="text-[11px] font-medium text-slate-500 hover:underline cursor-pointer"
                            >
                              {locale === 'km' ? 'ដកចេញទាំងអស់' : 'Clear'}
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={handleApplyLowStockItems}
                            className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold cursor-pointer"
                          >
                            {locale === 'km'
                              ? `បន្ថែមមុខទំនិញ (${lowStockItems.filter((i) => selectedLowStockIds[i.variantId]).length})`
                              : `Add Selected (${lowStockItems.filter((i) => selectedLowStockIds[i.variantId]).length})`}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
                {poItems.map((line, idx) => (
                  <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                    <div className="sm:col-span-6">
                      <select
                        required
                        value={line.variantId}
                        onChange={(e) =>
                          setPoItems((prev) =>
                            prev.map((it, i) => (i === idx ? { ...it, variantId: e.target.value } : it)),
                          )
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                      >
                        <option value="">
                          {locale === 'km' ? 'ជ្រើសរើសប្រភេទរងទំនិញ...' : 'Select variant SKU...'}
                        </option>
                        {allVariants.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <input
                        type="number"
                        min={1}
                        required
                        value={line.orderedQtyPcs}
                        onChange={(e) =>
                          setPoItems((prev) =>
                            prev.map((it, i) =>
                              i === idx ? { ...it, orderedQtyPcs: Number(e.target.value) || 1 } : it,
                            ),
                          )
                        }
                        placeholder={locale === 'km' ? 'ចំនួន' : 'Qty PCS'}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        required
                        value={line.unitCost}
                        onChange={(e) =>
                          setPoItems((prev) =>
                            prev.map((it, i) =>
                              i === idx ? { ...it, unitCost: Number(e.target.value) || 0 } : it,
                            ),
                          )
                        }
                        placeholder={
                          locale === 'km'
                            ? `តម្លៃដើមឯកតា (${currencyCode === 'KHR' ? 'រៀល' : 'ដុល្លារ'})`
                            : `Unit Cost (${currencyCode})`
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end">
                      {poItems.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setPoItems((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-2 text-red-600 hover:bg-red-50 rounded-lg cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  value={poNotes}
                  onChange={(e) => setPoNotes(e.target.value)}
                  placeholder={locale === 'km' ? 'កំណត់សម្គាល់ការបញ្ជាទិញ...' : 'PO Notes...'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <input
                  value={attachmentUrl}
                  onChange={(e) => setAttachmentUrl(e.target.value)}
                  placeholder={
                    locale === 'km' ? 'តំណឯកសារភ្ជាប់ / យោង (ស្រេចចិត្ត)' : 'Attachment URL / Ref (optional)'
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              <div className="flex items-center justify-between pt-2">
                {!editingPoId ? (
                  <label className="inline-flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={submitNow}
                      onChange={(e) => setSubmitNow(e.target.checked)}
                    />
                    <span>{locale === 'km' ? 'ដាក់ស្នើអនុម័តភ្លាមៗ' : 'Submit for approval immediately'}</span>
                  </label>
                ) : (
                  <span className="text-xs text-slate-500">
                    {locale === 'km'
                      ? 'កែប្រែរួច អាចចុចប៊ូតុងដាក់ស្នើនៅក្នុងតារាងបាន។'
                      : 'Save changes, then submit from the PO list.'}
                  </span>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowPoForm(false);
                      setEditingPoId(null);
                    }}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                  >
                    {messages.controls.cancel}
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                  >
                    {messages.controls.save}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Revision Request Form */}
          {revTargetPo && (
            <form
              onSubmit={(e) => void handleCreateRevision(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">
                  {locale === 'km' ? 'ស្នើកែប្រែការបញ្ជាទិញ ' : 'Request Revision for '}
                  <span className="font-mono">{revTargetPo.po_number}</span>
                </h2>
                <button type="button" onClick={() => setRevTargetPo(null)} className="p-1 text-slate-500">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <input
                required
                value={revReason}
                onChange={(e) => setRevReason(e.target.value)}
                placeholder={
                  locale === 'km'
                    ? 'មូលហេតុនៃការកែប្រែចំនួន ឬតម្លៃដើម...'
                    : 'Reason for quantity / unit cost revision...'
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
              {revItems.map((it, idx) => (
                <div key={it.variantId} className="grid grid-cols-12 gap-2 items-center text-xs">
                  <span className="col-span-6 font-mono">
                    {allVariants.find((v) => v.id === it.variantId)?.label ?? it.variantId}
                  </span>
                  <input
                    type="number"
                    min={1}
                    value={it.orderedQtyPcs}
                    onChange={(e) =>
                      setRevItems((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, orderedQtyPcs: Number(e.target.value) || 1 } : row,
                        ),
                      )
                    }
                    className="col-span-3 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                  />
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={it.unitCost}
                    onChange={(e) =>
                      setRevItems((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, unitCost: Number(e.target.value) || 0 } : row,
                        ),
                      )
                    }
                    className="col-span-3 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                  />
                </div>
              ))}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRevTargetPo(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.phase3.submit}
                </button>
              </div>
            </form>
          )}

          {/* Mobile Purchase Orders Cards */}
          <div className="md:hidden space-y-3">
            {orders.map((po) => {
              const totalOrd = (po.items ?? []).reduce((s, it) => s + it.ordered_qty_pcs, 0);
              const totalRec = (po.items ?? []).reduce((s, it) => s + it.received_qty_pcs, 0);
              const pendingRev = (po.revisions ?? []).find((r) => r.status === 'PENDING_APPROVAL');
              const isSelf = po.created_by === profile?.id;

              return (
                <div
                  key={po.id}
                  className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {po.po_number} <span className="text-slate-400">v{po.revision_number}</span>
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                        {locale === 'km' ? po.suppliers?.name_km : po.suppliers?.name_en}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-bold tabular-nums">
                        {formatMoney(Number(po.subtotal_usd), 'USD')}
                      </p>
                      <span className="text-[11px] font-semibold text-teal-700 dark:text-teal-400">
                        {po.status}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-xs text-slate-500 bg-slate-50 dark:bg-slate-950/60 px-3 py-1.5 rounded-lg tabular-nums">
                    <span>{locale === 'km' ? 'ទទួលរួច / បញ្ជាទិញ' : 'Received / Ordered'}</span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {totalRec} / {totalOrd} {locale === 'km' ? 'ឯកតា' : 'PCS'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {['DRAFT', 'REJECTED'].includes(po.status) && canCreate && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditPoDraft(po)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                        >
                          {messages.controls.edit}
                        </button>
                        <button
                          type="button"
                          onClick={() => requestPoAction(po, 'submit')}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
                        >
                          {messages.phase3.submit}
                        </button>
                      </>
                    )}
                    {['DRAFT', 'SUBMITTED'].includes(po.status) && canApprove && (!isSelf || isAdmin) && (
                      <>
                        <button
                          type="button"
                          onClick={() => requestPoAction(po, 'approve')}
                          className="flex-1 min-h-[36px] px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-medium cursor-pointer"
                        >
                          {messages.phase3.approve}
                        </button>
                        {po.status === 'SUBMITTED' && (
                          <button
                            type="button"
                            onClick={() => requestPoAction(po, 'reject')}
                            className="min-h-[36px] px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs font-medium cursor-pointer"
                          >
                            {messages.phase3.reject}
                          </button>
                        )}
                      </>
                    )}
                    {['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status) && canCreate && !pendingRev && (
                      <button
                        type="button"
                        onClick={() => openRevisionForm(po)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-teal-700 text-teal-700 dark:text-teal-400 text-xs font-medium cursor-pointer"
                      >
                        {locale === 'km' ? 'កែប្រែ' : 'Revise'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {orders.length === 0 && (
              <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
                {loading
                  ? messages.controls.checking
                  : locale === 'km'
                    ? 'មិនទាន់មានការបញ្ជាទិញនៅឡើយទេ'
                    : 'No purchase orders yet'}
              </div>
            )}
          </div>

          {/* Purchase Orders Table */}
          <div className="hidden md:block rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">
                      {locale === 'km' ? 'លេខបញ្ជាទិញ' : 'PO #'}
                    </th>
                    <th className="px-4 py-3">
                      {locale === 'km' ? 'អ្នកផ្គត់ផ្គង់' : 'Supplier'}
                    </th>
                    <th className="px-4 py-3">{messages.users.status}</th>
                    <th className="px-4 py-3 text-right">
                      {locale === 'km' ? 'ទឹកប្រាក់សរុប (ដុល្លារ)' : 'Subtotal (USD)'}
                    </th>
                    <th className="px-4 py-3 text-right">
                      {locale === 'km' ? 'ថវិកាបម្រុងទុក' : 'Reserved Budget'}
                    </th>
                    <th className="px-4 py-3 text-right">
                      {locale === 'km' ? 'ទទួលរួច / បញ្ជាទិញ' : 'Received / Ordered'}
                    </th>
                    <th className="px-4 py-3 text-right">{messages.users.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {orders.map((po) => {
                    const totalOrd = (po.items ?? []).reduce((s, it) => s + it.ordered_qty_pcs, 0);
                    const totalRec = (po.items ?? []).reduce((s, it) => s + it.received_qty_pcs, 0);
                    const pendingRev = (po.revisions ?? []).find((r) => r.status === 'PENDING_APPROVAL');
                    const isSelf = po.created_by === profile?.id;

                    return (
                      <React.Fragment key={po.id}>
                        <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-3 font-mono text-xs font-semibold">
                            {po.po_number}
                            <span className="ml-1.5 text-[11px] text-slate-400">v{po.revision_number}</span>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            {locale === 'km' ? po.suppliers?.name_km : po.suppliers?.name_en}
                          </td>
                          <td className="px-4 py-3 text-xs font-medium">{po.status}</td>
                          <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold">
                            {formatMoney(Number(po.subtotal_usd), 'USD')}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums text-xs text-slate-500">
                            {formatMoney(Number(po.reserved_budget_usd), 'USD')}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums text-xs">
                            {totalRec} / {totalOrd} {locale === 'km' ? 'ឯកតា' : 'PCS'}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2.5 text-xs">
                              {['DRAFT', 'REJECTED'].includes(po.status) && canCreate && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openEditPoDraft(po)}
                                    className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                                  >
                                    <Pencil className="w-3 h-3" />
                                    <span>{messages.controls.edit}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => requestPoAction(po, 'submit')}
                                    className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                                  >
                                    <Send className="w-3 h-3" />
                                    <span>{messages.phase3.submit}</span>
                                  </button>
                                </>
                              )}
                              {['DRAFT', 'SUBMITTED'].includes(po.status) && canApprove && (!isSelf || isAdmin) && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => requestPoAction(po, 'approve')}
                                    className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>{messages.phase3.approve}</span>
                                  </button>
                                  {po.status === 'SUBMITTED' && (
                                    <button
                                      type="button"
                                      onClick={() => requestPoAction(po, 'reject')}
                                      className="text-red-600 hover:underline cursor-pointer"
                                    >
                                      {messages.phase3.reject}
                                    </button>
                                  )}
                                </>
                              )}
                              {['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status) && canCreate && !pendingRev && (
                                <button
                                  type="button"
                                  onClick={() => openRevisionForm(po)}
                                  className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                                >
                                  {locale === 'km' ? 'កែប្រែ' : 'Revise'}
                                </button>
                              )}
                              {['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status) && canApprove && (
                                <button
                                  type="button"
                                  onClick={() => requestPoAction(po, 'close-early')}
                                  className="text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                                >
                                  {locale === 'km' ? 'បិទមុនកំណត់' : 'Early Close'}
                                </button>
                              )}
                              {['DRAFT', 'SUBMITTED', 'APPROVED'].includes(po.status) && canCreate && (
                                <button
                                  type="button"
                                  onClick={() => requestPoAction(po, 'cancel')}
                                  className="text-red-600 hover:underline cursor-pointer"
                                >
                                  {messages.controls.cancel}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {pendingRev && (
                          <tr className="bg-amber-50/50 dark:bg-amber-950/20">
                            <td colSpan={7} className="px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                              <span>
                                {locale === 'km'
                                  ? `កំពុងរង់ចាំអនុម័តការកែប្រែ ជំនាន់ ${pendingRev.revision_number}៖`
                                  : `Pending Revision v${pendingRev.revision_number}:`}{' '}
                                <strong>{formatMoney(Number(pendingRev.previous_subtotal_usd), 'USD')}</strong> →{' '}
                                <strong>{formatMoney(Number(pendingRev.proposed_subtotal_usd), 'USD')}</strong> ({pendingRev.reason})
                              </span>
                              {canApprove && (pendingRev.requested_by !== profile?.id || isAdmin) && (
                                <span className="inline-flex gap-3">
                                  <button
                                    type="button"
                                    onClick={() => requestRevisionDecision(po, pendingRev, 'approve')}
                                    className="text-emerald-700 dark:text-emerald-400 font-medium hover:underline cursor-pointer"
                                  >
                                    {messages.phase3.approve}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => requestRevisionDecision(po, pendingRev, 'reject')}
                                    className="text-red-600 font-medium hover:underline cursor-pointer"
                                  >
                                    {messages.phase3.reject}
                                  </button>
                                </span>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {orders.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                        {loading
                          ? messages.controls.checking
                          : locale === 'km'
                            ? 'មិនទាន់មានការបញ្ជាទិញនៅឡើយទេ'
                            : 'No purchase orders yet'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <CameraBarcodeScannerModal
            open={showPoCameraScanner}
            locale={locale}
            title={locale === 'km' ? 'ស្កេនបាកូដបន្ថែមចូល PO' : 'Scan Barcode to Add PO Line'}
            modeDefault="CONTINUOUS"
            onClose={() => setShowPoCameraScanner(false)}
            onCodeScanned={handlePoBarcodeScanned}
          />
        </div>
      )}

      {subTab === 'budgets' && (
        <div className="space-y-5">
          {showBudgetForm && (
            <form
              onSubmit={(e) => void handleSaveBudget(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">
                  {editingBudgetId
                    ? locale === 'km'
                      ? 'កែប្រែថវិកាបញ្ជាទិញ'
                      : 'Edit Purchase Budget'
                    : messages.phase4.newBudget}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setShowBudgetForm(false);
                    setEditingBudgetId(null);
                  }}
                  className="p-1 text-slate-500 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  required
                  value={budgetNameEn}
                  onChange={(e) => setBudgetNameEn(e.target.value)}
                  placeholder={locale === 'km' ? 'ឈ្មោះថវិកា (ភាសាអង់គ្លេស)' : 'Budget Name (English)'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <input
                  required
                  value={budgetNameKm}
                  onChange={(e) => setBudgetNameKm(e.target.value)}
                  placeholder={locale === 'km' ? 'ឈ្មោះថវិកា (ភាសាខ្មែរ)' : 'Budget Name (Khmer)'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <select
                  disabled={Boolean(editingBudgetId)}
                  value={budgetCategoryId}
                  onChange={(e) => setBudgetCategoryId(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm disabled:opacity-60"
                >
                  <option value="">
                    {locale === 'km'
                      ? 'ថវិកាសរុបទូទាំងហាង (គ្រប់ប្រភេទទំនិញ)'
                      : 'Total Store Budget (All Categories)'}
                  </option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {locale === 'km' ? c.nameKm : c.nameEn}
                    </option>
                  ))}
                </select>
                <select
                  disabled={Boolean(editingBudgetId)}
                  value={periodType}
                  onChange={(e) => setPeriodType(e.target.value as 'MONTHLY' | 'QUARTERLY' | 'ANNUAL')}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm disabled:opacity-60"
                >
                  <option value="MONTHLY">{locale === 'km' ? 'ប្រចាំខែ' : 'Monthly'}</option>
                  <option value="QUARTERLY">{locale === 'km' ? 'ប្រចាំត្រីមាស' : 'Quarterly'}</option>
                  <option value="ANNUAL">{locale === 'km' ? 'ប្រចាំឆ្នាំ' : 'Annual'}</option>
                </select>
                <input
                  type="number"
                  min={2024}
                  disabled={Boolean(editingBudgetId)}
                  value={periodYear}
                  onChange={(e) => setPeriodYear(e.target.value)}
                  placeholder={locale === 'km' ? 'ឆ្នាំ' : 'Year'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums disabled:opacity-60"
                />
                <input
                  type="number"
                  min={1}
                  max={periodType === 'MONTHLY' ? 12 : periodType === 'QUARTERLY' ? 4 : 1}
                  disabled={Boolean(editingBudgetId)}
                  value={periodType === 'ANNUAL' ? '1' : periodNumber}
                  onChange={(e) => setPeriodNumber(e.target.value)}
                  placeholder={locale === 'km' ? 'លេខរៀងរយៈពេល' : 'Period #'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums disabled:opacity-60"
                />
                <input
                  type="number"
                  min={1}
                  step="0.01"
                  required
                  value={totalBudgetUsd}
                  onChange={(e) => setTotalBudgetUsd(e.target.value)}
                  placeholder={locale === 'km' ? 'ថវិកាសរុប (ដុល្លារ)' : 'Total Budget USD'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowBudgetForm(false);
                    setEditingBudgetId(null);
                  }}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.controls.save}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'ថវិកា' : 'Budget'}</th>
                    <th className="px-4 py-3">
                      {locale === 'km' ? 'រយៈពេល / ប្រភេទទំនិញ' : 'Period / Category'}
                    </th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'សរុប' : 'Total'}</th>
                    <th className="px-4 py-3 text-right">
                      {locale === 'km' ? 'បម្រុងទុក' : 'Reserved'}
                    </th>
                    <th className="px-4 py-3 text-right">
                      {locale === 'km' ? 'ចំណាយជាក់ស្តែង' : 'Actual Spend'}
                    </th>
                    <th className="px-4 py-3 text-right">
                      {locale === 'km' ? 'នៅសល់' : 'Available'}
                    </th>
                    <th className="px-4 py-3">{messages.users.status}</th>
                    {canApprove && <th className="px-4 py-3 text-right">{messages.controls.actions}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {budgets.map((b) => (
                    <tr key={b.id}>
                      <td className="px-4 py-3 font-medium">
                        {locale === 'km' ? b.nameKm : b.nameEn}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500">
                        {b.periodType} {b.periodYear}-{b.periodNumber} ·{' '}
                        {b.categoryId
                          ? locale === 'km'
                            ? b.categoryNameKm
                            : b.categoryNameEn
                          : locale === 'km'
                            ? 'គ្រប់ប្រភេទទំនិញ'
                            : 'All Categories'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs">
                        {formatMoney(b.totalBudgetUsd, 'USD')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs text-amber-700 dark:text-amber-400">
                        {formatMoney(b.reservedAmountUsd, 'USD')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs">
                        {formatMoney(b.actualSpendUsd, 'USD')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                        {formatMoney(b.availableBudgetUsd, 'USD')}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium">
                        <span
                          className={
                            b.isActive
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500'
                          }
                        >
                          {b.isActive ? messages.status.active : messages.status.inactive}
                        </span>
                      </td>
                      {canApprove && (
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() => openEditBudget(b)}
                              className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>{messages.controls.edit}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => requestToggleBudget(b)}
                              className={`hover:underline cursor-pointer ${
                                b.isActive
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {b.isActive ? messages.controls.deactivate : messages.controls.activate}
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                  {budgets.length === 0 && (
                    <tr>
                      <td colSpan={canApprove ? 8 : 7} className="px-4 py-8 text-center text-xs text-slate-500">
                        {locale === 'km'
                          ? 'មិនទាន់មានការកំណត់ថវិកាបញ្ជាទិញនៅឡើយទេ'
                          : 'No purchase budgets configured'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'varianceRules' && (
        <div className="space-y-5">
          {showRuleForm && (
            <form
              onSubmit={(e) => void handleCreateRule(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  required
                  value={ruleNameEn}
                  onChange={(e) => setRuleNameEn(e.target.value)}
                  placeholder={locale === 'km' ? 'ឈ្មោះច្បាប់ (ភាសាអង់គ្លេស)' : 'Rule Name (English)'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <input
                  required
                  value={ruleNameKm}
                  onChange={(e) => setRuleNameKm(e.target.value)}
                  placeholder={locale === 'km' ? 'ឈ្មោះច្បាប់ (ភាសាខ្មែរ)' : 'Rule Name (Khmer)'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <select
                  value={ruleScope}
                  onChange={(e) =>
                    setRuleScope(e.target.value as 'DEFAULT' | 'SUPPLIER' | 'CATEGORY' | 'PRODUCT')
                  }
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="PRODUCT">{locale === 'km' ? 'តាមទំនិញ' : 'Product'}</option>
                  <option value="CATEGORY">{locale === 'km' ? 'តាមប្រភេទទំនិញ' : 'Category'}</option>
                  <option value="SUPPLIER">{locale === 'km' ? 'តាមអ្នកផ្គត់ផ្គង់' : 'Supplier'}</option>
                  <option value="DEFAULT">{locale === 'km' ? 'លំនាំដើម' : 'Default'}</option>
                </select>
                {ruleScope === 'SUPPLIER' && (
                  <select
                    required
                    value={ruleSupplierId}
                    onChange={(e) => setRuleSupplierId(e.target.value)}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  >
                    <option value="">
                      {locale === 'km' ? 'ជ្រើសរើសអ្នកផ្គត់ផ្គង់...' : 'Select supplier...'}
                    </option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {locale === 'km' ? s.nameKm : s.nameEn}
                      </option>
                    ))}
                  </select>
                )}
                {ruleScope === 'CATEGORY' && (
                  <select
                    required
                    value={ruleCategoryId}
                    onChange={(e) => setRuleCategoryId(e.target.value)}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  >
                    <option value="">
                      {locale === 'km' ? 'ជ្រើសរើសប្រភេទទំនិញ...' : 'Select category...'}
                    </option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {locale === 'km' ? c.nameKm : c.nameEn}
                      </option>
                    ))}
                  </select>
                )}
                {ruleScope === 'PRODUCT' && (
                  <select
                    required
                    value={ruleProductId}
                    onChange={(e) => setRuleProductId(e.target.value)}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  >
                    <option value="">
                      {locale === 'km' ? 'ជ្រើសរើសទំនិញ...' : 'Select product...'}
                    </option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.sku} · {locale === 'km' ? p.nameKm : p.nameEn}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={rulePct}
                  onChange={(e) => setRulePct(e.target.value)}
                  placeholder={locale === 'km' ? 'កម្រិតគម្លាតអតិបរមា (%)' : 'Max % Threshold'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={ruleFixedUsd}
                  onChange={(e) => setRuleFixedUsd(e.target.value)}
                  placeholder={locale === 'km' ? 'កម្រិតថេរអតិបរមា (ដុល្លារ)' : 'Max Fixed USD'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
                <input
                  type="number"
                  min={1}
                  value={rulePriority}
                  onChange={(e) => setRulePriority(e.target.value)}
                  placeholder={locale === 'km' ? 'អាទិភាព (លេខតូចអនុវត្តមុន)' : 'Priority (lower first)'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowRuleForm(false)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.controls.save}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'អាទិភាព' : 'Priority'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ច្បាប់' : 'Rule'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'វិសាលភាព' : 'Scope'}</th>
                    <th className="px-4 py-3 text-right">
                      {locale === 'km' ? 'កម្រិត (%)' : '% Threshold'}
                    </th>
                    <th className="px-4 py-3 text-right">
                      {locale === 'km' ? 'កម្រិតថេរ (ដុល្លារ)' : 'Fixed USD Threshold'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {rules.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums">{r.priority}</td>
                      <td className="px-4 py-3 font-medium">{locale === 'km' ? r.nameKm : r.nameEn}</td>
                      <td className="px-4 py-3 text-xs">{r.scopeType}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs">{r.pctThreshold}%</td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs">
                        {formatMoney(r.fixedUsdThreshold, 'USD')}
                      </td>
                    </tr>
                  ))}
                  {rules.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                        {locale === 'km'
                          ? 'មិនទាន់មានច្បាប់គម្លាតថ្លៃដើមនៅឡើយទេ'
                          : 'No cost variance rules found'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
