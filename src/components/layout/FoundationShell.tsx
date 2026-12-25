import React, { useMemo, useState } from 'react';
import { LogOut, Monitor, Moon, ShoppingBag, Sun } from 'lucide-react';
import {
  MobileAccountSheet,
  MobileAppLauncher,
  MobileBottomNav,
  MobileTopAppBar,
} from '@/src/components/layout/MobileAppShell';
import {
  buildNavigationGroups,
  type FoundationTab,
  type NavGroup,
} from '@/src/components/layout/navigationCatalog';
import { useI18n } from '@/src/i18n';
import { STANDALONE_POS_PATH } from '@/src/lib/routing/routes';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { ThemeMode } from '@/src/types/domain';

export type { FoundationTab };

interface FoundationShellProps {
  activeTab: FoundationTab;
  onSelectTab: (tab: FoundationTab) => void;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  children: React.ReactNode;
}

const DESKTOP_GROUP_ORDER = ['overview', 'sales', 'inventory', 'finance', 'admin'];

function getUserInitials(nameEn?: string | null, email?: string | null): string {
  const source = (nameEn ?? '').trim();
  if (source.length > 0) {
    const parts = source.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
    }
    return source.slice(0, 2).toUpperCase();
  }
  return (email ?? 'RP').slice(0, 2).toUpperCase();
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
  const [mobileLauncherOpen, setMobileLauncherOpen] = useState<boolean>(
    () => activeTab === 'overview',
  );
  const [mobileAccountSheetOpen, setMobileAccountSheetOpen] = useState(false);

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

  const navGroups: NavGroup[] = useMemo(
    () => buildNavigationGroups(messages, hasPermission),
    [hasPermission, messages],
  );

  const visibleGroups = useMemo(
    () =>
      navGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => item.visible),
        }))
        .filter((group) => group.items.length > 0),
    [navGroups],
  );

  const desktopOrderedGroups = useMemo(
    () =>
      [...visibleGroups].sort((a, b) => {
        const idxA = DESKTOP_GROUP_ORDER.indexOf(a.id);
        const idxB = DESKTOP_GROUP_ORDER.indexOf(b.id);
        return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
      }),
    [visibleGroups],
  );

  const activeLabel = useMemo(() => {
    for (const group of visibleGroups) {
      const match = group.items.find((item) => item.id === activeTab);
      if (match) return match.label;
    }
    return messages.nav.overview;
  }, [activeTab, messages.nav.overview, visibleGroups]);

  const userInitials = getUserInitials(profile?.fullNameEn, profile?.username ?? profile?.email);

  const handleSelectMobileTab = (tab: FoundationTab) => {
    onSelectTab(tab);
    setMobileLauncherOpen(false);
    setMobileAccountSheetOpen(false);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0 });
    }
  };

  const handleOpenMobileLauncher = () => {
    setMobileLauncherOpen(true);
    setMobileAccountSheetOpen(false);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0 });
    }
  };

  const renderDesktopNavGroups = () => (
    <nav className="flex-1 px-3 py-4 space-y-5 overflow-y-auto" aria-label="Main navigation">
      {desktopOrderedGroups.map((group, groupIdx) => (
        <div
          key={group.id}
          className={
            groupIdx > 0
              ? 'pt-4 border-t border-slate-200/80 dark:border-slate-800/80 space-y-1'
              : 'space-y-1'
          }
        >
          <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
            {locale === 'km' ? group.titleKm : group.titleEn}
          </p>
          {group.items.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === activeTab;
            if (item.id === 'posTerminal') {
              return (
                <a
                  key={item.id}
                  href={STANDALONE_POS_PATH}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-current={isActive ? 'page' : undefined}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
                    isActive
                      ? 'bg-teal-50 text-teal-800 border border-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800/70'
                      : 'border border-transparent text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isActive
                          ? 'text-teal-700 dark:text-teal-400'
                          : 'text-slate-400 dark:text-slate-500'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="text-[10px] font-semibold text-teal-700/80 dark:text-teal-300/80 shrink-0">
                    ↗
                  </span>
                </a>
              );
            }
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
                  isActive
                    ? 'bg-teal-50 text-teal-800 border border-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800/70'
                    : 'border border-transparent text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive
                      ? 'text-teal-700 dark:text-teal-400'
                      : 'text-slate-400 dark:text-slate-500'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );

  const renderSidebarFooter = () => (
    <div className="p-3.5 border-t border-slate-200 dark:border-slate-800 space-y-3 bg-slate-50/60 dark:bg-slate-900/60">
      {profile && (
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-teal-700/10 dark:bg-teal-500/15 border border-teal-700/20 dark:border-teal-400/20 text-teal-800 dark:text-teal-300 text-xs font-bold flex items-center justify-center shrink-0">
            {userInitials}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
              {locale === 'km' && profile.fullNameKm
                ? profile.fullNameKm
                : profile.fullNameEn}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              @{profile.username} · {profile.roleKey}
            </p>
          </div>
        </div>
      )}
      <button
        type="button"
        onClick={() => void signOut()}
        className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
      >
        <LogOut className="w-3.5 h-3.5" />
        <span>{messages.controls.signOut}</span>
      </button>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 flex">
      {/* Desktop Sidebar (Unchanged on lg and wider) */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="h-16 px-4 flex items-center gap-2.5 border-b border-slate-200 dark:border-slate-800">
          <div className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0">
            <ShoppingBag className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 leading-none whitespace-nowrap">
              {messages.app.name}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {messages.app.tagline}
            </p>
          </div>
        </div>

        {renderDesktopNavGroups()}
        {renderSidebarFooter()}
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Mobile-Only Compact App Top Bar */}
        <MobileTopAppBar
          appName={messages.app.name}
          activeLabel={activeLabel}
          isLauncherOpen={mobileLauncherOpen}
          userInitials={userInitials}
          onOpenLauncher={handleOpenMobileLauncher}
          onOpenSearch={() => handleSelectMobileTab('globalSearch')}
          onOpenAccountSheet={() => setMobileAccountSheetOpen(true)}
        />

        {/* Desktop Header (Unchanged on lg and wider) */}
        <header className="hidden lg:flex h-16 sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-8 items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400 truncate">
            <span className="font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
              {messages.app.name}
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
              /
            </span>
            <span className="truncate font-medium text-slate-700 dark:text-slate-300">
              {activeLabel}
            </span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div
              className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200/60 dark:border-slate-700/60"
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
              className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200/60 dark:border-slate-700/60"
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
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-xs'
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
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-xs'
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
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </header>

        <main
          className={
            activeTab === 'posTerminal'
              ? 'flex-1 p-2.5 pb-24 sm:p-4 sm:pb-24 lg:p-5 lg:pb-5 max-w-[1600px] w-full mx-auto'
              : 'flex-1 p-4 pb-24 sm:p-6 sm:pb-24 lg:p-8 lg:pb-8 max-w-7xl w-full mx-auto'
          }
        >
          {mobileLauncherOpen && (
            <MobileAppLauncher
              groups={visibleGroups}
              activeTab={activeTab}
              profile={profile}
              onSelectApp={handleSelectMobileTab}
            />
          )}
          <div className={mobileLauncherOpen ? 'hidden lg:block' : 'block'}>{children}</div>
        </main>
      </div>

      {/* Mobile-Only Fixed Bottom Navigation Bar */}
      <MobileBottomNav
        activeTab={activeTab}
        isLauncherOpen={mobileLauncherOpen}
        isAccountSheetOpen={mobileAccountSheetOpen}
        hasPermission={hasPermission}
        onOpenLauncher={handleOpenMobileLauncher}
        onSelectTab={handleSelectMobileTab}
        onOpenAccountSheet={() => setMobileAccountSheetOpen(true)}
      />

      {/* Mobile-Only Account, Preferences & PWA Install Sheet */}
      <MobileAccountSheet
        open={mobileAccountSheetOpen}
        profile={profile}
        userInitials={userInitials}
        locale={locale}
        theme={theme}
        onClose={() => setMobileAccountSheetOpen(false)}
        onSelectLocale={handleSelectLocale}
        onSelectTheme={handleSelectTheme}
        onOpenProfile={() => handleSelectMobileTab('profile')}
        onSignOut={() => void signOut()}
      />
    </div>
  );
}
