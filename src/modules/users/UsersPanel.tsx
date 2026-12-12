import React, { useCallback, useEffect, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  X,
} from 'lucide-react';
import { ActionConfirmDialog, type ConfirmActionSpec } from '@/src/components/common/ActionConfirmDialog';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { PERMISSION_CATALOG } from '@/src/lib/permissions/rbac';
import { adminResetPasswordSchema, createUserSchema, updateUserSchema } from '@/src/lib/validation/schemas';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  AuditLogRecord,
  AuthUserProfile,
  RoleSummary,
  UserSessionRecord,
} from '@/src/types/domain';

interface UserOverrideItem {
  permissionKey: string;
  effect: 'ALLOW' | 'DENY';
}

export function UsersPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile: currentProfile, hasPermission, refreshSessionProfile } = useAuth();
  const [users, setUsers] = useState<AuthUserProfile[]>([]);
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);
  const [editUser, setEditUser] = useState<AuthUserProfile | null>(null);
  const [resetPasswordUser, setResetPasswordUser] = useState<AuthUserProfile | null>(null);
  const [resetModalError, setResetModalError] = useState<string | null>(null);
  const [showAdminResetPassword, setShowAdminResetPassword] = useState(false);
  const [copiedRedirectUrl, setCopiedRedirectUrl] = useState(false);
  const [activityUser, setActivityUser] = useState<AuthUserProfile | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activitySessions, setActivitySessions] = useState<UserSessionRecord[]>([]);
  const [activityLogs, setActivityLogs] = useState<AuditLogRecord[]>([]);
  const [overrideUser, setOverrideUser] = useState<AuthUserProfile | null>(null);
  const [userOverrides, setUserOverrides] = useState<UserOverrideItem[]>([]);

  const canManageRoles = hasPermission('roles.manage');
  const canViewAudit = hasPermission('audit.view');

  const createForm = useForm<z.infer<typeof createUserSchema>>({
    resolver: zodResolver(createUserSchema),
    defaultValues: {
      username: '',
      email: '',
      password: '',
      fullNameEn: '',
      fullNameKm: '',
      phone: '',
      roleId: '',
    },
  });

  const editForm = useForm<z.infer<typeof updateUserSchema>>({
    resolver: zodResolver(updateUserSchema),
    defaultValues: {
      username: '',
      email: '',
      fullNameEn: '',
      fullNameKm: '',
      phone: '',
    },
  });

  const resetPasswordForm = useForm<z.infer<typeof adminResetPasswordSchema>>({
    resolver: zodResolver(adminResetPasswordSchema),
    defaultValues: {
      newPassword: '',
      confirmPassword: '',
    },
  });

  const loadData = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [usersRes, rolesRes] = await Promise.all([
        apiFetch<{ ok: true; users: AuthUserProfile[] }>('/api/users', { accessToken, locale }),
        apiFetch<{ ok: true; roles: RoleSummary[] }>('/api/roles', { accessToken, locale }),
      ]);
      setUsers(usersRes.users);
      setRoles(rolesRes.roles);
      if (rolesRes.roles.length > 0 && !createForm.getValues('roleId')) {
        const cashier = rolesRes.roles.find((r) => r.roleKey === 'cashier') ?? rolesRes.roles[0];
        if (cashier) createForm.setValue('roleId', cashier.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, createForm, locale, messages.errors.INTERNAL_ERROR]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateUser = createForm.handleSubmit(async (values) => {
    if (!accessToken) return;
    setError(null);
    setSuccessMsg(null);
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        accessToken,
        locale,
        body: values,
      });
      createForm.reset({
        username: '',
        email: '',
        password: '',
        fullNameEn: '',
        fullNameKm: '',
        phone: '',
        roleId: values.roleId,
      });
      setShowCreate(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  });

  const requestRoleChange = (target: AuthUserProfile, nextRoleId: string) => {
    if (!nextRoleId || nextRoleId === target.roleId) return;
    const oldRole = roles.find((r) => r.id === target.roleId);
    const nextRole = roles.find((r) => r.id === nextRoleId);
    const oldName = oldRole ? (locale === 'km' ? oldRole.nameKm : oldRole.nameEn) : target.roleNameEn;
    const nextName = nextRole ? (locale === 'km' ? nextRole.nameKm : nextRole.nameEn) : nextRoleId;
    setConfirmRequest({
      severity: 'warning',
      title: locale === 'km' ? 'បញ្ជាក់ការផ្លាស់ប្តូរតួនាទី (Role)' : 'Confirm Role Change',
      targetLabel: `@${target.username}`,
      targetMeta: `${oldName} → ${nextName}`,
      description:
        locale === 'km'
          ? 'ការផ្លាស់ប្តូរតួនាទីនឹងធ្វើបច្ចុប្បន្នភាពសិទ្ធិចូលប្រើប្រាស់មុខងាររបស់គណនីនេះភ្លាមៗ។'
          : 'Changing this user role immediately updates their effective RBAC permissions.',
      impactNotes: [
        locale === 'km'
          ? `តួនាទីថ្មី៖ ${nextName}`
          : `New assigned role: ${nextName}`,
        locale === 'km'
          ? 'កំណត់ត្រាសវនកម្មនឹងរក្សាទុកការផ្លាស់ប្តូរតួនាទីនេះ។'
          : 'Audit log records this permission change.',
      ],
      showReason: true,
      confirmLabel: messages.controls.confirmAction,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        setSuccessMsg(null);
        try {
          await apiFetch(`/api/users/${target.id}`, {
            method: 'PATCH',
            accessToken,
            locale,
            body: { roleId: nextRoleId },
          });
          setSuccessMsg(
            locale === 'km'
              ? `បានប្តូរតួនាទីរបស់ @${target.username} ទៅជា ${nextName}`
              : `Updated role for @${target.username} to ${nextName}.`,
          );
          await loadData();
          if (target.id === currentProfile?.id) {
            await refreshSessionProfile();
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const requestToggleActive = (target: AuthUserProfile, nextActive: boolean) => {
    setConfirmRequest({
      severity: nextActive ? 'info' : 'danger',
      title: nextActive ? messages.confirm.activateTitle : messages.confirm.deactivateTitle,
      targetLabel: `@${target.username}`,
      targetMeta: target.email ?? (locale === 'km' ? target.fullNameKm || target.fullNameEn : target.fullNameEn),
      description: nextActive
        ? locale === 'km'
          ? 'ការបើកដំណើរការឡើងវិញនឹងអនុញ្ញាតឱ្យគណនីនេះចូលប្រើប្រាស់ប្រព័ន្ធម្តងទៀត។'
          : 'Activating restores sign-in access for this user using their assigned role.'
        : messages.users.confirmDeactivate,
      impactNotes: nextActive
        ? [
            locale === 'km'
              ? 'អ្នកប្រើប្រាស់អាចចូលប្រព័ន្ធបានតាមតួនាទីដែលបានកំណត់។'
              : 'User will be able to sign in and access permitted modules.',
          ]
        : [
            locale === 'km'
              ? 'អ្នកប្រើប្រាស់មិនអាចចូលប្រើប្រាស់ប្រព័ន្ធបានទេ តែប្រវត្តិសកម្មភាពត្រូវបានរក្សាទុក។'
              : 'User sign-in will be blocked while preserving historical transactions and audit logs.',
          ],
      showReason: true,
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        setSuccessMsg(null);
        try {
          await apiFetch(`/api/users/${target.id}`, {
            method: 'PATCH',
            accessToken,
            locale,
            body: { isActive: nextActive },
          });
          setSuccessMsg(
            nextActive
              ? locale === 'km'
                ? `បានបើកដំណើរការគណនី @${target.username}`
                : `Activated @${target.username}.`
              : locale === 'km'
                ? `បានផ្អាកដំណើរការគណនី @${target.username}`
                : `Deactivated @${target.username}.`,
          );
          await loadData();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const openEditUser = (user: AuthUserProfile) => {
    setEditUser(user);
    editForm.reset({
      username: user.username,
      email: user.email ?? '',
      fullNameEn: user.fullNameEn,
      fullNameKm: user.fullNameKm ?? '',
      phone: user.phone ?? '',
    });
  };

  const handleSaveEditUser = editForm.handleSubmit(async (values) => {
    if (!accessToken || !editUser) return;
    setError(null);
    setSuccessMsg(null);
    try {
      await apiFetch(`/api/users/${editUser.id}`, {
        method: 'PATCH',
        accessToken,
        locale,
        body: {
          username: values.username,
          email: values.email ? values.email : null,
          fullNameEn: values.fullNameEn,
          fullNameKm: values.fullNameKm ? values.fullNameKm : null,
          phone: values.phone ? values.phone : null,
        },
      });
      const editedUserId = editUser.id;
      setEditUser(null);
      await loadData();
      if (editedUserId === currentProfile?.id) {
        await refreshSessionProfile();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  });

  useEffect(() => {
    if (!resetPasswordUser) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setResetPasswordUser(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resetPasswordUser]);

  const openResetPassword = (user: AuthUserProfile) => {
    setError(null);
    setSuccessMsg(null);
    setResetModalError(null);
    setShowAdminResetPassword(false);
    setResetPasswordUser(user);
    resetPasswordForm.reset({ newPassword: '', confirmPassword: '' });
  };

  const handleAdminResetPassword = resetPasswordForm.handleSubmit(async (values) => {
    if (!accessToken || !resetPasswordUser) return;
    setError(null);
    setResetModalError(null);
    setSuccessMsg(null);
    try {
      await apiFetch(`/api/users/${resetPasswordUser.id}/reset-password`, {
        method: 'POST',
        accessToken,
        locale,
        body: values,
      });
      setResetPasswordUser(null);
      resetPasswordForm.reset();
      setSuccessMsg(messages.users.resetPasswordSuccess);
    } catch (err) {
      setResetModalError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  });

  const openActivity = async (user: AuthUserProfile) => {
    if (!accessToken) return;
    setActivityUser(user);
    setActivityLoading(true);
    try {
      const sessionsPromise = apiFetch<{ ok: true; sessions: UserSessionRecord[] }>(
        `/api/sessions?userId=${encodeURIComponent(user.id)}`,
        { accessToken, locale },
      );
      const logsPromise = canViewAudit
        ? apiFetch<{ ok: true; logs: AuditLogRecord[] }>(
            `/api/audit-logs?actorUserId=${encodeURIComponent(user.id)}&pageSize=15`,
            { accessToken, locale },
          )
        : Promise.resolve({ ok: true as const, logs: [] });
      const [sessionsRes, logsRes] = await Promise.all([sessionsPromise, logsPromise]);
      setActivitySessions(sessionsRes.sessions);
      setActivityLogs(logsRes.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setActivityLoading(false);
    }
  };

  const openOverrides = async (user: AuthUserProfile) => {
    if (!accessToken) return;
    setOverrideUser(user);
    try {
      const res = await apiFetch<{ ok: true; overrides: UserOverrideItem[] }>(
        `/api/users/${user.id}/overrides`,
        { accessToken, locale },
      );
      setUserOverrides(res.overrides);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const setOverrideEffect = async (
    permissionKey: string,
    effect: 'INHERIT' | 'ALLOW' | 'DENY',
  ) => {
    if (!accessToken || !overrideUser) return;
    try {
      await apiFetch(`/api/users/${overrideUser.id}/overrides`, {
        method: 'PUT',
        accessToken,
        locale,
        body: { permissionKey, effect },
      });
      await openOverrides(overrideUser);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight">{messages.users.title}</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">{messages.users.subtitle}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowCreate((prev) => !prev)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{messages.users.createUser}</span>
          </button>
        </div>
      </div>

      {successMsg && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={handleCreateUser}
          className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.users.username} *</span>
            <input
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={messages.auth.usernamePlaceholder}
              {...createForm.register('username')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
            {createForm.formState.errors.username && (
              <p className="text-[11px] text-red-600 dark:text-red-400">
                {messages.auth.usernameHint}
              </p>
            )}
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.users.emailOptional}</span>
            <input
              type="email"
              placeholder="staff@company.com"
              {...createForm.register('email')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
            {createForm.formState.errors.email && (
              <p className="text-[11px] text-red-600 dark:text-red-400">
                {locale === 'km' ? 'អ៊ីមែលមិនត្រឹមត្រូវ។' : 'Invalid email address.'}
              </p>
            )}
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.auth.password} *</span>
            <input
              type="password"
              {...createForm.register('password')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
            {createForm.formState.errors.password && (
              <p className="text-[11px] text-red-600 dark:text-red-400">
                {locale === 'km' ? 'យ៉ាងតិច ៨ តួអក្សរ។' : 'Min 8 characters.'}
              </p>
            )}
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.users.role}</span>
            <select
              {...createForm.register('roleId')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {locale === 'km' ? r.nameKm : r.nameEn}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.users.fullNameEn} *</span>
            <input
              type="text"
              {...createForm.register('fullNameEn')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.users.fullNameKm}</span>
            <input
              type="text"
              {...createForm.register('fullNameKm')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.users.phone}</span>
            <input
              type="text"
              {...createForm.register('phone')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
          </label>
          <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
            <button
              type="submit"
              disabled={createForm.formState.isSubmitting}
              className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              {messages.controls.create}
            </button>
          </div>
        </form>
      )}

      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3">{messages.users.fullNameEn}</th>
                <th className="px-5 py-3">{messages.users.username}</th>
                <th className="px-5 py-3">{messages.users.email}</th>
                <th className="px-5 py-3">{messages.users.role}</th>
                <th className="px-5 py-3">{messages.users.status}</th>
                <th className="px-5 py-3 text-right">{messages.users.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-5 py-3">
                    <p className="font-medium text-slate-900 dark:text-slate-100">
                      {locale === 'km' && u.fullNameKm ? u.fullNameKm : u.fullNameEn}
                    </p>
                    {u.fullNameKm && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {locale === 'km' ? u.fullNameEn : u.fullNameKm}
                      </p>
                    )}
                  </td>
                  <td className="px-5 py-3 text-xs font-mono font-medium text-slate-800 dark:text-slate-200">
                    @{u.username}
                  </td>
                  <td className="px-5 py-3 text-xs font-mono text-slate-600 dark:text-slate-300">
                    {u.email ? (
                      u.email
                    ) : (
                      <span className="text-slate-400 dark:text-slate-500 font-sans italic">
                        {messages.users.noEmail}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3">
                    <select
                      value={u.roleId}
                      onChange={(e) => requestRoleChange(u, e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {locale === 'km' ? r.nameKm : r.nameEn}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-5 py-3 text-xs font-medium">
                    <span
                      className={
                        u.isActive
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      {u.isActive ? messages.status.active : messages.status.inactive}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => openEditUser(u)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>{messages.users.edit}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openResetPassword(u)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" />
                      <span>{messages.users.resetPassword}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void openActivity(u)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Activity className="w-3 h-3" />
                      <span>{messages.users.activity}</span>
                    </button>
                    {canManageRoles && (
                      <button
                        type="button"
                        onClick={() => void openOverrides(u)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Shield className="w-3 h-3" />
                        <span>{messages.users.overrides}</span>
                      </button>
                    )}
                    {u.id !== currentProfile?.id &&
                      (u.isActive ? (
                        <button
                          type="button"
                          onClick={() => requestToggleActive(u, false)}
                          className="px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                        >
                          {messages.users.deactivate}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => requestToggleActive(u, true)}
                          className="px-2.5 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                        >
                          {messages.users.activate}
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {editUser && (
        <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold">
                {messages.users.editTitle} · @{editUser.username}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setEditUser(null)}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Close edit user"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <form
            onSubmit={handleSaveEditUser}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
          >
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.users.username}</span>
              <input
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                {...editForm.register('username')}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
              {editForm.formState.errors.username && (
                <p className="text-[11px] text-red-600 dark:text-red-400">
                  {messages.auth.usernameHint}
                </p>
              )}
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.users.emailOptional}</span>
              <input
                type="email"
                placeholder="staff@company.com"
                {...editForm.register('email')}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
              {editForm.formState.errors.email && (
                <p className="text-[11px] text-red-600 dark:text-red-400">
                  {locale === 'km' ? 'អ៊ីមែលមិនត្រឹមត្រូវ។' : 'Invalid email address.'}
                </p>
              )}
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.users.fullNameEn}</span>
              <input
                type="text"
                {...editForm.register('fullNameEn')}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.users.fullNameKm}</span>
              <input
                type="text"
                {...editForm.register('fullNameKm')}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.users.phone}</span>
              <input
                type="text"
                {...editForm.register('phone')}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditUser(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                disabled={editForm.formState.isSubmitting}
                className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
              >
                {messages.controls.save}
              </button>
            </div>
          </form>
        </section>
      )}

      {resetPasswordUser && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-reset-password-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setResetPasswordUser(null);
            }
          }}
        >
          <section className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <h2 id="admin-reset-password-title" className="text-base font-semibold">
                  {messages.users.resetPasswordTitle} · @{resetPasswordUser.username}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {messages.users.resetPasswordNote}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResetPasswordUser(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                aria-label="Close reset password"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {resetModalError && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-start gap-2 text-xs text-red-700 dark:text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{resetModalError}</span>
              </div>
            )}

            <form onSubmit={handleAdminResetPassword} className="space-y-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium">{messages.auth.newPassword}</span>
                <div className="relative">
                  <input
                    type={showAdminResetPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    {...resetPasswordForm.register('newPassword')}
                    className="w-full px-3 py-2 pr-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAdminResetPassword((prev) => !prev)}
                    aria-label={showAdminResetPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showAdminResetPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
                {resetPasswordForm.formState.errors.newPassword && (
                  <p className="text-[11px] text-red-600 dark:text-red-400">
                    {locale === 'km'
                      ? 'ពាក្យសម្ងាត់ថ្មីត្រូវមានយ៉ាងតិច ៨ តួអក្សរ។'
                      : 'Password must be at least 8 characters.'}
                  </p>
                )}
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">{messages.auth.confirmPassword}</span>
                <input
                  type={showAdminResetPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  {...resetPasswordForm.register('confirmPassword')}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                {resetPasswordForm.formState.errors.confirmPassword && (
                  <p className="text-[11px] text-red-600 dark:text-red-400">
                    {locale === 'km'
                      ? 'ការបញ្ជាក់ពាក្យសម្ងាត់មិនត្រូវគ្នាទេ។'
                      : 'Passwords do not match.'}
                  </p>
                )}
              </label>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setResetPasswordUser(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  disabled={resetPasswordForm.formState.isSubmitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {resetPasswordForm.formState.isSubmitting
                    ? messages.auth.updatingPassword
                    : messages.auth.updatePasswordBtn}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {activityUser && (
        <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold">
                {messages.users.activityTitle} · @{activityUser.username}
                {activityUser.email ? ` (${activityUser.email})` : ''}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setActivityUser(null)}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Close user activity"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {activityLoading ? (
            <p className="text-xs text-slate-500">{messages.controls.checking}</p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  {messages.sessions.title} ({activitySessions.length})
                </h3>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {activitySessions.slice(0, 6).map((s) => (
                    <div key={s.id} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-medium truncate">
                          {s.deviceLabel ?? 'Desktop'} · {s.browserLabel ?? 'Browser'}
                        </p>
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          {new Date(s.lastActiveAt).toLocaleString()}
                        </p>
                      </div>
                      <span
                        className={
                          s.revokedAt
                            ? 'text-slate-500 shrink-0'
                            : 'text-emerald-700 dark:text-emerald-400 shrink-0'
                        }
                      >
                        {s.revokedAt ? messages.status.revoked : messages.status.active}
                      </span>
                    </div>
                  ))}
                  {activitySessions.length === 0 && (
                    <p className="px-3 py-4 text-xs text-slate-500 text-center">—</p>
                  )}
                </div>
              </div>

              {canViewAudit && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    {messages.audit.title} ({activityLogs.length})
                  </h3>
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                    {activityLogs.slice(0, 6).map((l) => (
                      <div key={l.id} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <p className="font-mono font-medium truncate">
                            {l.module} · {l.action}
                          </p>
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            {new Date(l.createdAt).toLocaleString()}
                          </p>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 truncate max-w-[120px]">
                          {l.recordId}
                        </span>
                      </div>
                    ))}
                    {activityLogs.length === 0 && (
                      <p className="px-3 py-4 text-xs text-slate-500 text-center">
                        {messages.audit.empty}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {overrideUser && (
        <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold">
                {messages.users.overridesTitle} · @{overrideUser.username}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {messages.users.overridesSubtitle}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOverrideUser(null)}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Close overrides"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {PERMISSION_CATALOG.map((perm) => {
              const current = userOverrides.find((o) => o.permissionKey === perm.key);
              const effect = current?.effect ?? 'INHERIT';
              return (
                <div
                  key={perm.key}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium truncate">
                      {locale === 'km' ? perm.labelKm : perm.labelEn}
                    </p>
                    <p className="text-[11px] font-mono text-slate-500 truncate">{perm.key}</p>
                  </div>
                  <select
                    value={effect}
                    onChange={(e) =>
                      void setOverrideEffect(
                        perm.key,
                        e.target.value as 'INHERIT' | 'ALLOW' | 'DENY',
                      )
                    }
                    className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs shrink-0"
                  >
                    <option value="INHERIT">{messages.security.overrideInherit}</option>
                    <option value="ALLOW">{messages.security.overrideAllow}</option>
                    <option value="DENY">{messages.security.overrideDeny}</option>
                  </select>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {typeof window !== 'undefined' && (
        <section className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
              <span>{messages.users.recoveryRedirectTitle}</span>
            </p>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
              {messages.users.recoveryRedirectDesc}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <code className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300 max-w-[260px] truncate">
              {`${window.location.origin}/**`}
            </code>
            <button
              type="button"
              onClick={() => {
                const pattern = `${window.location.origin}/**`;
                void navigator.clipboard?.writeText(pattern).then(() => {
                  setCopiedRedirectUrl(true);
                  window.setTimeout(() => setCopiedRedirectUrl(false), 2000);
                });
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              {copiedRedirectUrl ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{messages.controls.copied}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </section>
      )}

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
