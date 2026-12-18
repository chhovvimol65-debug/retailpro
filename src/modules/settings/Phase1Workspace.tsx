import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { PERMISSION_CATALOG } from '@/src/lib/permissions/rbac';
import { isBrowserSupabaseConfigured } from '@/src/lib/supabase/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  ApiHealthStatus,
  DefaultRoleKey,
  PermissionKey,
} from '@/src/types/domain';
import type { FoundationTab } from '@/src/components/layout/FoundationShell';

interface DatabaseTableSpec {
  table: string;
  domain: string;
  purpose: string;
  rls: string;
}

const PHASE1_TABLES: readonly DatabaseTableSpec[] = [
  {
    table: 'roles',
    domain: 'Auth & RBAC',
    purpose: 'Default (Admin, Manager, Cashier, Stock Keeper) and custom roles',
    rls: 'Authenticated read; roles.manage write',
  },
  {
    table: 'permissions',
    domain: 'Auth & RBAC',
    purpose: 'Canonical module/action permission catalog',
    rls: 'Authenticated read; server-managed',
  },
  {
    table: 'role_permissions',
    domain: 'Auth & RBAC',
    purpose: 'Many-to-many role baseline permission matrix',
    rls: 'Authenticated read; roles.manage write',
  },
  {
    table: 'user_profiles',
    domain: 'Auth & RBAC',
    purpose: 'User identity, locale/theme preferences, last-Admin trigger guard',
    rls: 'Self or users.manage',
  },
  {
    table: 'user_permission_overrides',
    domain: 'Auth & RBAC',
    purpose: 'Per-user ALLOW / DENY overrides taking precedence over roles',
    rls: 'Self or roles.manage',
  },
  {
    table: 'user_sessions',
    domain: 'Sessions',
    purpose: 'Server-side device/session registry supporting remote revocation',
    rls: 'Self or users.manage',
  },
  {
    table: 'system_settings',
    domain: 'Configuration',
    purpose: 'Singleton store metadata, FX rate, receipt size (58/80mm), brand color',
    rls: 'Authenticated read; settings.manage write',
  },
  {
    table: 'warehouses',
    domain: 'Inventory Base',
    purpose: 'Single-warehouse singleton guard (WH-MAIN)',
    rls: 'Authenticated read',
  },
  {
    table: 'warehouse_locations',
    domain: 'Inventory Base',
    purpose: 'Internal Rack / Shelf / Bin locations with PCS, volume, and weight caps',
    rls: 'Authenticated read',
  },
  {
    table: 'sku_settings',
    domain: 'Catalog Base',
    purpose: 'Dedicated SKU prefix & sequence (isolated from document numbering)',
    rls: 'Server / settings.manage',
  },
  {
    table: 'document_sequences',
    domain: 'Numbering',
    purpose: 'Concurrency-safe document numbering with annual reset & non-reuse',
    rls: 'Server-side sequence allocation',
  },
  {
    table: 'audit_logs',
    domain: 'Compliance',
    purpose: 'Append-only immutable audit trail with DB trigger blocking UPDATE/DELETE',
    rls: 'audit.view read; server/trigger append',
  },
  {
    table: 'error_logs',
    domain: 'Observability',
    purpose: 'Centralized sanitized error logs (secrets redacted)',
    rls: 'settings.manage read',
  },
  {
    table: 'file_metadata',
    domain: 'Storage',
    purpose: 'Private bucket metadata references for signed URL enforcement',
    rls: 'Role/user access checks',
  },
  {
    table: 'brands',
    domain: 'Catalog',
    purpose: 'Bag brand master records (soft-deactivate, no destructive delete)',
    rls: 'products.view read; products.create/edit write',
  },
  {
    table: 'categories',
    domain: 'Catalog',
    purpose: 'Parent/child bag categories with SKU prefixes and delete guard',
    rls: 'products.view read; products.create/edit/delete',
  },
  {
    table: 'colors',
    domain: 'Catalog',
    purpose: 'Bag color master catalog with hex swatch',
    rls: 'products.view read; products.create write',
  },
  {
    table: 'sizes',
    domain: 'Catalog',
    purpose: 'Bag size master catalog with sort ordering',
    rls: 'products.view read; products.create write',
  },
  {
    table: 'issued_sku_registry',
    domain: 'SKU Integrity',
    purpose: 'Permanent ledger preventing retired SKU reuse across products/variants',
    rls: 'Server trigger managed',
  },
  {
    table: 'products',
    domain: 'Catalog',
    purpose: 'Bag styles with Retail/Wholesale USD & KHR pricing and shared barcode',
    rls: 'products.view read; products.create/edit write',
  },
  {
    table: 'product_variants',
    domain: 'Catalog',
    purpose: 'Manual Color × Size variants with unique SKU, 1 image, and spec overrides',
    rls: 'products.view read; products.create/edit write',
  },
  {
    table: 'barcode_label_templates',
    domain: 'Printing',
    purpose: 'Thermal barcode label presets (40x30, 50x30, 60x40, custom mm)',
    rls: 'products.view read; products.edit write',
  },
  {
    table: 'inventory_balances',
    domain: 'Inventory',
    purpose: 'Atomic PCS balances keyed by Variant × WH-MAIN × Location × Condition (>=0)',
    rls: 'inventory.view read; RPC managed',
  },
  {
    table: 'stock_movements',
    domain: 'Inventory',
    purpose: 'Append-only immutable ledger with DB trigger blocking UPDATE/DELETE',
    rls: 'inventory.view read; RPC append',
  },
  {
    table: 'variance_reasons',
    domain: 'Inventory',
    purpose: 'Configured adjustment & variance reasons with financial treatment mapping',
    rls: 'inventory.view read; settings.manage write',
  },
  {
    table: 'stock_adjustment_rules',
    domain: 'Inventory',
    purpose: 'Auto-approve vs manager-approval thresholds (PCS, USD, KHR)',
    rls: 'inventory.view read; settings.manage write',
  },
  {
    table: 'stock_adjustments',
    domain: 'Inventory',
    purpose: 'Opening stock & manual adjustments with DB self-approval block',
    rls: 'inventory.view read; adjust/approve',
  },
  {
    table: 'stock_count_sessions',
    domain: 'Stock Count',
    purpose: 'Full/Partial/Category/Location/Blind counts with Modes A, B, C',
    rls: 'inventory.view read; adjust/approve',
  },
  {
    table: 'damaged_lost_records',
    domain: 'Damaged & Lost',
    purpose: 'Damaged/lost tracking with repair inspections and lost recovery limits',
    rls: 'inventory.view read; adjust/approve',
  },
  {
    table: 'repair_requests',
    domain: 'Damaged & Lost',
    purpose: 'Repair approval & inspection outcome (PASSED_INSPECTION / FAILED_REPAIR)',
    rls: 'inventory.view read; adjust/approve',
  },
  {
    table: 'lost_stock_recoveries',
    domain: 'Damaged & Lost',
    purpose: 'Found lost stock recovery restoring original cost snapshot (no duplicates)',
    rls: 'inventory.view read; adjust/approve',
  },
  {
    table: 'suppliers',
    domain: 'Purchasing',
    purpose: 'Bilingual supplier profiles, payment terms, and active status',
    rls: 'purchases.view read; purchases.create write',
  },
  {
    table: 'supplier_ledger_entries',
    domain: 'Purchasing',
    purpose: 'Immutable supplier payable, return reduction, and payment history ledger',
    rls: 'purchases.view read; RPC append',
  },
  {
    table: 'purchase_budgets',
    domain: 'Purchasing',
    purpose: 'Monthly/Quarterly/Annual budgets tracking Total - Actual - Reserved',
    rls: 'purchases.view read; purchases.approve write',
  },
  {
    table: 'purchase_orders',
    domain: 'Purchasing',
    purpose: 'PO lifecycle, FX snapshot, budget reservation & DB self-approval block',
    rls: 'purchases.view read; create/approve',
  },
  {
    table: 'purchase_order_revisions',
    domain: 'Purchasing',
    purpose: 'Non-overlapping material PO revisions awaiting manager re-approval',
    rls: 'purchases.view read; create/approve',
  },
  {
    table: 'cost_variance_rules',
    domain: 'Purchasing',
    purpose: 'Priority-ranked % and USD variance tolerances (Product/Category/Supplier/Default)',
    rls: 'purchases.view read; settings.manage write',
  },
  {
    table: 'purchase_shipments',
    domain: 'Shipping',
    purpose: 'Carrier charges with Shop/Supplier/Shared split & partial payment tracking',
    rls: 'purchases.view read; purchases.create write',
  },
  {
    table: 'purchase_additional_charges',
    domain: 'Shipping',
    purpose: 'Packaging/Loading/Handling with duplicate guard & inventory cost toggle',
    rls: 'purchases.view read; purchases.create write',
  },
  {
    table: 'purchase_receipts',
    domain: 'Receiving & WAC',
    purpose: 'Full/partial receipts, variance hold/approval, and atomic stock/WAC posting',
    rls: 'purchases.view read; create/approve',
  },
  {
    table: 'variant_wac_history',
    domain: 'Receiving & WAC',
    purpose: 'Immutable WAC snapshots preserving purchase/shipping/additional costs & FX',
    rls: 'purchases.view read; RPC append',
  },
  {
    table: 'post_receipt_cost_adjustments',
    domain: 'Receiving & WAC',
    purpose: 'Post-receipt cost changes separating remaining inventory vs sold COGS impact',
    rls: 'purchases.view read; create/approve',
  },
  {
    table: 'purchase_returns',
    domain: 'Purchasing',
    purpose: 'Returns against confirmed receipts preventing over-return & reducing payables',
    rls: 'purchases.view read; RPC append',
  },
  {
    table: 'customers',
    domain: 'POS & Sales',
    purpose: 'Bilingual Retail/Wholesale customers with credit limit & duplicate-phone guard',
    rls: 'pos.access read/create; discount/settings edit credit limit',
  },
  {
    table: 'customer_ledger_entries',
    domain: 'POS & Sales',
    purpose: 'Immutable customer debt, payment, return, void & reallocation ledger',
    rls: 'pos.access read; RPC append',
  },
  {
    table: 'role_discount_limits',
    domain: 'POS & Sales',
    purpose: 'Server-enforced max discount %, max USD, wholesale & credit sale flags per role',
    rls: 'pos.access read; settings.manage write',
  },
  {
    table: 'void_approval_thresholds',
    domain: 'POS & Sales',
    purpose: 'Role & amount thresholds determining auto-approve vs Admin approval for voids',
    rls: 'pos.access read; settings.manage write',
  },
  {
    table: 'pos_user_preferences',
    domain: 'POS & Sales',
    purpose: 'Per-user POS grid/list layout, cart side & default price type persistence',
    rls: 'Self read/write',
  },
  {
    table: 'cash_registers',
    domain: 'Cash Sessions',
    purpose: 'POS register terminals linked to single warehouse WH-MAIN',
    rls: 'pos.access read; settings.manage write',
  },
  {
    table: 'cash_sessions',
    domain: 'Cash Sessions',
    purpose: 'Multi-currency USD/KHR cash drawer sessions (1 OPEN per register, review flow)',
    rls: 'pos.access open/close; sales.void review',
  },
  {
    table: 'pos_held_carts',
    domain: 'POS & Sales',
    purpose: 'Suspended multi-cart sessions without deducting inventory stock',
    rls: 'pos.access read/write',
  },
  {
    table: 'sales',
    domain: 'POS & Sales',
    purpose: 'Atomic POS invoices with idempotency_key, FX/customer/seller snapshots & status',
    rls: 'pos.access read; RPC checkout; sales.void nonfinancial/void',
  },
  {
    table: 'sale_items',
    domain: 'POS & Sales',
    purpose: 'Line items preserving price_type, unit price & WAC cost snapshots + return caps',
    rls: 'pos.access read; RPC append',
  },
  {
    table: 'sale_payments',
    domain: 'POS & Sales',
    purpose: 'Split USD/KHR payment tenders per sale linked to cash sessions',
    rls: 'pos.access read; RPC append',
  },
  {
    table: 'sales_returns',
    domain: 'POS & Sales',
    purpose: 'Returns restoring AVAILABLE/DAMAGED stock at original WAC snapshot & reducing debt',
    rls: 'pos.access read; RPC append',
  },
  {
    table: 'sale_void_requests',
    domain: 'POS & Sales',
    purpose: 'Threshold-based sale void requests blocking self-approval & double-void',
    rls: 'pos.access read; sales.void request/approve',
  },
  {
    table: 'ledger_accounts',
    domain: 'Finance Ledger',
    purpose: 'Chart of Accounts (Assets, Liabilities, Equity, Revenue, COGS, Expenses)',
    rls: 'reports.view read; settings.manage write',
  },
  {
    table: 'financial_periods',
    domain: 'Finance Ledger',
    purpose: 'Monthly OPEN/CLOSED accounting periods blocking postings into closed months',
    rls: 'reports.view read; settings.manage write',
  },
  {
    table: 'payment_methods',
    domain: 'Payments',
    purpose: 'Admin-configured payment methods mapped to ledger accounts & cash session impact',
    rls: 'Authenticated read; settings.manage write',
  },
  {
    table: 'expense_categories',
    domain: 'Expenses',
    purpose: 'Operating expense categories linked to expense ledger accounts',
    rls: 'expenses/reports read; settings/approve write',
  },
  {
    table: 'expenses',
    domain: 'Expenses',
    purpose: 'Expense claims separating approval from payment with DB self-approval block',
    rls: 'expenses.create/approve & RPC approved',
  },
  {
    table: 'payments',
    domain: 'Payments',
    purpose: 'Unified payment headers (INBOUND/OUTBOUND, idempotency_key, scope checks, reversal)',
    rls: 'pos/purchases/expenses/reports read; RPC append',
  },
  {
    table: 'payment_tenders',
    domain: 'Payments',
    purpose: 'Multi-currency USD/KHR split tenders per payment with FX snapshot',
    rls: 'Scoped read; RPC append',
  },
  {
    table: 'payment_allocations',
    domain: 'Payments',
    purpose: 'Explicit FK allocations to sale_id, purchase_receipt_id, expense_id, or shipment_id',
    rls: 'Scoped read; RPC append',
  },
  {
    table: 'journal_entries',
    domain: 'Finance Ledger',
    purpose: 'Immutable balanced double-entry journal headers with dedupe_key & Debit=Credit check',
    rls: 'reports.view read; RPC append',
  },
  {
    table: 'journal_lines',
    domain: 'Finance Ledger',
    purpose: 'Immutable single-sided DEBIT/CREDIT journal lines protecting historical P&L',
    rls: 'reports.view read; RPC append',
  },
  {
    table: 'dashboard_layouts',
    domain: 'Reports & Admin',
    purpose: 'User, Role, and Global configurable dashboard widget layouts (no branch scope)',
    rls: 'Self or settings.manage write',
  },
  {
    table: 'notifications',
    domain: 'Notifications',
    purpose: 'In-App & Email delivery queue, grouping, priority, and workflow action state',
    rls: 'Permission/recipient filtered',
  },
  {
    table: 'notification_preferences',
    domain: 'Notifications',
    purpose: 'Per-user In-App / Email channel toggles, type filter, and minimum priority',
    rls: 'Self read/write',
  },
  {
    table: 'search_history',
    domain: 'Global Search',
    purpose: 'Per-user recent search queries and result counts',
    rls: 'Self read/write',
  },
  {
    table: 'saved_search_filters',
    domain: 'Global Search',
    purpose: 'Named user search filter presets across permitted entity scopes',
    rls: 'Self read/write',
  },
  {
    table: 'file_storage_settings',
    domain: 'Private Storage',
    purpose: 'Allowed MIME types, max file size, RBAC permissions & signed URL TTL',
    rls: 'Authenticated read; settings.manage write',
  },
  {
    table: 'backup_schedules',
    domain: 'Backup & Restore',
    purpose: 'Automated schedule frequency, retention days, and storage manifest option',
    rls: 'backups.manage read/write',
  },
  {
    table: 'backup_records',
    domain: 'Backup & Restore',
    purpose: 'Separate Database & Storage snapshots with SHA-256 checksums and expiry',
    rls: 'backups.manage read/write',
  },
  {
    table: 'restore_history',
    domain: 'Backup & Restore',
    purpose: 'Immutable 6-step restore verification & pre-restore safety snapshot log',
    rls: 'backups.manage read; server append',
  },
];

type RoadmapStatusKey = 'verified' | 'inProgress' | 'implementedLocal' | 'planned';

const ROADMAP_PHASES: Array<{
  phase: string;
  title: string;
  scope: string;
  statusKey: RoadmapStatusKey;
}> = [
  {
    phase: 'Phase 1',
    title: 'Project Foundation & Database Setup',
    scope:
      'Modular monolith layout, TypeScript strict, Tailwind v4, Khmer/English i18n, Supabase client/server split, Zod validation, AppError, logger, SQL migration & seed verified.',
    statusKey: 'verified',
  },
  {
    phase: 'Phase 2',
    title: 'Authentication & Security',
    scope: 'Supabase Auth login/logout/reset, First Admin claim, user management (create/edit/activity), RBAC matrix & overrides, server-side session revocation, audit log viewer.',
    statusKey: 'implementedLocal',
  },
  {
    phase: 'Phase 3',
    title: 'Product & Inventory',
    scope: 'Products, manual Color × Size Variants, SKU non-reuse registry, EAN-13 & Code128 Barcode Designer, WH-MAIN Rack/Shelf/Bin capacity, atomic PCS balances, Stock Count Modes A/B/C, Damaged/Repair/Lost Recovery.',
    statusKey: 'verified',
  },
  {
    phase: 'Phase 4',
    title: 'Purchase & Shipping',
    scope: 'Suppliers & Payables, Purchase Budgets & Reservations, POs & Non-Overlapping Revisions, Cost Variance Rules, Partial/Full Receiving, Shop/Supplier/Shared Shipping, Additional Charges, Atomic WAC, Post-Receipt Cost Adjustments, Purchase Returns.',
    statusKey: 'verified',
  },
  {
    phase: 'Phase 5',
    title: 'POS & Sales',
    scope: 'Customers & Credit Limits, Multi-Cart POS, Barcode Scan, Hold/Resume Cart, Retail/Wholesale Pricing, Role-Capped Discounts, Split USD/KHR Checkout, Non-Financial Edits, Sales Returns, Threshold Voids, Multi-Currency Cash Sessions.',
    statusKey: 'verified',
  },
  {
    phase: 'Phase 6',
    title: 'Payments & Finance',
    scope: 'Unified Payment Header/Tenders/Allocations, Customer Debt & Aging, Supplier & Shipping Payables, Expense Approvals & Payments, Balanced Double-Entry Ledger & P&L.',
    statusKey: 'verified',
  },
  {
    phase: 'Phase 7',
    title: 'Reports & Administration',
    scope: 'Configurable Dashboard (Staff/Product/Period), 8 Financial Reports, XLSX & Portrait/Landscape Khmer PDF exports, Notifications + Approve/Reject Actions, Global Search, Enhanced Audit, Private Storage Signed URLs, Settings & Numbering, Backups & 6-Step Restore.',
    statusKey: 'verified',
  },
  {
    phase: 'Phase 8',
    title: 'Final Testing & Deployment',
    scope: 'Reconciliation diagnostics, 58mm/80mm Khmer thermal receipt printing, security & E2E verification, Vercel production configuration.',
    statusKey: 'verified' as const,
  },
];

export function Phase1Workspace({ activeTab }: { activeTab: FoundationTab }) {
  const { locale, messages } = useI18n();
  const [health, setHealth] = useState<ApiHealthStatus | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [dbSearch, setDbSearch] = useState('');
  const [copiedPath, setCopiedPath] = useState(false);

  const { accessToken, hasPermission } = useAuth();
  const canInspectHealth = hasPermission('settings.manage');
  const canEvaluateRbac = hasPermission('roles.manage');
  const [evalRole, setEvalRole] = useState<DefaultRoleKey>('cashier');
  const [evalPerm, setEvalPerm] = useState<PermissionKey>('pos.discount');
  const [evalOverride, setEvalOverride] = useState<'INHERIT' | 'ALLOW' | 'DENY'>('INHERIT');
  const [evalResult, setEvalResult] = useState<{
    allowed: boolean;
    source: string;
  } | null>(null);
  const [evalLoading, setEvalLoading] = useState(false);

  const fetchHealth = useCallback(async () => {
    if (!accessToken || !canInspectHealth) return;
    setHealthLoading(true);
    setHealthError(null);
    try {
      const response = await fetch('/api/health/details', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = (await response.json()) as ApiHealthStatus;
      setHealth(data);
    } catch {
      setHealthError(messages.errors.INTERNAL_ERROR);
    } finally {
      setHealthLoading(false);
    }
  }, [accessToken, canInspectHealth, messages.errors.INTERNAL_ERROR]);

  useEffect(() => {
    if (canInspectHealth) {
      void fetchHealth();
    }
  }, [canInspectHealth, fetchHealth]);

  const runRbacEvaluation = useCallback(async () => {
    if (!accessToken || !canEvaluateRbac) return;
    setEvalLoading(true);
    try {
      const response = await fetch('/api/rbac/evaluate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-locale': locale,
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          roleKey: evalRole,
          permissionKey: evalPerm,
          userOverride: evalOverride,
        }),
      });
      const json = (await response.json()) as {
        ok: boolean;
        result?: { allowed: boolean; source: string };
      };
      if (json.ok && json.result) {
        setEvalResult(json.result);
      }
    } finally {
      setEvalLoading(false);
    }
  }, [accessToken, canEvaluateRbac, evalOverride, evalPerm, evalRole, locale]);

  useEffect(() => {
    if (activeTab === 'security' && canEvaluateRbac) {
      void runRbacEvaluation();
    }
  }, [activeTab, canEvaluateRbac, runRbacEvaluation]);

  const handleCopyMigrationPath = async () => {
    try {
      await navigator.clipboard.writeText(messages.database.migrationFile);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      setCopiedPath(false);
    }
  };

  if (activeTab === 'overview') {
    const browserConfigured = isBrowserSupabaseConfigured();
    const serverConfigured = health?.supabase.serverConfigured ?? false;
    const serviceRoleConfigured = health?.supabase.serviceRoleConfigured ?? false;

    return (
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div className="space-y-1.5">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {messages.overview.title}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl leading-relaxed">
              {messages.overview.subtitle}
            </p>
          </div>
          {canInspectHealth && (
            <button
              type="button"
              onClick={() => void fetchHealth()}
              disabled={healthLoading}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${healthLoading ? 'animate-spin' : ''}`} />
              <span>
                {healthLoading ? messages.controls.checking : messages.controls.refreshCheck}
              </span>
            </button>
          )}
        </div>

        {/* Key Operational Constraints Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {messages.overview.cards.warehouse}
            </p>
            <p className="text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {messages.overview.warehouseDetails.code} · {messages.overview.warehouseDetails.name}
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {messages.overview.warehouseDetails.locations}
            </p>
          </div>

          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {messages.overview.cards.currency}
            </p>
            <p className="text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {formatMoney(1, 'USD')} = {formatMoney(4100, 'KHR')}
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {messages.overview.currencyDetails.fxRule}
            </p>
          </div>

          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {messages.overview.cards.localization}
            </p>
            <p className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {locale === 'km' ? 'ភាសាខ្មែរ' : 'English'}
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {messages.overview.currencyDetails.taxExcluded}
            </p>
          </div>
        </div>

        {/* Environment & Supabase Readiness Table (Admin / settings.manage only) */}
        {canInspectHealth && (
          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {messages.overview.cards.environment}
            </h2>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {health ? health.timestamp : '—'}
            </span>
          </div>

          {healthError ? (
            <div className="p-6 flex items-center gap-3 text-sm text-red-700 dark:text-red-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{healthError}</span>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      {messages.overview.environmentDetails.apiHealth}
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      GET /api/health/details
                    </td>
                    <td className="px-6 py-3.5 text-right font-medium text-emerald-700 dark:text-emerald-400">
                      {health ? messages.status.localReady : messages.controls.checking}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      {messages.overview.environmentDetails.supabaseClient}
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
                    </td>
                    <td
                      className={`px-6 py-3.5 text-right font-medium ${
                        browserConfigured
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {browserConfigured
                        ? messages.status.configured
                        : messages.status.pendingExternal}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      {messages.overview.environmentDetails.supabaseServer}
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      SUPABASE_SERVICE_ROLE_KEY ({messages.status.serverOnly})
                    </td>
                    <td
                      className={`px-6 py-3.5 text-right font-medium ${
                        serverConfigured && serviceRoleConfigured
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {serverConfigured && serviceRoleConfigured
                        ? messages.status.configured
                        : messages.status.pendingExternal}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      {messages.overview.environmentDetails.supabaseConnection}
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      Supabase Auth &amp; REST API
                    </td>
                    <td
                      className={`px-6 py-3.5 text-right font-medium ${
                        health?.supabase.connected
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {health?.supabase.connected
                        ? messages.status.configured
                        : messages.status.notConnected}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      {messages.overview.environmentDetails.schemaMigration}
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      0001_phase1_foundation.sql · seed.sql
                    </td>
                    <td
                      className={`px-6 py-3.5 text-right font-medium ${
                        health?.supabase.schemaReady && health?.supabase.seeded
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {health?.supabase.schemaReady && health?.supabase.seeded
                        ? messages.status.configured
                        : messages.status.pendingExternal}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      Phase 3 Schema (Product &amp; Inventory)
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      0002_phase3_product_inventory.sql · seed_phase3.sql
                    </td>
                    <td
                      className={`px-6 py-3.5 text-right font-medium ${
                        health?.supabase.phase3SchemaReady
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {health?.supabase.phase3SchemaReady
                        ? messages.status.configured
                        : messages.status.pendingExternal}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      Phase 4 Schema (Purchase &amp; Shipping)
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      0003_phase4_purchase_shipping.sql · seed_phase4.sql
                    </td>
                    <td
                      className={`px-6 py-3.5 text-right font-medium ${
                        health?.supabase.phase4SchemaReady
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {health?.supabase.phase4SchemaReady
                        ? messages.status.configured
                        : messages.status.pendingExternal}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      Phase 5 Schema (POS &amp; Sales)
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      0004_phase5_pos_sales.sql · seed_phase5.sql
                    </td>
                    <td
                      className={`px-6 py-3.5 text-right font-medium ${
                        health?.supabase.phase5SchemaReady
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {health?.supabase.phase5SchemaReady
                        ? messages.status.configured
                        : messages.status.pendingExternal}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      Phase 6 Schema (Payments &amp; Finance)
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      0005_phase6_payments_finance.sql · seed_phase6.sql
                    </td>
                    <td
                      className={`px-6 py-3.5 text-right font-medium ${
                        health?.supabase.phase6SchemaReady
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {health?.supabase.phase6SchemaReady
                        ? messages.status.configured
                        : messages.status.pendingExternal}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      Phase 7 Schema (Reports &amp; Admin)
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      0006_phase7_reports_admin.sql · seed_phase7.sql
                    </td>
                    <td
                      className={`px-6 py-3.5 text-right font-medium ${
                        health?.supabase.phase7SchemaReady
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {health?.supabase.phase7SchemaReady
                        ? messages.status.configured
                        : messages.status.pendingExternal}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-3.5 font-medium text-slate-900 dark:text-slate-100">
                      {messages.overview.environmentDetails.authFoundation}
                    </td>
                    <td className="px-6 py-3.5 text-slate-600 dark:text-slate-400 font-mono text-xs">
                      src/modules/auth/server-guard.ts · RBAC · RLS
                    </td>
                    <td className="px-6 py-3.5 text-right font-medium text-emerald-700 dark:text-emerald-400">
                      {messages.status.localReady}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {(!browserConfigured || !serviceRoleConfigured) && (
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-800/40 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {messages.overview.environmentDetails.noCredentialsNote}
            </div>
          )}
          {browserConfigured &&
            serviceRoleConfigured &&
            health?.supabase.connected &&
            (!health.supabase.schemaReady || !health.supabase.seeded) && (
              <div className="px-6 py-4 bg-amber-50/70 dark:bg-amber-950/30 border-t border-slate-200 dark:border-slate-800 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                {messages.overview.environmentDetails.migrationPendingNote}
              </div>
            )}
          </section>
        )}
      </div>
    );
  }

  if (activeTab === 'architecture') {
    return (
      <div className="space-y-6">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.architecture.title}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.architecture.subtitle}
          </p>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          {messages.architecture.runtimeNote}
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {messages.architecture.layers.map((layer) => (
              <div
                key={layer.name}
                className="p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {layer.name}
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {layer.responsibility}
                  </p>
                </div>
                <code className="text-xs font-mono text-teal-800 dark:text-teal-300 shrink-0">
                  {layer.path}
                </code>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (activeTab === 'database') {
    const query = dbSearch.trim().toLowerCase();
    const filteredTables = PHASE1_TABLES.filter(
      (row) =>
        !query ||
        row.table.toLowerCase().includes(query) ||
        row.domain.toLowerCase().includes(query) ||
        row.purpose.toLowerCase().includes(query),
    );

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {messages.database.title}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
              {messages.database.subtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyMigrationPath()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedPath ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedPath ? messages.controls.copied : messages.controls.copySql}</span>
          </button>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
          <span>{messages.database.approvalNotice}</span>
          <code className="font-mono text-teal-700 dark:text-teal-400 shrink-0">
            {messages.database.migrationFile}
          </code>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              type="search"
              value={dbSearch}
              onChange={(e) => setDbSearch(e.target.value)}
              placeholder={
                locale === 'km'
                  ? 'ស្វែងរកតារាងតាមឈ្មោះ ផ្នែក ឬគោលបំណង...'
                  : 'Filter tables by name, domain, or purpose...'
              }
              className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">{messages.database.columns.table}</th>
                  <th className="px-5 py-3">{messages.database.columns.domain}</th>
                  <th className="px-5 py-3">{messages.database.columns.purpose}</th>
                  <th className="px-5 py-3">{messages.database.columns.rls}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredTables.map((row) => (
                  <tr
                    key={row.table}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <td className="px-5 py-3 font-mono text-xs font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {row.table}
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.domain}
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-700 dark:text-slate-300">
                      {row.purpose}
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.rls}
                    </td>
                  </tr>
                ))}
                {filteredTables.length === 0 && (
                  <tr>
                    <td
                      colSpan={4}
                      className="px-5 py-8 text-center text-xs text-slate-500 dark:text-slate-400"
                    >
                      {locale === 'km'
                        ? `មិនមានតារាងត្រូវគ្នានឹង "${dbSearch}" ទេ។`
                        : `No tables matched "${dbSearch}".`}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (activeTab === 'security') {
    const sourceLabel =
      evalResult?.source === 'USER_DENY'
        ? messages.security.sourceUserDeny
        : evalResult?.source === 'USER_ALLOW'
          ? messages.security.sourceUserAllow
          : evalResult?.source === 'ROLE_ALLOW'
            ? messages.security.sourceRole
            : messages.security.sourceDefaultDeny;

    return (
      <div className="space-y-6">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.security.title}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.security.subtitle}
          </p>
        </div>

        {canEvaluateRbac && (
          <section className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {messages.security.precedenceRule}
            </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {messages.security.testUser}
              </span>
              <select
                value={evalRole}
                onChange={(e) => setEvalRole(e.target.value as DefaultRoleKey)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="admin">{locale === 'km' ? 'អ្នកគ្រប់គ្រង' : 'Admin'}</option>
                <option value="manager">{locale === 'km' ? 'ប្រធានគ្រប់គ្រង' : 'Manager'}</option>
                <option value="cashier">{locale === 'km' ? 'អ្នកគិតលុយ' : 'Cashier'}</option>
                <option value="stock_keeper">{locale === 'km' ? 'អ្នកគ្រប់គ្រងស្តុក' : 'Stock Keeper'}</option>
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {messages.security.testPermission}
              </span>
              <select
                value={evalPerm}
                onChange={(e) => setEvalPerm(e.target.value as PermissionKey)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
              >
                {PERMISSION_CATALOG.map((perm) => (
                  <option key={perm.key} value={perm.key}>
                    {perm.key} — {locale === 'km' ? perm.labelKm : perm.labelEn}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {messages.security.overrideLabel}
              </span>
              <select
                value={evalOverride}
                onChange={(e) =>
                  setEvalOverride(e.target.value as 'INHERIT' | 'ALLOW' | 'DENY')
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="INHERIT">{messages.security.overrideInherit}</option>
                <option value="ALLOW">{messages.security.overrideAllow}</option>
                <option value="DENY">{messages.security.overrideDeny}</option>
              </select>
            </label>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              {evalResult?.allowed ? (
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />
              )}
              <div>
                <p
                  className={`text-sm font-semibold ${
                    evalResult?.allowed
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-700 dark:text-red-400'
                  }`}
                >
                  {evalLoading
                    ? messages.controls.checking
                    : evalResult?.allowed
                      ? messages.security.resultAllowed
                      : messages.security.resultDenied}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">{sourceLabel}</p>
              </div>
            </div>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              POST /api/rbac/evaluate
            </span>
          </div>
          </section>
        )}

        <section className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {messages.security.adminProtectionTitle}
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            {messages.security.adminProtectionDesc}
          </p>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {messages.roadmap.title}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
          {messages.roadmap.subtitle}
        </p>
      </div>

      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3">{messages.roadmap.columns.phase}</th>
                <th className="px-5 py-3">{messages.roadmap.columns.scope}</th>
                <th className="px-5 py-3 text-right">{messages.roadmap.columns.status}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {ROADMAP_PHASES.map((item) => (
                <tr key={item.phase} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-5 py-3.5 align-top whitespace-nowrap">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      {item.phase}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{item.title}</p>
                  </td>
                  <td className="px-5 py-3.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {item.scope}
                  </td>
                  <td className="px-5 py-3.5 align-top text-right whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                        item.statusKey === 'verified'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : item.statusKey === 'inProgress'
                            ? 'text-teal-700 dark:text-teal-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {item.statusKey === 'verified' && (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      <span>{messages.roadmap.statuses[item.statusKey]}</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
