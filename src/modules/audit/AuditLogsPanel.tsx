import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Eye, RefreshCw, Search, X } from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { AuditLogRecord } from '@/src/types/domain';

const AUDIT_MODULES = [
  'auth',
  'users',
  'roles',
  'user_overrides',
  'sessions',
  'catalog',
  'inventory',
  'purchasing',
  'sales',
  'finance',
  'expenses',
  'ledger',
  'reports',
  'storage',
  'backups',
  'documents',
  'settings',
];

const AUDIT_ACTIONS = [
  'CREATE',
  'UPDATE',
  'SOFT_DELETE',
  'LOGIN',
  'LOGOUT',
  'LOGIN_FAILED',
  'PASSWORD_CHANGE',
  'PERMISSION_CHANGE',
  'SESSION_REVOKE',
  'SALE',
  'PURCHASE',
  'PAYMENT',
  'STOCK_ADJUSTMENT',
  'PRICE_CHANGE',
  'DISCOUNT_CHANGE',
  'EXPENSE_APPROVAL',
  'CREDIT_LIMIT_CHANGE',
  'FX_CHANGE',
  'SETTINGS_CHANGE',
  'REPORT_EXPORT',
  'FILE_UPLOAD',
  'BACKUP_CREATE',
  'BACKUP_RESTORE',
];

export function AuditLogsPanel() {
  const { locale, messages } = useI18n();
  const { accessToken } = useAuth();
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [moduleFilter, setModuleFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [selectedLog, setSelectedLog] = useState<AuditLogRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '20',
      });
      if (moduleFilter) qs.set('module', moduleFilter);
      if (actionFilter) qs.set('action', actionFilter);
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      if (searchQ.trim()) qs.set('q', searchQ.trim());

      const res = await apiFetch<{
        ok: true;
        logs: AuditLogRecord[];
        total: number;
      }>(`/api/audit-logs?${qs.toString()}`, { accessToken, locale });
      setLogs(res.logs);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    actionFilter,
    fromDate,
    locale,
    messages.errors.INTERNAL_ERROR,
    moduleFilter,
    page,
    searchQ,
    toDate,
  ]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight">{messages.audit.title}</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">{messages.audit.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => void loadLogs()}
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

      <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-center">
        <div className="relative lg:col-span-2">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="search"
            value={searchQ}
            onChange={(e) => {
              setPage(1);
              setSearchQ(e.target.value);
            }}
            placeholder={
              locale === 'km'
                ? 'ស្វែងរកអ្នកអនុវត្ត លេខកំណត់ត្រា ឬតម្លៃមុន/ក្រោយ...'
                : 'Search actor, record ID, before/after...'
            }
            className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          />
        </div>

        <select
          value={moduleFilter}
          onChange={(e) => {
            setPage(1);
            setModuleFilter(e.target.value);
          }}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
        >
          <option value="">{messages.audit.allModules}</option>
          {AUDIT_MODULES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>

        <select
          value={actionFilter}
          onChange={(e) => {
            setPage(1);
            setActionFilter(e.target.value);
          }}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
        >
          <option value="">{messages.audit.allActions}</option>
          {AUDIT_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>

        <input
          type="date"
          value={fromDate}
          onChange={(e) => {
            setPage(1);
            setFromDate(e.target.value);
          }}
          aria-label={locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From date'}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
        />

        <div className="flex items-center justify-between gap-2">
          <input
            type="date"
            value={toDate}
            onChange={(e) => {
              setPage(1);
              setToDate(e.target.value);
            }}
            aria-label={locale === 'km' ? 'ដល់ថ្ងៃ' : 'To date'}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          />
          <span className="text-xs text-slate-500 tabular-nums shrink-0">
            {total}
          </span>
        </div>
      </div>

      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">{messages.audit.timestamp}</th>
                <th className="px-4 py-3">{messages.audit.actor}</th>
                <th className="px-4 py-3">{messages.audit.module}</th>
                <th className="px-4 py-3">{messages.audit.action}</th>
                <th className="px-4 py-3">{messages.audit.details}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'ការផ្លាស់ប្តូរ' : 'Diff'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {logs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 align-top">
                  <td className="px-4 py-3 text-xs font-mono tabular-nums whitespace-nowrap text-slate-500">
                    {new Date(log.createdAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-xs font-mono text-slate-700 dark:text-slate-300">
                    {log.actorEmail ?? log.actorUserId ?? (locale === 'km' ? 'ប្រព័ន្ធ' : 'system')}
                  </td>
                  <td className="px-4 py-3 text-xs font-mono">{log.module}</td>
                  <td className="px-4 py-3 text-xs font-mono font-semibold">{log.action}</td>
                  <td className="px-4 py-3 text-[11px] font-mono text-slate-600 dark:text-slate-400 max-w-md truncate">
                    {log.recordId} ·{' '}
                    {JSON.stringify({
                      before: log.beforeValue,
                      after: log.afterValue,
                    })}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => setSelectedLog(log)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                    >
                      <Eye className="w-3 h-3" />
                      <span>{locale === 'km' ? 'ពិនិត្យ' : 'Inspect'}</span>
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && logs.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                    {messages.audit.empty}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {total > 20 && (
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs disabled:opacity-50 cursor-pointer"
          >
            {locale === 'km' ? 'មុន' : 'Prev'}
          </button>
          <span className="text-xs tabular-nums">
            {locale === 'km' ? `ទំព័រ ${page}` : `Page ${page}`}
          </span>
          <button
            type="button"
            disabled={page * 20 >= total}
            onClick={() => setPage((p) => p + 1)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs disabled:opacity-50 cursor-pointer"
          >
            {locale === 'km' ? 'បន្ទាប់' : 'Next'}
          </button>
        </div>
      )}

      {selectedLog && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold">
                  {selectedLog.module} · {selectedLog.action}
                </h3>
                <p className="text-xs font-mono text-slate-500">
                  {selectedLog.recordId} · {new Date(selectedLog.createdAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-1.5">
                <p className="font-semibold text-slate-600 dark:text-slate-300">
                  {locale === 'km' ? 'តម្លៃមុន' : 'Before Value'}
                </p>
                <pre className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 overflow-x-auto text-[11px] font-mono">
                  {JSON.stringify(selectedLog.beforeValue ?? null, null, 2)}
                </pre>
              </div>
              <div className="space-y-1.5">
                <p className="font-semibold text-teal-700 dark:text-teal-400">
                  {locale === 'km' ? 'តម្លៃក្រោយ' : 'After Value'}
                </p>
                <pre className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 overflow-x-auto text-[11px] font-mono">
                  {JSON.stringify(selectedLog.afterValue ?? null, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
