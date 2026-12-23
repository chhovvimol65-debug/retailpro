import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  Boxes,
  ChevronRight,
  FileBarChart2,
  LayoutGrid,
  LogOut,
  Monitor,
  Moon,
  Receipt,
  Search,
  ShoppingCart,
  Sun,
  UserCog,
  X,
} from 'lucide-react';
import type { FoundationTab, NavCategoryTone, NavGroup, NavItem } from '@/src/components/layout/navigationCatalog';
import { PWAInstallBanner, PWAInstallButton } from '@/src/components/pwa/PWAInstallUI';
import { useI18n } from '@/src/i18n';
import type { AuthUserProfile, Locale, PermissionKey, ThemeMode } from '@/src/types/domain';

const SQUIRCLE_TONE_CLASSES: Record<NavCategoryTone, string> = {
  teal: 'bg-teal-50 text-teal-700 border-teal-200/70 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800/70',
  indigo:
    'bg-indigo-50 text-indigo-700 border-indigo-200/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800/70',
  amber:
    'bg-amber-50 text-amber-700 border-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70',
  sky: 'bg-sky-50 text-sky-700 border-sky-200/70 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/70',
  emerald:
    'bg-emerald-50 text-emerald-700 border-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70',
  slate:
    'bg-slate-100 text-slate-700 border-slate-200/80 dark:bg-slate-800/80 dark:text-slate-200 dark:border-slate-700/80',
};

const MOBILE_GROUP_ORDER = ['sales', 'inventory', 'finance', 'overview', 'admin'];

export function MobileTopAppBar({
  appName,
  activeLabel,
  isLauncherOpen,
  userInitials,
  onOpenLauncher,
  onOpenSearch,
  onOpenAccountSheet,
}: {
  appName: string;
  activeLabel: string;
  isLauncherOpen: boolean;
  userInitials: string;
  onOpenLauncher: () => void;
  onOpenSearch: () => void;
  onOpenAccountSheet: () => void;
}) {
  const { locale } = useI18n();

  return (
    <header className="lg:hidden h-14 sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80 px-3 flex items-center justify-between gap-2">
      {isLauncherOpen ? (
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/pwa-192x192.png"
            alt={appName}
            className="w-8 h-8 rounded-xl border border-teal-700/20 dark:border-teal-500/30 shrink-0 shadow-xs"
          />
          <span className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
            {appName}
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={onOpenLauncher}
            aria-label={locale === 'km' ? 'ត្រឡប់ទៅផ្ទាំងកម្មវិធី' : 'Back to Apps'}
            className="min-w-[44px] min-h-[44px] -ml-1.5 inline-flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-95 transition cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            {activeLabel}
          </span>
        </div>
      )}

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label={locale === 'km' ? 'ស្វែងរក' : 'Search'}
          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-95 transition cursor-pointer"
        >
          <Search className="w-4.5 h-4.5" />
        </button>

        <button
          type="button"
          onClick={onOpenAccountSheet}
          aria-label={locale === 'km' ? 'គណនី និងការកំណត់' : 'Account & Settings'}
          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-95 transition cursor-pointer"
        >
          <span className="w-8 h-8 rounded-full bg-teal-700/12 dark:bg-teal-500/20 border border-teal-700/25 dark:border-teal-400/30 text-teal-800 dark:text-teal-300 text-xs font-bold inline-flex items-center justify-center">
            {userInitials}
          </span>
        </button>
      </div>
    </header>
  );
}

export function MobileAppLauncher({
  groups,
  activeTab,
  profile,
  onSelectApp,
}: {
  groups: NavGroup[];
  activeTab: FoundationTab;
  profile: AuthUserProfile | null;
  onSelectApp: (tab: FoundationTab) => void;
}) {
  const { locale } = useI18n();
  const [query, setQuery] = useState('');

  const orderedGroups = useMemo(() => {
    const sorted = [...groups].sort((a, b) => {
      const idxA = MOBILE_GROUP_ORDER.indexOf(a.id);
      const idxB = MOBILE_GROUP_ORDER.indexOf(b.id);
      return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
    });

    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return sorted;

    return sorted
      .map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            item.label.toLowerCase().includes(trimmed) ||
            item.shortLabelKm.toLowerCase().includes(trimmed) ||
            item.shortLabelEn.toLowerCase().includes(trimmed) ||
            item.id.toLowerCase().includes(trimmed),
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, query]);

  const displayName = profile
    ? locale === 'km' && profile.fullNameKm
      ? profile.fullNameKm
      : profile.fullNameEn
    : '';

  return (
    <div className="lg:hidden space-y-5 pb-4">
      <div className="space-y-1">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {locale === 'km'
            ? displayName
              ? `សួស្តី, ${displayName}`
              : 'កម្មវិធី RetailPro'
            : displayName
              ? `Hello, ${displayName}`
              : 'RetailPro Apps'}
        </h1>
        {profile && (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            @{profile.username} <span aria-hidden="true">·</span> {profile.roleKey}
          </p>
        )}
      </div>

      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={
            locale === 'km'
              ? 'ស្វែងរកមុខងារ (ឧ. បញ្ជរលក់, COD, ស្តុក)...'
              : 'Search modules (e.g. POS, COD, Inventory)...'
          }
          className="w-full h-11 pl-10 pr-10 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-700/25 focus:border-teal-700 dark:focus:border-teal-500"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label={locale === 'km' ? 'សម្អាតការស្វែងរក' : 'Clear search'}
            className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <PWAInstallBanner />

      {orderedGroups.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-2">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {locale === 'km'
              ? 'រកមិនឃើញមុខងារដែលត្រូវនឹងពាក្យស្វែងរកនេះទេ'
              : 'No matching app modules found'}
          </p>
          <button
            type="button"
            onClick={() => setQuery('')}
            className="min-h-[40px] px-4 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            {locale === 'km' ? 'បង្ហាញកម្មវិធីទាំងអស់' : 'Show all apps'}
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {orderedGroups.map((group) => (
            <section key={group.id} className="space-y-2.5">
              <h2 className="px-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
                {locale === 'km' ? group.titleKm : group.titleEn}
              </h2>
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
                {group.items.map((item: NavItem) => {
                  const Icon = item.icon;
                  const isActive = item.id === activeTab;
                  const iconLabel = locale === 'km' ? item.shortLabelKm : item.shortLabelEn;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectApp(item.id)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`min-h-[96px] rounded-2xl p-2.5 flex flex-col items-center justify-start gap-2 transition duration-150 active:scale-95 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
                        isActive
                          ? 'bg-white dark:bg-slate-900 border border-teal-600/35 dark:border-teal-400/40 shadow-xs'
                          : 'bg-white/85 dark:bg-slate-900/75 border border-slate-200/75 dark:border-slate-800/80 hover:bg-white dark:hover:bg-slate-900'
                      }`}
                    >
                      <span
                        className={`w-12 h-12 rounded-2xl border flex items-center justify-center shrink-0 transition-transform ${
                          item.featured
                            ? 'bg-gradient-to-br from-teal-600 to-teal-800 text-white border-teal-700 shadow-xs'
                            : SQUIRCLE_TONE_CLASSES[item.tone]
                        }`}
                      >
                        <Icon className="w-5.5 h-5.5" />
                      </span>
                      <span className="text-[11.5px] font-medium leading-tight text-center text-slate-700 dark:text-slate-200 line-clamp-2">
                        {iconLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

interface BottomNavDestination {
  key: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  onClick: () => void;
}

export function MobileBottomNav({
  activeTab,
  isLauncherOpen,
  isAccountSheetOpen,
  hasPermission,
  onOpenLauncher,
  onSelectTab,
  onOpenAccountSheet,
}: {
  activeTab: FoundationTab;
  isLauncherOpen: boolean;
  isAccountSheetOpen: boolean;
  hasPermission: (permission: PermissionKey) => boolean;
  onOpenLauncher: () => void;
  onSelectTab: (tab: FoundationTab) => void;
  onOpenAccountSheet: () => void;
}) {
  const { locale } = useI18n();

  const destinations: BottomNavDestination[] = [
    {
      key: 'apps',
      label: locale === 'km' ? 'កម្មវិធី' : 'Apps',
      icon: LayoutGrid,
      active: isLauncherOpen && !isAccountSheetOpen,
      onClick: onOpenLauncher,
    },
  ];

  if (hasPermission('pos.access')) {
    destinations.push({
      key: 'posTerminal',
      label: locale === 'km' ? 'បញ្ជរលក់' : 'POS',
      icon: ShoppingCart,
      active: !isLauncherOpen && !isAccountSheetOpen && activeTab === 'posTerminal',
      onClick: () => onSelectTab('posTerminal'),
    });
    destinations.push({
      key: 'salesHistory',
      label: locale === 'km' ? 'វិក្កយបត្រ' : 'Sales',
      icon: Receipt,
      active: !isLauncherOpen && !isAccountSheetOpen && activeTab === 'salesHistory',
      onClick: () => onSelectTab('salesHistory'),
    });
  }

  if (hasPermission('inventory.view')) {
    destinations.push({
      key: 'inventory',
      label: locale === 'km' ? 'ស្តុក' : 'Stock',
      icon: Boxes,
      active: !isLauncherOpen && !isAccountSheetOpen && activeTab === 'inventory',
      onClick: () => onSelectTab('inventory'),
    });
  } else if (hasPermission('reports.view')) {
    destinations.push({
      key: 'reportsCenter',
      label: locale === 'km' ? 'របាយការណ៍' : 'Reports',
      icon: FileBarChart2,
      active: !isLauncherOpen && !isAccountSheetOpen && activeTab === 'reportsCenter',
      onClick: () => onSelectTab('reportsCenter'),
    });
  } else if (hasPermission('dashboard.view')) {
    destinations.push({
      key: 'dashboard',
      label: locale === 'km' ? 'ផ្ទាំងវិភាគ' : 'Stats',
      icon: BarChart3,
      active: !isLauncherOpen && !isAccountSheetOpen && activeTab === 'dashboard',
      onClick: () => onSelectTab('dashboard'),
    });
  }

  destinations.push({
    key: 'account',
    label: locale === 'km' ? 'គណនី' : 'Account',
    icon: UserCog,
    active: isAccountSheetOpen,
    onClick: onOpenAccountSheet,
  });

  return (
    <nav
      aria-label={locale === 'km' ? 'របារមុខងារទូរស័ព្ទ' : 'Mobile bottom navigation'}
      className="lg:hidden mobile-bottom-nav fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200/80 dark:border-slate-800/80 pb-safe"
    >
      <div className="grid grid-flow-col auto-cols-fr items-center h-14 px-1">
        {destinations.map((dest) => {
          const Icon = dest.icon;
          return (
            <button
              key={dest.key}
              type="button"
              onClick={dest.onClick}
              aria-current={dest.active ? 'page' : undefined}
              className={`relative min-h-[44px] h-full flex flex-col items-center justify-center gap-0.5 px-1 transition-colors cursor-pointer active:scale-95 ${
                dest.active
                  ? 'text-teal-700 dark:text-teal-400'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {dest.active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 w-6 h-0.5 rounded-full bg-teal-700 dark:bg-teal-400"
                />
              )}
              <Icon className="w-5 h-5 shrink-0" />
              <span className="text-[10px] font-semibold tracking-tight whitespace-nowrap truncate max-w-full">
                {dest.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

export function MobileAccountSheet({
  open,
  profile,
  userInitials,
  locale,
  theme,
  onClose,
  onSelectLocale,
  onSelectTheme,
  onOpenProfile,
  onSignOut,
}: {
  open: boolean;
  profile: AuthUserProfile | null;
  userInitials: string;
  locale: Locale;
  theme: ThemeMode;
  onClose: () => void;
  onSelectLocale: (nextLocale: Locale) => void;
  onSelectTheme: (nextTheme: ThemeMode) => void;
  onOpenProfile: () => void;
  onSignOut: () => void;
}) {
  const { messages } = useI18n();
  if (!open) return null;

  return (
    <div
      className="lg:hidden fixed inset-0 z-50 flex items-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mobile-account-sheet-title"
    >
      <div
        className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative w-full rounded-t-3xl bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shadow-2xl px-5 pt-3 pb-7 pb-safe max-h-[85vh] overflow-y-auto space-y-5 z-10">
        <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto" />

        <div className="flex items-center justify-between gap-3">
          {profile ? (
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-teal-700/12 dark:bg-teal-500/20 border border-teal-700/25 dark:border-teal-400/30 text-teal-800 dark:text-teal-300 text-sm font-bold flex items-center justify-center shrink-0">
                {userInitials}
              </div>
              <div className="min-w-0">
                <p
                  id="mobile-account-sheet-title"
                  className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate"
                >
                  {locale === 'km' && profile.fullNameKm
                    ? profile.fullNameKm
                    : profile.fullNameEn}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  @{profile.username} <span aria-hidden="true">·</span> {profile.roleKey}
                </p>
              </div>
            </div>
          ) : (
            <h2
              id="mobile-account-sheet-title"
              className="text-base font-bold text-slate-900 dark:text-slate-100"
            >
              {messages.app.name}
            </h2>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label={locale === 'km' ? 'បិទ' : 'Close'}
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            onOpenProfile();
            onClose();
          }}
          className="w-full min-h-[48px] px-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 flex items-center justify-between gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          <span className="flex items-center gap-2.5">
            <UserCog className="w-4.5 h-4.5 text-teal-700 dark:text-teal-400" />
            <span>{messages.nav.profile}</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {messages.controls.language}
            </p>
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => onSelectLocale('km')}
                className={`min-h-[44px] rounded-lg text-xs font-semibold transition cursor-pointer ${
                  locale === 'km'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                ភាសាខ្មែរ (ខ្មែរ)
              </button>
              <button
                type="button"
                onClick={() => onSelectLocale('en')}
                className={`min-h-[44px] rounded-lg text-xs font-semibold transition cursor-pointer ${
                  locale === 'en'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                English (EN)
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {messages.controls.theme}
            </p>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => onSelectTheme('light')}
                className={`min-h-[44px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  theme === 'light'
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                <span>{messages.controls.light}</span>
              </button>
              <button
                type="button"
                onClick={() => onSelectTheme('dark')}
                className={`min-h-[44px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  theme === 'dark'
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                <span>{messages.controls.dark}</span>
              </button>
              <button
                type="button"
                onClick={() => onSelectTheme('system')}
                className={`min-h-[44px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  theme === 'system'
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>{messages.controls.system}</span>
              </button>
            </div>
          </div>
        </div>

        <PWAInstallButton fullWidth />

        <button
          type="button"
          onClick={() => {
            onClose();
            onSignOut();
          }}
          className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          <span>{messages.controls.signOut}</span>
        </button>
      </div>
    </div>
  );
}
