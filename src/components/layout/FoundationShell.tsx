import React, { useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Barcode,
  Bell,
  BookOpen,
  Boxes,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FileBarChart2,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Sun,
  Tags,
  Truck,
  UserCheck,
  UserCog,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { ThemeMode } from '@/src/types/domain';

export type FoundationTab =
  | 'overview'
  | 'dashboard'
  | 'reportsCenter'
  | 'notifications'
  | 'globalSearch'
  | 'systemAdmin'
  | 'posTerminal'
  | 'customers'
  | 'salesHistory'
  | 'products'
  | 'catalogMeta'
  | 'barcodes'
  | 'inventory'
  | 'stockCount'
  | 'damagedLost'
  | 'suppliers'
  | 'purchaseOrders'
  | 'receivingShipping'
  | 'paymentsCenter'
  | 'expenses'
  | 'financialLedger'
  | 'users'
  | 'roles'
  | 'sessions'
  | 'audit'
  | 'profile'
  | 'architecture'
  | 'database'
  | 'security'
  | 'roadmap';

interface FoundationShellProps {
  activeTab: FoundationTab;
  onSelectTab: (tab: FoundationTab) => void;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  children: React.ReactNode;
}

export function FoundationShell({
  activeTab,
  onSelectTab,
  theme,
  onChangeTheme,
  children,
}: FoundationShellProps) {
  const { locale, setLocale, messages } = useI18n();
  const { profile, hasPermission, signOut, updatePreferences } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleSelectLocale = (nextLocale: 'km' | 'en') => {
    setLocale(nextLocale);
    if (profile) {
      void updatePreferences({ preferredLocale: nextLocale }).catch(() => undefined);
    }
  };

  const handleSelectTheme = (nextTheme: ThemeMode) => {
    onChangeTheme(nextTheme);
    if (profile) {
      void updatePreferences({ preferredTheme: nextTheme }).catch(() => undefined);
    }
  };

  const navItems: {
    id: FoundationTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    visible: boolean;
  }[] = [
    { id: 'overview', label: messages.nav.overview, icon: LayoutDashboard, visible: true },
    { id: 'dashboard', label: messages.nav.dashboard, icon: BarChart3, visible: hasPermission('dashboard.view') },
    { id: 'reportsCenter', label: messages.nav.reportsCenter, icon: FileBarChart2, visible: hasPermission('reports.view') },
    { id: 'notifications', label: messages.nav.notifications, icon: Bell, visible: true },
    { id: 'globalSearch', label: messages.nav.globalSearch, icon: Search, visible: true },
    {
      id: 'systemAdmin',
      label: messages.nav.systemAdmin,
      icon: Settings,
      visible: hasPermission('settings.manage') || hasPermission('backups.manage'),
    },
    { id: 'posTerminal', label: messages.nav.posTerminal, icon: ShoppingCart, visible: hasPermission('pos.access') },
    { id: 'customers', label: messages.nav.customers, icon: UserCheck, visible: hasPermission('pos.access') },
    { id: 'salesHistory', label: messages.nav.salesHistory, icon: Receipt, visible: hasPermission('pos.access') },
    { id: 'products', label: messages.nav.products, icon: ShoppingBag, visible: hasPermission('products.view') },
    { id: 'catalogMeta', label: messages.nav.catalogMeta, icon: Tags, visible: hasPermission('products.view') },
    { id: 'barcodes', label: messages.nav.barcodes, icon: Barcode, visible: hasPermission('products.view') },
    { id: 'inventory', label: messages.nav.inventory, icon: Boxes, visible: hasPermission('inventory.view') },
    { id: 'stockCount', label: messages.nav.stockCount, icon: ClipboardCheck, visible: hasPermission('inventory.view') },
    { id: 'damagedLost', label: messages.nav.damagedLost, icon: AlertTriangle, visible: hasPermission('inventory.view') },
    { id: 'suppliers', label: messages.nav.suppliers, icon: Building2, visible: hasPermission('purchases.view') },
    { id: 'purchaseOrders', label: messages.nav.purchaseOrders, icon: FileSpreadsheet, visible: hasPermission('purchases.view') },
    { id: 'receivingShipping', label: messages.nav.receivingShipping, icon: Truck, visible: hasPermission('purchases.view') },
    {
      id: 'paymentsCenter',
      label: messages.nav.paymentsCenter,
      icon: Wallet,
      visible:
        hasPermission('pos.access') ||
        hasPermission('purchases.view') ||
        hasPermission('expenses.create') ||
        hasPermission('reports.view'),
    },
    {
      id: 'expenses',
      label: messages.nav.expenses,
      icon: FileCheck2,
      visible:
        hasPermission('expenses.create') ||
        hasPermission('expenses.approve') ||
        hasPermission('reports.view'),
    },
    {
      id: 'financialLedger',
      label: messages.nav.financialLedger,
      icon: BookOpen,
      visible: hasPermission('reports.view'),
    },
    { id: 'users', label: messages.nav.users, icon: Users, visible: hasPermission('users.manage') },
    { id: 'roles', label: messages.nav.roles, icon: KeyRound, visible: hasPermission('roles.manage') },
    { id: 'sessions', label: messages.nav.sessions, icon: Smartphone, visible: true },
    { id: 'audit', label: messages.nav.audit, icon: FileText, visible: hasPermission('audit.view') },
    { id: 'profile', label: messages.nav.profile, icon: UserCog, visible: true },
    { id: 'architecture', label: messages.nav.architecture, icon: Layers, visible: true },
    { id: 'database', label: messages.nav.database, icon: Database, visible: true },
    { id: 'security', label: messages.nav.security, icon: ShieldCheck, visible: true },
    { id: 'roadmap', label: messages.nav.roadmap, icon: CheckCircle2, visible: true },
  ];

  const visibleNavItems = navItems.filter((item) => item.visible);
  const activeLabel =
    visibleNavItems.find((item) => item.id === activeTab)?.label ?? messages.nav.overview;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="h-16 px-6 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
          <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            {messages.app.name}
          </span>
        </div>

        <div className="px-6 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            {messages.app.tagline}
          </p>
          <p className="mt-1 text-xs font-medium text-teal-700 dark:text-teal-400">
            {messages.app.phaseBadge}
          </p>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Main navigation">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === activeTab;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
                  isActive
                    ? 'bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          {profile && (
            <div className="min-w-0">
              <p className="text-xs font-semibold truncate">
                {locale === 'km' && profile.fullNameKm
                  ? profile.fullNameKm
                  : profile.fullNameEn}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {profile.email} · {profile.roleKey}
              </p>
            </div>
          )}
          <button
            type="button"
            onClick={() => void signOut()}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{messages.controls.signOut}</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-full bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="text-lg font-bold tracking-tight">{messages.app.name}</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const isActive = item.id === activeTab;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onSelectTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-left ${
                      isActive
                        ? 'bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => void signOut()}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{messages.controls.signOut}</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="h-16 sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400 truncate">
              <span className="font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
                {messages.app.name}
              </span>
              <span aria-hidden="true">/</span>
              <span className="truncate">{activeLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div
              className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
              role="group"
              aria-label={messages.controls.language}
            >
              <button
                type="button"
                onClick={() => handleSelectLocale('km')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  locale === 'km'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                ខ្មែរ
              </button>
              <button
                type="button"
                onClick={() => handleSelectLocale('en')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  locale === 'en'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                EN
              </button>
            </div>

            <div
              className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
              role="group"
              aria-label={messages.controls.theme}
            >
              <button
                type="button"
                onClick={() => handleSelectTheme('light')}
                title={messages.controls.light}
                aria-label={messages.controls.light}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  theme === 'light'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleSelectTheme('dark')}
                title={messages.controls.dark}
                aria-label={messages.controls.dark}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  theme === 'dark'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleSelectTheme('system')}
                title={messages.controls.system}
                aria-label={messages.controls.system}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  theme === 'system'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
