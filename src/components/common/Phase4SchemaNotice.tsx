import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { ApiHealthStatus } from '@/src/types/domain';

export function usePhase4SchemaReady(): boolean | null {
  const { accessToken, hasPermission } = useAuth();
  const canInspectHealth = hasPermission('settings.manage');
  const [ready, setReady] = useState<boolean | null>(null);

  useEffect(() => {
    if (!accessToken || !canInspectHealth) return;
    let mounted = true;
    fetch('/api/health/details', {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
      .then((res) => (res.ok ? (res.json() as Promise<ApiHealthStatus>) : null))
      .then((data) => {
        if (mounted && data) {
          setReady(data.supabase.phase4SchemaReady);
        }
      })
      .catch(() => {
        if (mounted) setReady(null);
      });
    return () => {
      mounted = false;
    };
  }, [accessToken, canInspectHealth]);

  return ready;
}

export function Phase4SchemaNotice({ schemaReady }: { schemaReady: boolean | null }) {
  const { messages } = useI18n();
  const [copied, setCopied] = useState(false);

  if (schemaReady !== false) {
    return null;
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText('supabase/migrations/0003_phase4_purchase_shipping.sql');
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="p-4 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-0.5 text-xs">
          <p className="font-semibold text-amber-900 dark:text-amber-200">
            {messages.phase4.migrationRequiredTitle}
          </p>
          <p className="text-amber-800 dark:text-amber-300 leading-relaxed">
            {messages.phase4.migrationRequiredDesc}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => void handleCopy()}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-xs font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
      >
        {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
        <span>{copied ? messages.controls.copied : messages.controls.copySql}</span>
      </button>
    </div>
  );
}
