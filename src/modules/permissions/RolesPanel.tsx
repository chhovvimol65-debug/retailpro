import React, { useCallback, useEffect, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { AlertCircle, CheckCircle2, Plus } from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { PERMISSION_CATALOG } from '@/src/lib/permissions/rbac';
import { createRoleSchema } from '@/src/lib/validation/schemas';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { PermissionKey, RoleSummary } from '@/src/types/domain';

export function RolesPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, refreshSessionProfile } = useAuth();
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [draftPermissions, setDraftPermissions] = useState<Set<PermissionKey>>(new Set());
  const [showCreate, setShowCreate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const createForm = useForm<z.infer<typeof createRoleSchema>>({
    resolver: zodResolver(createRoleSchema),
    defaultValues: {
      roleKey: '',
      nameEn: '',
      nameKm: '',
      descriptionEn: '',
      descriptionKm: '',
    },
  });

  const loadRoles = useCallback(async () => {
    if (!accessToken) return;
    try {
      const res = await apiFetch<{ ok: true; roles: RoleSummary[] }>('/api/roles', {
        accessToken,
        locale,
      });
      setRoles(res.roles);
      const active =
        res.roles.find((r) => r.id === selectedRoleId) ?? res.roles[0];
      if (active) {
        setSelectedRoleId(active.id);
        setDraftPermissions(new Set(active.permissions));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR, selectedRoleId]);

  useEffect(() => {
    void loadRoles();
  }, [loadRoles]);

  const selectedRole = roles.find((r) => r.id === selectedRoleId) ?? null;

  const selectRole = (role: RoleSummary) => {
    setSelectedRoleId(role.id);
    setDraftPermissions(new Set(role.permissions));
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const togglePermission = (key: PermissionKey) => {
    setDraftPermissions((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSavePermissions = async () => {
    if (!accessToken || !selectedRole) return;
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch(`/api/roles/${selectedRole.id}/permissions`, {
        method: 'PUT',
        accessToken,
        locale,
        body: { permissionKeys: Array.from(draftPermissions) },
      });
      setStatusMsg(messages.roles.saved);
      await loadRoles();
      await refreshSessionProfile();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateRole = createForm.handleSubmit(async (values) => {
    if (!accessToken) return;
    setErrorMsg(null);
    try {
      const created = await apiFetch<{ ok: true; roleId: string }>('/api/roles', {
        method: 'POST',
        accessToken,
        locale,
        body: values,
      });
      createForm.reset();
      setShowCreate(false);
      setSelectedRoleId(created.roleId);
      await loadRoles();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight">{messages.roles.title}</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">{messages.roles.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((prev) => !prev)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium shrink-0 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{messages.roles.createRole}</span>
        </button>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={handleCreateRole}
          className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-4"
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.roles.roleKey}</span>
            <input
              type="text"
              placeholder="inventory_auditor"
              {...createForm.register('roleKey')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.roles.nameEn}</span>
            <input
              type="text"
              {...createForm.register('nameEn')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">{messages.roles.nameKm}</span>
            <input
              type="text"
              {...createForm.register('nameKm')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
          </label>
          <div className="sm:col-span-3 flex justify-end gap-2">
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

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800 h-fit">
          {roles.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => selectRole(r)}
              className={`w-full px-4 py-3.5 text-left transition-colors cursor-pointer ${
                r.id === selectedRoleId
                  ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300'
                  : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
              }`}
            >
              <p className="text-sm font-semibold">{locale === 'km' ? r.nameKm : r.nameEn}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {r.roleKey} · {r.isSystemRole ? messages.roles.systemRole : messages.roles.customRole} ·{' '}
                <span className="tabular-nums">{r.permissions.length}</span>
              </p>
            </button>
          ))}
        </div>

        <div className="lg:col-span-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          {selectedRole && (
            <>
              <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-semibold">
                    {locale === 'km' ? selectedRole.nameKm : selectedRole.nameEn}
                  </h2>
                  <p className="text-xs font-mono text-slate-500">{selectedRole.roleKey}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSavePermissions()}
                  disabled={saving}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.roles.saveMatrix}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {PERMISSION_CATALOG.map((perm) => {
                  const checked = draftPermissions.has(perm.key);
                  return (
                    <label
                      key={perm.key}
                      className="flex items-center gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePermission(perm.key)}
                        className="w-4 h-4 accent-teal-700"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">
                          {locale === 'km' ? perm.labelKm : perm.labelEn}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500 truncate">{perm.key}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
