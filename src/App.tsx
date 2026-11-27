import { useEffect, useRef, useState } from 'react';
import { ShoppingBag } from 'lucide-react';
import { FoundationShell, type FoundationTab } from '@/src/components/layout/FoundationShell';
import { I18nProvider, useI18n } from '@/src/i18n';
import { AuditLogsPanel } from '@/src/modules/audit/AuditLogsPanel';
import { AuthProvider, useAuth } from '@/src/modules/auth/AuthContext';
import { AuthGateView } from '@/src/modules/auth/AuthGateView';
import { ProfileSecurityPanel } from '@/src/modules/auth/ProfileSecurityPanel';
import { SessionsPanel } from '@/src/modules/auth/SessionsPanel';
import { BarcodeDesignerPanel } from '@/src/modules/catalog/BarcodeDesignerPanel';
import { CatalogMetaPanel } from '@/src/modules/catalog/CatalogMetaPanel';
import { ProductsPanel } from '@/src/modules/catalog/ProductsPanel';
import { DamagedLostPanel } from '@/src/modules/inventory/DamagedLostPanel';
import { InventoryPanel } from '@/src/modules/inventory/InventoryPanel';
import { StockCountPanel } from '@/src/modules/inventory/StockCountPanel';
import { ExpensesPanel } from '@/src/modules/finance/ExpensesPanel';
import { FinancialLedgerPanel } from '@/src/modules/finance/FinancialLedgerPanel';
import { PaymentsCenterPanel } from '@/src/modules/finance/PaymentsCenterPanel';
import { RolesPanel } from '@/src/modules/permissions/RolesPanel';
import { PurchaseOrdersPanel } from '@/src/modules/purchasing/PurchaseOrdersPanel';
import { ReceivingShippingPanel } from '@/src/modules/purchasing/ReceivingShippingPanel';
import { SuppliersPanel } from '@/src/modules/purchasing/SuppliersPanel';
import { CustomersPanel } from '@/src/modules/sales/CustomersPanel';
import { PosTerminalPanel } from '@/src/modules/sales/PosTerminalPanel';
import { SalesHistoryCashPanel } from '@/src/modules/sales/SalesHistoryCashPanel';
import { DashboardPanel } from '@/src/modules/reports/DashboardPanel';
import { ReportsCenterPanel } from '@/src/modules/reports/ReportsCenterPanel';
import { NotificationsPanel } from '@/src/modules/admin/NotificationsPanel';
import { GlobalSearchPanel } from '@/src/modules/admin/GlobalSearchPanel';
import { SystemAdminPanel } from '@/src/modules/admin/SystemAdminPanel';
import { Phase1Workspace } from '@/src/modules/settings/Phase1Workspace';
import { UsersPanel } from '@/src/modules/users/UsersPanel';
import type { ThemeMode } from '@/src/types/domain';

function RetailProRouter({
  theme,
  onChangeTheme,
}: {
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
}) {
  const { locale, setLocale, messages } = useI18n();
  const { loading, profile, isPasswordRecovery } = useAuth();
  const [activeTab, setActiveTab] = useState<FoundationTab>('overview');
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
    }
  }, [onChangeTheme, profile, setLocale]);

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

  return (
    <FoundationShell
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      theme={theme}
      onChangeTheme={onChangeTheme}
    >
      {activeTab === 'dashboard' ? (
        <DashboardPanel />
      ) : activeTab === 'reportsCenter' ? (
        <ReportsCenterPanel />
      ) : activeTab === 'notifications' ? (
        <NotificationsPanel />
      ) : activeTab === 'globalSearch' ? (
        <GlobalSearchPanel />
      ) : activeTab === 'systemAdmin' ? (
        <SystemAdminPanel />
      ) : activeTab === 'posTerminal' ? (
        <PosTerminalPanel />
      ) : activeTab === 'customers' ? (
        <CustomersPanel />
      ) : activeTab === 'salesHistory' ? (
        <SalesHistoryCashPanel />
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
    </I18nProvider>
  );
}
