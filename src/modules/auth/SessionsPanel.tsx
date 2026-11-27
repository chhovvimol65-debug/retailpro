import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { UserSessionRecord } from '@/src/types/domain';

export function SessionsPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, signOut } = useAuth();
  const [sessions, setSessions] = useState<UserSessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: true; sessions: UserSessionRecord[] }>(
        '/api/sessions',
        { accessToken, locale },
      );
      setSessions(res.sessions);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleTerminate = async (session: UserSessionRecord) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/sessions/${session.id}/revoke`, {
        method: 'POST',
        accessToken,
        locale,
      });
      if (session.isCurrent) {
        await signOut();
        return;
      }
      setNotice(messages.sessions.terminated);
      await loadSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight">{messages.sessions.title}</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">{messages.sessions.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => void loadSessions()}
          className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{messages.controls.refresh}</span>
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3">{messages.sessions.device}</th>
                <th className="px-5 py-3">{messages.sessions.browser}</th>
                <th className="px-5 py-3">{messages.sessions.loginTime}</th>
                <th className="px-5 py-3">{messages.sessions.lastActive}</th>
                <th className="px-5 py-3">{messages.sessions.status}</th>
                <th className="px-5 py-3 text-right">{messages.users.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {sessions.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-5 py-3 text-xs font-medium">
                    {s.deviceLabel ?? 'Desktop'}
                    {s.ipAddress ? ` · ${s.ipAddress}` : ''}
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-300">
                    {s.browserLabel ?? 'Browser'}
                  </td>
                  <td className="px-5 py-3 text-xs font-mono tabular-nums text-slate-500">
                    {new Date(s.loginAt).toLocaleString()}
                  </td>
                  <td className="px-5 py-3 text-xs font-mono tabular-nums text-slate-500">
                    {new Date(s.lastActiveAt).toLocaleString()}
                  </td>
                  <td className="px-5 py-3 text-xs font-medium">
                    {s.revokedAt ? (
                      <span className="text-slate-500">{messages.status.revoked}</span>
                    ) : s.isCurrent ? (
                      <span className="text-teal-700 dark:text-teal-400">
                        {messages.status.current}
                      </span>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-400">
                        {messages.status.active}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right">
                    {!s.revokedAt && (
                      <button
                        type="button"
                        onClick={() => void handleTerminate(s)}
                        className="px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                      >
                        {messages.sessions.terminate}
                      </button>
                    )}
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
