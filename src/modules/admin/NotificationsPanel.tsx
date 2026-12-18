import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Bell,
  Check,
  CheckCheck,
  CheckCircle2,
  Mail,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import { Phase7SchemaNotice, usePhase7SchemaReady } from '@/src/components/common/Phase7SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  NotificationPreferenceRecord,
  NotificationPriority,
  NotificationRecord,
  NotificationType,
} from '@/src/types/domain';

const ALL_TYPES: NotificationType[] = [
  'LOW_STOCK',
  'OUT_OF_STOCK',
  'PURCHASE',
  'STOCK_ADJUSTMENT',
  'PENDING_EXPENSE_APPROVAL',
  'SALES',
  'CUSTOMER_DEBT',
  'SUPPLIER_PAYMENT',
  'BACKUP_SUCCESS',
  'BACKUP_FAILURE',
  'COD_STUCK_SUMMARY',
];

export function NotificationsPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase7SchemaReady();

  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [preferences, setPreferences] = useState<NotificationPreferenceRecord | null>(null);

  const [typeFilter, setTypeFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [groupByGroupKey, setGroupByGroupKey] = useState(true);
  const [showPrefs, setShowPrefs] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (typeFilter) qs.set('type', typeFilter);
      if (priorityFilter) qs.set('priority', priorityFilter);
      if (searchQ.trim()) qs.set('q', searchQ.trim());
      if (showArchived) qs.set('archived', 'true');
      if (unreadOnly) qs.set('unreadOnly', 'true');

      const res = await apiFetch<{
        ok: true;
        notifications: NotificationRecord[];
        preferences: NotificationPreferenceRecord;
      }>(`/api/notifications?${qs.toString()}`, { accessToken, locale });

      setNotifications(res.notifications);
      setPreferences(res.preferences);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    locale,
    messages.errors.INTERNAL_ERROR,
    priorityFilter,
    searchQ,
    showArchived,
    typeFilter,
    unreadOnly,
  ]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  const handleSyncAlerts = async () => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: true;
        syncedCount: number;
        checkedCount: number;
      }>('/api/notifications/sync-alerts', {
        method: 'POST',
        accessToken,
        locale,
        body: {},
      });
      setNotice(
        locale === 'km'
          ? `បានពិនិត្យ ${res.checkedCount} ករណី និងបង្កើតសារថ្មី ${res.syncedCount}។`
          : `Checked ${res.checkedCount} system alerts and added ${res.syncedCount} new notifications.`,
      );
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleUpdateNotification = async (
    id: string,
    patch: { isRead?: boolean; isArchived?: boolean; softDelete?: boolean },
  ) => {
    if (!accessToken) return;
    setBusyId(id);
    setError(null);
    try {
      await apiFetch(`/api/notifications/${id}`, {
        method: 'PATCH',
        accessToken,
        locale,
        body: patch,
      });
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch('/api/notifications/mark-all-read', {
        method: 'POST',
        accessToken,
        locale,
        body: {},
      });
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleWorkflowAction = async (
    id: string,
    decision: 'APPROVE' | 'REJECT',
  ) => {
    if (!accessToken) return;
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/notifications/${id}/action`, {
        method: 'POST',
        accessToken,
        locale,
        body: { decision },
      });
      setNotice(
        decision === 'APPROVE'
          ? locale === 'km'
            ? 'បានអនុម័តសំណើ និងកត់ត្រាក្នុងប្រវត្តិត្រួតពិនិត្យរួចរាល់។'
            : 'Workflow approved and recorded in audit log.'
          : locale === 'km'
            ? 'បានបដិសេធសំណើ និងកត់ត្រាក្នុងប្រវត្តិត្រួតពិនិត្យរួចរាល់។'
            : 'Workflow rejected and recorded in audit log.',
      );
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setBusyId(null);
    }
  };

  const handleRetryEmail = async (id: string) => {
    if (!accessToken) return;
    setBusyId(id);
    setError(null);
    try {
      await apiFetch(`/api/notifications/${id}/retry-email`, {
        method: 'POST',
        accessToken,
        locale,
        body: {},
      });
      await loadNotifications();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setBusyId(null);
    }
  };

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !preferences) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/notifications/preferences', {
        method: 'PUT',
        accessToken,
        locale,
        body: {
          inAppEnabled: preferences.inAppEnabled,
          emailEnabled: preferences.emailEnabled,
          enabledTypes: preferences.enabledTypes,
          minPriority: preferences.minPriority,
        },
      });
      setNotice(
        locale === 'km'
          ? 'បានរក្សាទុកការកំណត់ការជូនដំណឹងរួចរាល់។'
          : 'Notification preferences saved.',
      );
      setShowPrefs(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const canActOnWorkflow = (n: NotificationRecord): boolean => {
    if (n.actionStatus !== 'PENDING') return false;
    if (n.entityType === 'EXPENSE') return hasPermission('expenses.approve');
    if (n.entityType === 'PURCHASE_ORDER') return hasPermission('purchases.approve');
    if (n.entityType === 'STOCK_ADJUSTMENT') return hasPermission('inventory.approve');
    return false;
  };

  const priorityTone = (p: NotificationPriority) => {
    if (p === 'CRITICAL') return 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300';
    if (p === 'HIGH') return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';
    if (p === 'NORMAL') return 'bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300';
    return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
  };

  const grouped = groupByGroupKey
    ? notifications.reduce<Record<string, NotificationRecord[]>>((acc, item) => {
        const list = acc[item.groupKey] ?? [];
        list.push(item);
        acc[item.groupKey] = list;
        return acc;
      }, {})
    : { ALL: notifications };

  return (
    <div className="space-y-6">
      <Phase7SchemaNotice schemaReady={schemaReady} />

      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {messages.phase7.notificationsTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {messages.phase7.notificationsSubtitle}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSyncAlerts()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <Bell className="w-3.5 h-3.5" />
            <span>{locale === 'km' ? 'ស្កេនការជូនដំណឹងថ្មី' : 'Sync System Alerts'}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleMarkAllRead()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <CheckCheck className="w-3.5 h-3.5" />
            <span>{locale === 'km' ? 'សម្គាល់ថាបានអានទាំងអស់' : 'Mark All Read'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowPrefs((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>{locale === 'km' ? 'ការកំណត់' : 'Preferences'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadNotifications()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
        </div>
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

      {/* Notification Preferences */}
      {showPrefs && preferences && (
        <form
          onSubmit={(e) => void handleSavePreferences(e)}
          className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-teal-300 dark:border-teal-800 space-y-4"
        >
          <h2 className="text-sm font-semibold">
            {locale === 'km'
              ? 'ការកំណត់ប្រភេទ និងបណ្ដាញផ្ញើការជូនដំណឹង'
              : 'Notification Channel & Type Preferences'}
          </h2>
          <div className="flex flex-wrap items-center gap-6 text-xs">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={preferences.inAppEnabled}
                onChange={(e) =>
                  setPreferences({ ...preferences, inAppEnabled: e.target.checked })
                }
              />
              <span>
                {locale === 'km' ? 'បើកការជូនដំណឹងក្នុងប្រព័ន្ធ' : 'In-App Notifications Enabled'}
              </span>
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={preferences.emailEnabled}
                onChange={(e) =>
                  setPreferences({ ...preferences, emailEnabled: e.target.checked })
                }
              />
              <span>{locale === 'km' ? 'បើកការផ្ញើតាមអ៊ីមែល' : 'Email Delivery Enabled'}</span>
            </label>
            <label className="inline-flex items-center gap-2">
              <span>{locale === 'km' ? 'កម្រិតអាទិភាពអប្បបរមា៖' : 'Minimum Priority:'}</span>
              <select
                value={preferences.minPriority}
                onChange={(e) =>
                  setPreferences({
                    ...preferences,
                    minPriority: e.target.value as NotificationPriority,
                  })
                }
                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="LOW">{locale === 'km' ? 'ទាប' : 'LOW'}</option>
                <option value="NORMAL">{locale === 'km' ? 'ធម្មតា' : 'NORMAL'}</option>
                <option value="HIGH">{locale === 'km' ? 'ខ្ពស់' : 'HIGH'}</option>
                <option value="CRITICAL">{locale === 'km' ? 'បន្ទាន់បំផុត' : 'CRITICAL'}</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            {ALL_TYPES.map((nt) => {
              const checked = preferences.enabledTypes.includes(nt);
              return (
                <label
                  key={nt}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px]"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...preferences.enabledTypes, nt]
                        : preferences.enabledTypes.filter((t) => t !== nt);
                      setPreferences({ ...preferences, enabledTypes: next });
                    }}
                  />
                  <span>{nt}</span>
                </label>
              );
            })}
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPrefs(false)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
            >
              {messages.controls.save}
            </button>
          </div>
        </form>
      )}

      {/* Filter Bar */}
      <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="search"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder={
              locale === 'km' ? 'ស្វែងរកការជូនដំណឹង...' : 'Search notifications...'
            }
            className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          />
        </div>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
        >
          <option value="">{locale === 'km' ? 'ប្រភេទទាំងអស់' : 'All Types'}</option>
          {ALL_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
        >
          <option value="">{locale === 'km' ? 'អាទិភាពទាំងអស់' : 'All Priorities'}</option>
          <option value="CRITICAL">{locale === 'km' ? 'បន្ទាន់បំផុត' : 'CRITICAL'}</option>
          <option value="HIGH">{locale === 'km' ? 'ខ្ពស់' : 'HIGH'}</option>
          <option value="NORMAL">{locale === 'km' ? 'ធម្មតា' : 'NORMAL'}</option>
          <option value="LOW">{locale === 'km' ? 'ទាប' : 'LOW'}</option>
        </select>
        <label className="inline-flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => setUnreadOnly(e.target.checked)}
          />
          <span>{locale === 'km' ? 'មិនទាន់អានប៉ុណ្ណោះ' : 'Unread Only'}</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          <span>{locale === 'km' ? 'រួមបញ្ចូលដែលបានទុក' : 'Include Archived'}</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={groupByGroupKey}
            onChange={(e) => setGroupByGroupKey(e.target.checked)}
          />
          <span>{locale === 'km' ? 'ដាក់ជាក្រុម' : 'Group'}</span>
        </label>
      </div>

      {/* Grouped Notification List */}
      <div className="space-y-4">
        {Object.entries(grouped).map(([groupName, items]) => (
          <section
            key={groupName}
            className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden"
          >
            <div className="px-5 py-3 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-semibold">
              <span>{groupName === 'ALL' && locale === 'km' ? 'ទាំងអស់' : groupName}</span>
              <span className="tabular-nums text-slate-500">{items.length}</span>
            </div>

            {items.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                {locale === 'km'
                  ? 'មិនមានការជូនដំណឹងត្រូវគ្នានឹងតម្រងរបស់អ្នកទេ។'
                  : 'No notifications matched your filters.'}
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {items.map((n) => (
                  <div
                    key={n.id}
                    className={`p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 ${
                      n.isRead ? 'opacity-80' : 'bg-teal-50/30 dark:bg-teal-950/10'
                    }`}
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className={`px-2 py-0.5 rounded font-semibold ${priorityTone(n.priority)}`}>
                          {n.priority}
                        </span>
                        <span className="font-mono text-slate-500">{n.notificationType}</span>
                        <span className="text-slate-400 tabular-nums">
                          {new Date(n.createdAt).toLocaleString()}
                        </span>
                        {n.emailRequested && (
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono">
                            {locale === 'km'
                              ? `អ៊ីមែល៖ ${n.deliveryStatus} (ព្យាយាមឡើងវិញ៖ ${n.retryCount})`
                              : `Email: ${n.deliveryStatus} (retry: ${n.retryCount})`}
                          </span>
                        )}
                        {n.actionStatus !== 'NONE' && (
                          <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 font-semibold">
                            {locale === 'km' ? `លំហូរការងារ៖ ${n.actionStatus}` : `Workflow: ${n.actionStatus}`}
                          </span>
                        )}
                      </div>

                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {locale === 'km' ? n.titleKm : n.titleEn}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        {locale === 'km' ? n.bodyKm : n.bodyEn}
                      </p>
                      {n.lastError && (
                        <p className="text-[11px] text-red-600 dark:text-red-400 font-mono">
                          {n.lastError}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {canActOnWorkflow(n) && (
                        <>
                          <button
                            type="button"
                            disabled={busyId === n.id}
                            onClick={() => void handleWorkflowAction(n.id, 'APPROVE')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>{locale === 'km' ? 'អនុម័ត' : 'Approve'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === n.id}
                            onClick={() => void handleWorkflowAction(n.id, 'REJECT')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>{locale === 'km' ? 'បដិសេធ' : 'Reject'}</span>
                          </button>
                        </>
                      )}

                      {(n.deliveryStatus === 'FAILED' || n.deliveryStatus === 'PENDING') && (
                        <button
                          type="button"
                          disabled={busyId === n.id}
                          onClick={() => void handleRetryEmail(n.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          <span>{locale === 'km' ? 'ផ្ញើអ៊ីមែលម្តងទៀត' : 'Retry Email'}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={busyId === n.id}
                        onClick={() =>
                          void handleUpdateNotification(n.id, { isRead: !n.isRead })
                        }
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                      >
                        {n.isRead
                          ? locale === 'km'
                            ? 'សម្គាល់ថាមិនទាន់អាន'
                            : 'Mark Unread'
                          : locale === 'km'
                            ? 'សម្គាល់ថាបានអាន'
                            : 'Mark Read'}
                      </button>

                      <button
                        type="button"
                        disabled={busyId === n.id}
                        onClick={() =>
                          void handleUpdateNotification(n.id, { isArchived: !n.isArchived })
                        }
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                        title={
                          n.isArchived
                            ? locale === 'km'
                              ? 'យកចេញពីបណ្ណសារ'
                              : 'Unarchive'
                            : locale === 'km'
                              ? 'រក្សាទុកក្នុងបណ្ណសារ'
                              : 'Archive'
                        }
                      >
                        <Archive className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={busyId === n.id}
                        onClick={() =>
                          void handleUpdateNotification(n.id, { softDelete: true })
                        }
                        className="p-1.5 rounded-lg border border-red-200 dark:border-red-900 text-red-600 text-xs cursor-pointer"
                        title={locale === 'km' ? 'លុប' : 'Delete'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
