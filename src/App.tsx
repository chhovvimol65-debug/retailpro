import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { ShoppingBag } from 'lucide-react';
import { FoundationShell, type FoundationTab } from '@/src/components/layout/FoundationShell';
import { OfflineIndicator } from '@/src/components/pwa/PWAInstallUI';
import { I18nProvider, useI18n } from '@/src/i18n';
import { AuthProvider, useAuth } from '@/src/modules/auth/AuthContext';
import { AuthGateView } from '@/src/modules/auth/AuthGateView';
import type { SalesHistoryInitialView } from '@/src/modules/sales/SalesHistoryCashPanel';
import { buildRouteUrl, readRouteStateFromLocation } from '@/src/lib/routing/routes';
import type { ThemeMode } from '@/src/types/domain';

const AuditLogsPanel = lazy(() =>
  import('@/src/modules/audit/AuditLogsPanel').then((m) => ({ default: m.AuditLogsPanel })),
);
const ProfileSecurityPanel = lazy(() =>
  import('@/src/modules/auth/ProfileSecurityPanel').then((m) => ({
    default: m.ProfileSecurityPanel,
  })),
);
const SessionsPanel = lazy(() =>
  import('@/src/modules/auth/SessionsPanel').then((m) => ({ default: m.SessionsPanel })),
);
const BarcodeDesignerPanel = lazy(() =>
  import('@/src/modules/catalog/BarcodeDesignerPanel').then((m) => ({
    default: m.BarcodeDesignerPanel,
  })),
);
const CatalogMetaPanel = lazy(() =>
  import('@/src/modules/catalog/CatalogMetaPanel').then((m) => ({ default: m.CatalogMetaPanel })),
);
const ProductsPanel = lazy(() =>
  import('@/src/modules/catalog/ProductsPanel').then((m) => ({ default: m.ProductsPanel })),
);
const DamagedLostPanel = lazy(() =>
  import('@/src/modules/inventory/DamagedLostPanel').then((m) => ({
    default: m.DamagedLostPanel,
  })),
);
const InventoryPanel = lazy(() =>
  import('@/src/modules/inventory/InventoryPanel').then((m) => ({ default: m.InventoryPanel })),
);
const StockCountPanel = lazy(() =>
  import('@/src/modules/inventory/StockCountPanel').then((m) => ({ default: m.StockCountPanel })),
);
const ExpensesPanel = lazy(() =>
  import('@/src/modules/finance/ExpensesPanel').then((m) => ({ default: m.ExpensesPanel })),
);
const FinancialLedgerPanel = lazy(() =>
  import('@/src/modules/finance/FinancialLedgerPanel').then((m) => ({
    default: m.FinancialLedgerPanel,
  })),
);
const PaymentsCenterPanel = lazy(() =>
  import('@/src/modules/finance/PaymentsCenterPanel').then((m) => ({
    default: m.PaymentsCenterPanel,
  })),
);
const RolesPanel = lazy(() =>
  import('@/src/modules/permissions/RolesPanel').then((m) => ({ default: m.RolesPanel })),
);
const PurchaseOrdersPanel = lazy(() =>
  import('@/src/modules/purchasing/PurchaseOrdersPanel').then((m) => ({
    default: m.PurchaseOrdersPanel,
  })),
);
const ReceivingShippingPanel = lazy(() =>
  import('@/src/modules/purchasing/ReceivingShippingPanel').then((m) => ({
    default: m.ReceivingShippingPanel,
  })),
);
const SuppliersPanel = lazy(() =>
  import('@/src/modules/purchasing/SuppliersPanel').then((m) => ({ default: m.SuppliersPanel })),
);
const CustomersPanel = lazy(() =>
  import('@/src/modules/sales/CustomersPanel').then((m) => ({ default: m.CustomersPanel })),
);
const PosTerminalPanel = lazy(() =>
  import('@/src/modules/sales/PosTerminalPanel').then((m) => ({ default: m.PosTerminalPanel })),
);
const SalesHistoryCashPanel = lazy(() =>
  import('@/src/modules/sales/SalesHistoryCashPanel').then((m) => ({
    default: m.SalesHistoryCashPanel,
  })),
);
import type { AnalyticsSubTab } from '@/src/modules/reports/AnalyticsReportsWorkspace';

const AnalyticsReportsWorkspace = lazy(() =>
  import('@/src/modules/reports/AnalyticsReportsWorkspace').then((m) => ({
    default: m.AnalyticsReportsWorkspace,
  })),
);
const NotificationsPanel = lazy(() =>
  import('@/src/modules/admin/NotificationsPanel').then((m) => ({
    default: m.NotificationsPanel,
  })),
);
const GlobalSearchPanel = lazy(() =>
  import('@/src/modules/admin/GlobalSearchPanel').then((m) => ({
    default: m.GlobalSearchPanel,
  })),
);
const SystemAdminPanel = lazy(() =>
  import('@/src/modules/admin/SystemAdminPanel').then((m) => ({ default: m.SystemAdminPanel })),
);
const Phase1Workspace = lazy(() =>
  import('@/src/modules/settings/Phase1Workspace').then((m) => ({ default: m.Phase1Workspace })),
);
const UsersPanel = lazy(() =>
  import('@/src/modules/users/UsersPanel').then((m) => ({ default: m.UsersPanel })),
);

function PanelLoadingFallback({ label }: { label: string }) {
  return (
    <div className="min-h-[260px] flex items-center justify-center p-6">
      <div className="flex items-center gap-2.5 text-sm font-medium text-slate-600 dark:text-slate-300">
        <span
          className="w-4 h-4 rounded-full border-2 border-teal-700/25 border-t-teal-700 dark:border-teal-400/25 dark:border-t-teal-400 animate-spin"
          aria-hidden="true"
        />
        <span>{label}</span>
      </div>
    </div>
  );
}

function detectInitialAnalyticsSubTab(pathname: string, search: string): AnalyticsSubTab {
  const lowerPath = pathname.toLowerCase();
  if (
    lowerPath.startsWith('/admin/reports') ||
    lowerPath === '/reports' ||
    lowerPath === '/reports/'
  ) {
    return 'reports';
  }
  const params = new URLSearchParams(search);
  if (params.get('tab') === 'reportsCenter') {
    return 'reports';
  }
  return 'overview';
}

function readInitialRouteState() {
  if (typeof window === 'undefined') {
    return {
      tab: 'overview' as FoundationTab,
      standalonePos: false,
      hadLegacyQuery: false,
      analyticsSubTab: 'overview' as AnalyticsSubTab,
    };
  }
  const base = readRouteStateFromLocation(window.location.pathname, window.location.search);
  return {
    ...base,
    analyticsSubTab: detectInitialAnalyticsSubTab(window.location.pathname, window.location.search),
  };
}

function RetailProRouter({
  theme,
  onChangeTheme,
}: {
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
}) {
  const { locale, setLocale, messages } = useI18n();
  const { loading, profile, hasPermission, isPasswordRecovery } = useAuth();
  const initialRoute = useRef(readInitialRouteState());
  const [activeTab, setActiveTab] = useState<FoundationTab>(initialRoute.current.tab);
  const [analyticsSubTab, setAnalyticsSubTab] = useState<AnalyticsSubTab>(
    initialRoute.current.analyticsSubTab,
  );
  const [standalonePos, setStandalonePos] = useState<boolean>(
    initialRoute.current.standalonePos,
  );
  const [salesHistoryInitialView, setSalesHistoryInitialView] =
    useState<SalesHistoryInitialView | null>(null);
  const hydratedProfileIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!profile) {
      hydratedProfileIdRef.current = null;
      return;
    }
    if (hydratedProfileIdRef.current !== profile.id) {
      hydratedProfileIdRef.current = profile.id;
      setLocale(profile.preferredLocale);
      onChangeTheme(profile.preferredTheme);
      if (standalonePos && !hasPermission('pos.access')) {
        setStandalonePos(false);
        setActiveTab('overview');
        if (typeof window !== 'undefined') {
          window.history.replaceState({}, '', '/');
        }
      } else if (initialRoute.current.hadLegacyQuery && typeof window !== 'undefined') {
        initialRoute.current.hadLegacyQuery = false;
        const canonicalUrl = buildRouteUrl(activeTab, {
          standalone: standalonePos,
          currentSearch: window.location.search,
          currentHash: window.location.hash,
        });
        window.history.replaceState({ tab: activeTab, standalonePos }, '', canonicalUrl);
      }
    }
  }, [activeTab, hasPermission, onChangeTheme, profile, setLocale, standalonePos]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const nextRoute = readRouteStateFromLocation(
        window.location.pathname,
        window.location.search,
      );
      if (nextRoute.standalonePos && profile && !hasPermission('pos.access')) {
        setStandalonePos(false);
        setActiveTab('overview');
        window.history.replaceState({}, '', '/');
        return;
      }
      setActiveTab(nextRoute.tab);
      setAnalyticsSubTab(
        detectInitialAnalyticsSubTab(window.location.pathname, window.location.search),
      );
      setStandalonePos(nextRoute.standalonePos);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [hasPermission, profile]);

  const navigateTab = (
    tab: FoundationTab,
    options?: { standalone?: boolean; replace?: boolean },
  ) => {
    const nextStandalone = Boolean(options?.standalone && tab === 'posTerminal');
    setActiveTab(tab);
    setStandalonePos(nextStandalone);
    if (typeof window !== 'undefined') {
      const nextUrl = buildRouteUrl(tab, {
        standalone: nextStandalone,
        currentSearch: window.location.search,
        currentHash: window.location.hash,
      });
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentUrl) {
        if (options?.replace) {
          window.history.replaceState({ tab, standalonePos: nextStandalone }, '', nextUrl);
        } else {
          window.history.pushState({ tab, standalonePos: nextStandalone }, '', nextUrl);
        }
      }
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center p-6 text-slate-900 dark:text-slate-100">
        <div className="flex flex-col items-center gap-4">
          <div className="w-11 h-11 rounded-xl bg-teal-700 text-white flex items-center justify-center shadow-sm">
            <ShoppingBag className="w-5 h-5" />
          </div>
          <div className="flex items-center gap-2.5 text-sm font-medium text-slate-600 dark:text-slate-300">
            <span
              className="w-4 h-4 rounded-full border-2 border-teal-700/25 border-t-teal-700 dark:border-teal-400/25 dark:border-t-teal-400 animate-spin"
              aria-hidden="true"
            />
            <span>
              {locale === 'km'
                ? `កំពុងបើកដំណើរការ ${messages.app.name}...`
                : `Loading ${messages.app.name}...`}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (!profile || isPasswordRecovery) {
    return <AuthGateView theme={theme} onChangeTheme={onChangeTheme} />;
  }

  if (standalonePos && activeTab === 'posTerminal') {
    return (
      <div className="min-h-screen lg:h-screen lg:overflow-hidden flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
        <Suspense
          fallback={
            <PanelLoadingFallback label={locale === 'km' ? 'កំពុងផ្ទុក...' : 'Loading...'} />
          }
        >
          <PosTerminalPanel
            standalone
            theme={theme}
            onChangeTheme={onChangeTheme}
            onExitStandalone={() => navigateTab('overview')}
            onOpenSalesHistory={() => navigateTab('salesHistory')}
          />
        </Suspense>
      </div>
    );
  }

  return (
    <FoundationShell
      activeTab={activeTab}
      onSelectTab={(tab) => navigateTab(tab)}
      theme={theme}
      onChangeTheme={onChangeTheme}
    >
      <Suspense
        fallback={
          <PanelLoadingFallback label={locale === 'km' ? 'កំពុងផ្ទុក...' : 'Loading...'} />
        }
      >
        {activeTab === 'analyticsReports' ? (
          <AnalyticsReportsWorkspace
            initialSubTab={analyticsSubTab}
            onOpenSalesCourier={(target) => {
              setSalesHistoryInitialView({
                subTab:
                  target.tab === 'courierTracking' || target.tab === 'codStuck'
                    ? 'courierTracking'
                    : 'invoices',
                invoiceFilter: 'ALL',
                codParcelFilter: target.tab === 'codStuck' ? 'OVERDUE' : undefined,
                nonce: Date.now(),
              });
              navigateTab('salesHistory');
            }}
          />
        ) : activeTab === 'notifications' ? (
          <NotificationsPanel />
        ) : activeTab === 'globalSearch' ? (
          <GlobalSearchPanel />
        ) : activeTab === 'systemAdmin' ? (
          <SystemAdminPanel />
        ) : activeTab === 'posTerminal' ? (
          <PosTerminalPanel
            theme={theme}
            onChangeTheme={onChangeTheme}
            onOpenSalesHistory={() => navigateTab('salesHistory')}
          />
        ) : activeTab === 'customers' ? (
          <CustomersPanel />
        ) : activeTab === 'salesHistory' ? (
          <SalesHistoryCashPanel initialView={salesHistoryInitialView} />
        ) : activeTab === 'products' ? (
          <ProductsPanel />
        ) : activeTab === 'catalogMeta' ? (
          <CatalogMetaPanel />
        ) : activeTab === 'barcodes' ? (
          <BarcodeDesignerPanel />
        ) : activeTab === 'inventory' ? (
          <InventoryPanel />
        ) : activeTab === 'stockCount' ? (
          <StockCountPanel />
        ) : activeTab === 'damagedLost' ? (
          <DamagedLostPanel />
        ) : activeTab === 'suppliers' ? (
          <SuppliersPanel />
        ) : activeTab === 'purchaseOrders' ? (
          <PurchaseOrdersPanel />
        ) : activeTab === 'receivingShipping' ? (
          <ReceivingShippingPanel />
        ) : activeTab === 'paymentsCenter' ? (
          <PaymentsCenterPanel />
        ) : activeTab === 'expenses' ? (
          <ExpensesPanel />
        ) : activeTab === 'financialLedger' ? (
          <FinancialLedgerPanel />
        ) : activeTab === 'users' ? (
          <UsersPanel />
        ) : activeTab === 'roles' ? (
          <RolesPanel />
        ) : activeTab === 'sessions' ? (
          <SessionsPanel />
        ) : activeTab === 'audit' ? (
          <AuditLogsPanel />
        ) : activeTab === 'profile' ? (
          <ProfileSecurityPanel />
        ) : (
          <Phase1Workspace activeTab={activeTab} />
        )}
      </Suspense>
    </FoundationShell>
  );
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>('system');

  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const applyTheme = () => {
      const shouldUseDark =
        theme === 'dark' || (theme === 'system' && media.matches);
      root.classList.toggle('dark', shouldUseDark);
    };

    applyTheme();
    media.addEventListener('change', applyTheme);
    return () => media.removeEventListener('change', applyTheme);
  }, [theme]);

  return (
    <I18nProvider initialLocale="km">
      <AuthProvider>
        <RetailProRouter theme={theme} onChangeTheme={setTheme} />
      </AuthProvider>
      <OfflineIndicator />
    </I18nProvider>
  );
}
