import React, { useState } from 'react';
import { Download, PlusSquare, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { useOnlineStatus, usePWAInstall } from '@/src/lib/pwa/usePWAInstall';

const INSTALL_DISMISS_STORAGE_KEY = 'retailpro_pwa_banner_dismissed_v1';

interface InstallGuideModalProps {
  open: boolean;
  isIOS: boolean;
  onClose: () => void;
}

function InstallGuideModal({ open, isIOS, onClose }: InstallGuideModalProps) {
  const { locale } = useI18n();
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-install-guide-title"
    >
      <div className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 pb-7 pb-safe space-y-4">
        <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto sm:hidden" />
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/pwa-192x192.png"
              alt="RetailPro App Icon"
              className="w-12 h-12 rounded-2xl border border-slate-200 dark:border-slate-700 shrink-0"
            />
            <div>
              <h3
                id="pwa-install-guide-title"
                className="text-base font-bold text-slate-900 dark:text-slate-100"
              >
                {locale === 'km'
                  ? 'ដាក់ RetailPro លើអេក្រង់ទូរស័ព្ទ'
                  : 'Add RetailPro to Home Screen'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isIOS ? 'iPhone / iPad · Safari' : 'Android / Chrome'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={locale === 'km' ? 'បិទ' : 'Close'}
            className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {isIOS ? (
          <ol className="space-y-3 text-sm text-slate-700 dark:text-slate-300">
            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
                <Share className="w-4 h-4" />
              </span>
              <span className="pt-0.5">
                {locale === 'km' ? (
                  <>
                    ១. ចុចប៊ូតុង <strong>Share</strong> (រូបសញ្ញាព្រួញឡើងលើ) នៅខាងក្រោម Safari។
                  </>
                ) : (
                  <>
                    1. Tap the <strong>Share</strong> button in the Safari toolbar.
                  </>
                )}
              </span>
            </li>
            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
                <PlusSquare className="w-4 h-4" />
              </span>
              <span className="pt-0.5">
                {locale === 'km' ? (
                  <>
                    ២. អូសចុះក្រោម ហើយចុច <strong>Add to Home Screen</strong> រួចចុច Add។
                  </>
                ) : (
                  <>
                    2. Scroll down and tap <strong>Add to Home Screen</strong>, then tap Add.
                  </>
                )}
              </span>
            </li>
          </ol>
        ) : (
          <ol className="space-y-3 text-sm text-slate-700 dark:text-slate-300">
            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0 font-bold text-xs">
                ⋮
              </span>
              <span className="pt-0.5">
                {locale === 'km' ? (
                  <>
                    ១. ចុចប៊ូតុង Menu (<strong>⋮</strong>) នៅជ្រុងខាងស្តាំលើនៃ Chrome។
                  </>
                ) : (
                  <>
                    1. Open the browser menu (<strong>⋮</strong>) in Chrome.
                  </>
                )}
              </span>
            </li>
            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
                <Smartphone className="w-4 h-4" />
              </span>
              <span className="pt-0.5">
                {locale === 'km' ? (
                  <>
                    ២. ជ្រើសរើស <strong>Install app</strong> ឬ <strong>Add to Home screen</strong>។
                  </>
                ) : (
                  <>
                    2. Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                  </>
                )}
              </span>
            </li>
          </ol>
        )}

        <button
          type="button"
          onClick={onClose}
          className="w-full min-h-[44px] rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold transition-colors cursor-pointer"
        >
          {locale === 'km' ? 'យល់ព្រម' : 'Got it'}
        </button>
      </div>
    </div>
  );
}

export function PWAInstallButton({ fullWidth = false }: { fullWidth?: boolean }) {
  const { locale } = useI18n();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = () => {
    if (isInstallable) {
      void install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`${
          fullWidth ? 'w-full' : ''
        } min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-teal-700 hover:bg-teal-800 active:scale-[0.98] px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition cursor-pointer whitespace-nowrap`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>
          {isInstallable
            ? locale === 'km'
              ? 'ដំឡើងកម្មវិធីលើទូរស័ព្ទ'
              : 'Install RetailPro App'
            : isIOS
              ? locale === 'km'
                ? 'ដាក់លើ Home Screen (iPhone)'
                : 'Add to Home Screen (iOS)'
              : locale === 'km'
                ? 'របៀបដាក់លើ Home Screen'
                : 'Add to Home Screen'}
        </span>
      </button>

      <InstallGuideModal open={showGuide} isIOS={isIOS} onClose={() => setShowGuide(false)} />
    </>
  );
}

export function PWAInstallBanner() {
  const { locale } = useI18n();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem(INSTALL_DISMISS_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  if (isInstalled || dismissed || (!isInstallable && !isIOS)) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(INSTALL_DISMISS_STORAGE_KEY, '1');
    } catch {
      // ignore storage failures
    }
  };

  return (
    <>
      <div className="rounded-2xl border border-teal-200/80 dark:border-teal-800/70 bg-teal-50/70 dark:bg-teal-950/35 p-3.5 flex items-center gap-3">
        <img
          src="/pwa-192x192.png"
          alt="RetailPro App Icon"
          className="w-11 h-11 rounded-xl border border-teal-200/80 dark:border-teal-700/60 shrink-0 shadow-xs"
        />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
            {locale === 'km'
              ? 'ដំឡើង RetailPro ជាកម្មវិធីលើទូរស័ព្ទ'
              : 'Install RetailPro on your phone'}
          </p>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 truncate mt-0.5">
            {locale === 'km'
              ? 'បើកលឿនពីអេក្រង់ដើម ដូច App ពិតប្រាកដ'
              : 'Launch full-screen with its own home icon'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (isInstallable) {
              void install();
            } else {
              setShowGuide(true);
            }
          }}
          className="min-h-[40px] px-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 active:scale-95 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition cursor-pointer"
        >
          {locale === 'km' ? 'ដំឡើង' : 'Install'}
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={locale === 'km' ? 'បិទសារណែនាំ' : 'Dismiss install banner'}
          className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-teal-100/70 dark:text-slate-400 dark:hover:bg-teal-900/40 shrink-0 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <InstallGuideModal open={showGuide} isIOS={isIOS} onClose={() => setShowGuide(false)} />
    </>
  );
}

export function OfflineIndicator() {
  const { locale } = useI18n();
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 lg:bottom-4 left-4 right-4 sm:right-auto z-50 inline-flex items-center gap-2 rounded-xl bg-amber-600 text-white px-3.5 py-2 text-xs font-medium shadow-lg no-print"
    >
      <WifiOff className="w-4 h-4 shrink-0" />
      <span>
        {locale === 'km'
          ? 'គ្មានអ៊ីនធឺណិត — កំពុងបង្ហាញទិន្នន័យមូលដ្ឋាន'
          : 'Offline mode — Reconnect to sync live POS & stock data.'}
      </span>
    </div>
  );
}
