import type { NextFunction, Response, Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { logger } from '@/src/lib/logging/logger';
import {
  assertCanAssignRole,
  assertCanModifyRolePermissions,
  assertCanModifyTargetUser,
  assertCanResetTargetPassword,
  assertCanUpsertUserOverride,
  planRolePermissionDiff,
} from '@/src/lib/permissions/escalation-guard';
import {
  assertNotLastActiveAdmin,
  PERMISSION_CATALOG,
} from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import {
  adminResetPasswordSchema,
  createRoleSchema,
  createUserSchema,
  paginationSchema,
  parseWithAppError,
  updateRolePermissionsSchema,
  updateUserSchema,
  upsertUserOverrideSchema,
} from '@/src/lib/validation/schemas';
import { formatSupabaseAuthError } from '@/src/modules/auth/recovery-url';
import {
  buildInternalAuthEmail,
  countActiveAdmins,
  invalidateActiveAdminsCache,
  isMissingUsernameColumnError,
  normalizeOptionalEmail,
  requireUuidParam,
  writeAuthAuditLog,
} from '@/src/modules/auth/routes-shared';
import {
  assertAal2IfEnforced,
  invalidateAuthCache,
  requireAuthAndPermission,
  type AuthenticatedRequest,
} from '@/src/modules/auth/server-guard';
import {
  deriveBaseUsernameFromEmail,
  resolveLegacyUsernameMap,
} from '@/src/modules/auth/username-fallback';
import type { PermissionKey } from '@/src/types/domain';

export function registerAuthRbacRoutes(router: Router): void {
  // 8. List users (users.manage)
  router.get(
    '/users',
    requireAuthAndPermission('users.manage'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        let usersQuery = await adminClient
          .from('user_profiles')
          .select(
            'id, username, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, created_at, roles(role_key, name_en, name_km)',
          )
          .is('deleted_at', null)
          .order('created_at', { ascending: true });

        if (isMissingUsernameColumnError(usersQuery.error)) {
          const legacyQuery = await adminClient
            .from('user_profiles')
            .select(
              'id, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, created_at, roles(role_key, name_en, name_km)',
            )
            .is('deleted_at', null)
            .order('created_at', { ascending: true });
          const legacyMap = resolveLegacyUsernameMap(legacyQuery.data ?? []);
          usersQuery = {
            ...legacyQuery,
            data: (legacyQuery.data ?? []).map((row) => ({
              ...row,
              username: legacyMap.get(row.id) ?? deriveBaseUsernameFromEmail(row.email, row.id),
            })),
          } as typeof usersQuery;
        }

        if (usersQuery.error) {
          throw new AppError('INTERNAL_ERROR', { cause: usersQuery.error });
        }

        const users = (usersQuery.data ?? []).map((row) => {
          const roleRel = row.roles as unknown as {
            role_key?: string;
            name_en?: string;
            name_km?: string;
          } | null;
          return {
            id: row.id,
            username:
              typeof row.username === 'string' && row.username.trim().length > 0
                ? row.username.trim().toLowerCase()
                : String(row.email ?? row.id).split('@')[0]?.toLowerCase() || 'user',
            email: row.email ?? null,
            fullNameEn: row.full_name_en,
            fullNameKm: row.full_name_km,
            phone: row.phone,
            roleId: row.role_id,
            roleKey: roleRel?.role_key ?? 'cashier',
            roleNameEn: roleRel?.name_en ?? 'Cashier',
            roleNameKm: roleRel?.name_km ?? 'អ្នកគិតលុយ',
            isActive: row.is_active,
            preferredLocale: row.preferred_locale,
            preferredTheme: row.preferred_theme,
          };
        });

        res.json({ ok: true, users });
      } catch (error) {
        next(error);
      }
    },
  );

  // 9. Create user (users.manage)
  router.post(
    '/users',
    requireAuthAndPermission('users.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(createUserSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: roleRow, error: roleError }, { data: existingUsername, error: usernameErr }] =
          await Promise.all([
            adminClient
              .from('roles')
              .select('id, role_key, role_permissions(permissions(permission_key))')
              .eq('id', body.roleId)
              .single(),
            adminClient
              .from('user_profiles')
              .select('id')
              .eq('username', body.username)
              .is('deleted_at', null)
              .maybeSingle(),
          ]);

        if (isMissingUsernameColumnError(usernameErr)) {
          throw new AppError('CONFIG_MISSING', {
            messages: {
              en: 'Database migration 0008_username_login.sql must be applied before creating username users.',
              km: 'សូមដំណើរការ SQL Migration 0008_username_login.sql លើ Supabase ជាមុនសិន។',
            },
          });
        }

        if (roleError || !roleRow) {
          throw new AppError('VALIDATION_FAILED', {
            details: { roleId: ['Invalid role'] },
          });
        }

        const targetRolePermissions = ((roleRow.role_permissions ?? []) as unknown as {
          permissions?: { permission_key?: string } | null;
        }[])
          .map((rp) => rp.permissions?.permission_key)
          .filter((k): k is string => Boolean(k));

        assertCanAssignRole({
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetRoleKey: roleRow.role_key,
          targetRolePermissions,
        });

        if (existingUsername) {
          throw new AppError('CONFLICT_DUPLICATE', {
            messages: {
              en: 'Username already exists.',
              km: 'ឈ្មោះអ្នកប្រើប្រាស់ (Username) នេះមានរួចហើយ។',
            },
          });
        }

        const realEmail = normalizeOptionalEmail(body.email);
        const authEmail = realEmail ?? buildInternalAuthEmail();

        const { data: createdAuth, error: authError } = await adminClient.auth.admin.createUser({
          email: authEmail,
          password: body.password,
          email_confirm: true,
          user_metadata: {
            username: body.username,
            full_name_en: body.fullNameEn,
            full_name_km: body.fullNameKm || null,
          },
        });

        if (authError || !createdAuth.user) {
          throw new AppError('CONFLICT_DUPLICATE', {
            messages: {
              en: authError?.message ?? 'Username or email already exists.',
              km: 'Username ឬអ៊ីមែលនេះមានរួចហើយ ឬមិនអាចបង្កើតគណនីបានទេ។',
            },
          });
        }

        const { error: profileError } = await adminClient.from('user_profiles').insert({
          id: createdAuth.user.id,
          username: body.username,
          email: realEmail,
          full_name_en: body.fullNameEn,
          full_name_km: body.fullNameKm || null,
          phone: body.phone || null,
          role_id: roleRow.id,
          is_active: true,
        });

        if (profileError) {
          await adminClient.auth.admin.deleteUser(createdAuth.user.id);
          throw new AppError('INTERNAL_ERROR', { cause: profileError });
        }

        await writeAuthAuditLog({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'users',
          recordId: createdAuth.user.id,
          afterValue: {
            username: body.username,
            email: realEmail,
            fullNameEn: body.fullNameEn,
            roleKey: roleRow.role_key,
          },
        });

        invalidateActiveAdminsCache();
        res.status(201).json({ ok: true, userId: createdAuth.user.id });
      } catch (error) {
        next(error);
      }
    },
  );

  // 10. Update user profile / username / optional email / role / active status
  router.patch(
    '/users/:id',
    requireAuthAndPermission('users.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const targetId = requireUuidParam(req.params.id);
        const body = parseWithAppError(updateUserSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing, error: findError } = await adminClient
          .from('user_profiles')
          .select(
            'id, username, email, full_name_en, full_name_km, phone, role_id, is_active, roles(role_key)',
          )
          .eq('id', targetId)
          .is('deleted_at', null)
          .single();

        if (findError || !existing) {
          throw new AppError('NOT_FOUND');
        }

        const existingRoleRel = existing.roles as unknown as { role_key?: string } | null;
        const existingRoleKey = existingRoleRel?.role_key ?? 'cashier';
        const roleChanged = Boolean(body.roleId && body.roleId !== existing.role_id);

        if (roleChanged || body.isActive === false) {
          assertAal2IfEnforced(req);
        }

        let nextRoleKey = existingRoleKey;
        let targetNextRolePermissions: string[] = [];
        if (roleChanged && body.roleId) {
          const { data: newRole, error: roleError } = await adminClient
            .from('roles')
            .select('id, role_key, role_permissions(permissions(permission_key))')
            .eq('id', body.roleId)
            .single();
          if (roleError || !newRole) {
            throw new AppError('VALIDATION_FAILED', { details: { roleId: ['Invalid role'] } });
          }
          nextRoleKey = newRole.role_key;
          targetNextRolePermissions = ((newRole.role_permissions ?? []) as unknown as {
            permissions?: { permission_key?: string } | null;
          }[])
            .map((rp) => rp.permissions?.permission_key)
            .filter((k): k is string => Boolean(k));
        }

        assertCanModifyTargetUser({
          actorUserId: auth.userId,
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetUserId: targetId,
          targetCurrentRoleKey: existingRoleKey,
          targetNextRoleKey: nextRoleKey,
          targetNextRolePermissions,
          roleChanged,
        });

        if (body.username && body.username !== existing.username) {
          const { data: dupUser } = await adminClient
            .from('user_profiles')
            .select('id')
            .eq('username', body.username)
            .neq('id', targetId)
            .is('deleted_at', null)
            .maybeSingle();
          if (dupUser) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'Username already exists.',
                km: 'ឈ្មោះអ្នកប្រើប្រាស់ (Username) នេះមានរួចហើយ។',
              },
            });
          }
        }

        const nextIsActive = body.isActive ?? existing.is_active;
        const activeAdmins = await countActiveAdmins();
        assertNotLastActiveAdmin({
          targetIsCurrentlyActiveAdmin: existingRoleKey === 'admin' && existing.is_active,
          targetWillRemainActiveAdmin: nextRoleKey === 'admin' && nextIsActive,
          totalActiveAdmins: activeAdmins,
        });

        const nextEmail =
          body.email !== undefined ? normalizeOptionalEmail(body.email) : existing.email;

        if (body.email !== undefined && nextEmail !== (existing.email ?? null)) {
          if (nextEmail) {
            const { data: dupEmail } = await adminClient
              .from('user_profiles')
              .select('id')
              .eq('email', nextEmail)
              .neq('id', targetId)
              .is('deleted_at', null)
              .maybeSingle();
            if (dupEmail) {
              throw new AppError('CONFLICT_DUPLICATE', {
                messages: {
                  en: 'Email is already assigned to another user.',
                  km: 'អ៊ីមែលនេះត្រូវបានប្រើប្រាស់ដោយគណនីផ្សេងរួចហើយ។',
                },
              });
            }
          }

          const { error: authEmailErr } = await adminClient.auth.admin.updateUserById(targetId, {
            email: nextEmail ?? buildInternalAuthEmail(),
            email_confirm: true,
          });
          if (authEmailErr) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: authEmailErr.message,
                km: 'មិនអាចធ្វើបច្ចុប្បន្នភាពអ៊ីមែលគណនីបានទេ។',
              },
            });
          }
        }

        const patch: Record<string, unknown> = {};
        if (body.username !== undefined) patch.username = body.username;
        if (body.email !== undefined) patch.email = nextEmail;
        if (body.fullNameEn !== undefined) patch.full_name_en = body.fullNameEn;
        if (body.fullNameKm !== undefined) patch.full_name_km = body.fullNameKm;
        if (body.phone !== undefined) patch.phone = body.phone;
        if (body.roleId !== undefined) patch.role_id = body.roleId;
        if (body.isActive !== undefined) patch.is_active = body.isActive;
        if (body.preferredLocale !== undefined) patch.preferred_locale = body.preferredLocale;
        if (body.preferredTheme !== undefined) patch.preferred_theme = body.preferredTheme;

        const { error: updateError } = await adminClient
          .from('user_profiles')
          .update(patch)
          .eq('id', targetId);

        if (updateError) {
          throw new AppError('INTERNAL_ERROR', { cause: updateError });
        }

        if (body.isActive === false) {
          await adminClient
            .from('user_sessions')
            .update({
              revoked_at: new Date().toISOString(),
              revoked_by: auth.userId,
            })
            .eq('user_id', targetId)
            .is('revoked_at', null);

          await adminClient.auth.admin.updateUserById(targetId, {
            ban_duration: '876000h',
          });
        } else if (body.isActive === true && !existing.is_active) {
          await adminClient.auth.admin.updateUserById(targetId, {
            ban_duration: 'none',
          });
        }

        await writeAuthAuditLog({
          actorUserId: auth.userId,
          action: 'UPDATE',
          module: 'users',
          recordId: targetId,
          beforeValue: {
            username: existing.username,
            email: existing.email,
            roleKey: existingRoleKey,
            isActive: existing.is_active,
            fullNameEn: existing.full_name_en,
          },
          afterValue: {
            username: body.username ?? existing.username,
            email: nextEmail,
            roleKey: nextRoleKey,
            isActive: nextIsActive,
            fullNameEn: body.fullNameEn ?? existing.full_name_en,
          },
        });

        invalidateActiveAdminsCache();
        await invalidateAuthCache(targetId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 10b. Admin Password Reset for staff
  router.post(
    '/users/:id/reset-password',
    requireAuthAndPermission('users.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const targetId = requireUuidParam(req.params.id);
        const body = parseWithAppError(adminResetPasswordSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        let existing: { id: string; username: string | null; roleKey: string } | null = null;
        let findErr: { code?: string; message?: string } | null = null;

        const primaryFind = await adminClient
          .from('user_profiles')
          .select('id, username, roles(role_key)')
          .eq('id', targetId)
          .is('deleted_at', null)
          .single();

        if (isMissingUsernameColumnError(primaryFind.error)) {
          const legacyFind = await adminClient
            .from('user_profiles')
            .select('id, email, roles(role_key)')
            .eq('id', targetId)
            .is('deleted_at', null)
            .single();
          findErr = legacyFind.error;
          if (legacyFind.data) {
            const roleRel = legacyFind.data.roles as unknown as { role_key?: string } | null;
            existing = {
              id: legacyFind.data.id,
              username: deriveBaseUsernameFromEmail(legacyFind.data.email, legacyFind.data.id),
              roleKey: roleRel?.role_key ?? 'cashier',
            };
          }
        } else {
          findErr = primaryFind.error;
          if (primaryFind.data) {
            const roleRel = primaryFind.data.roles as unknown as { role_key?: string } | null;
            existing = {
              id: primaryFind.data.id,
              username: primaryFind.data.username,
              roleKey: roleRel?.role_key ?? 'cashier',
            };
          }
        }

        if (findErr || !existing) {
          throw new AppError('NOT_FOUND');
        }

        assertCanResetTargetPassword({
          actorRoleKey: auth.profile.roleKey,
          targetRoleKey: existing.roleKey,
        });

        const { error: resetErr } = await adminClient.auth.admin.updateUserById(targetId, {
          password: body.newPassword,
        });
        if (resetErr) {
          const msg = (resetErr.message ?? '').toLowerCase();
          const code = (resetErr as { code?: string }).code ?? '';
          logger.warn('users', 'admin_reset_password_failed', {
            targetId,
            status: resetErr.status ?? null,
            code,
            message: resetErr.message,
          });
          if (
            msg.includes('password') ||
            msg.includes('weak') ||
            msg.includes('character') ||
            resetErr.status === 422 ||
            resetErr.status === 400
          ) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: resetErr.message || 'New password does not meet Supabase password policy.',
                km: formatSupabaseAuthError(
                  resetErr.message || 'Password rejected by Supabase policy',
                  'km',
                  code || 'weak_password',
                ),
              },
              cause: resetErr,
            });
          }
          throw new AppError('INTERNAL_ERROR', { cause: resetErr });
        }

        // Revoke active sessions so user re-authenticates with the newly assigned password
        const { error: revokeErr } = await adminClient
          .from('user_sessions')
          .update({
            revoked_at: new Date().toISOString(),
            revoked_by: auth.userId,
          })
          .eq('user_id', targetId)
          .is('revoked_at', null);

        if (revokeErr) {
          logger.warn('users', 'admin_reset_session_revoke_failed', {
            targetId,
            message: revokeErr.message,
          });
        }

        await writeAuthAuditLog({
          actorUserId: auth.userId,
          action: 'PASSWORD_CHANGE',
          module: 'users',
          recordId: targetId,
          afterValue: {
            username: existing.username,
            resetByAdmin: true,
            sessionsRevoked: !revokeErr,
          },
        });

        await invalidateAuthCache(targetId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 11. List roles with assigned permissions
  router.get(
    '/roles',
    requireAuthAndPermission(),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('roles')
          .select(
            'id, role_key, name_en, name_km, description_en, description_km, is_system_role, is_active, role_permissions(permissions(permission_key))',
          )
          .order('is_system_role', { ascending: false })
          .order('name_en', { ascending: true });

        if (error) {
          throw new AppError('INTERNAL_ERROR', { cause: error });
        }

        const roles = (data ?? []).map((row) => {
          const rpRows = (row.role_permissions ?? []) as unknown as {
            permissions?: { permission_key?: string } | null;
          }[];
          const permissions = rpRows
            .map((rp) => rp.permissions?.permission_key as PermissionKey | undefined)
            .filter((k): k is PermissionKey => Boolean(k));

          return {
            id: row.id,
            roleKey: row.role_key,
            nameEn: row.name_en,
            nameKm: row.name_km,
            descriptionEn: row.description_en,
            descriptionKm: row.description_km,
            isSystemRole: row.is_system_role,
            isActive: row.is_active,
            permissions,
          };
        });

        res.json({ ok: true, roles });
      } catch (error) {
        next(error);
      }
    },
  );

  // 12. Create custom role (roles.manage)
  router.post(
    '/roles',
    requireAuthAndPermission('roles.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(createRoleSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: created, error } = await adminClient
          .from('roles')
          .insert({
            role_key: body.roleKey,
            name_en: body.nameEn,
            name_km: body.nameKm,
            description_en: body.descriptionEn || null,
            description_km: body.descriptionKm || null,
            is_system_role: false,
            is_active: true,
          })
          .select('id')
          .single();

        if (error || !created) {
          throw new AppError('CONFLICT_DUPLICATE');
        }

        await writeAuthAuditLog({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'roles',
          recordId: created.id,
          afterValue: body,
        });

        res.status(201).json({ ok: true, roleId: created.id });
      } catch (error) {
        next(error);
      }
    },
  );

  // 13. Update role permission matrix (roles.manage)
  router.put(
    '/roles/:id/permissions',
    requireAuthAndPermission('roles.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const roleId = requireUuidParam(req.params.id);
        const body = parseWithAppError(updateRolePermissionsSchema, req.body);
        const validKeys = new Set(PERMISSION_CATALOG.map((p) => p.key));
        const requestedKeys = Array.from(
          new Set(body.permissionKeys.filter((k) => validKeys.has(k as PermissionKey))),
        );

        const adminClient = createServerAdminSupabaseClient();
        const { data: roleRow, error: roleError } = await adminClient
          .from('roles')
          .select('id, role_key')
          .eq('id', roleId)
          .single();

        if (roleError || !roleRow) {
          throw new AppError('NOT_FOUND');
        }

        const [{ data: permRows, error: permError }, { data: prevPerms, error: prevPermsError }] =
          await Promise.all([
            adminClient
              .from('permissions')
              .select('id, permission_key')
              .in('permission_key', requestedKeys.length > 0 ? requestedKeys : ['__none__']),
            adminClient
              .from('role_permissions')
              .select('permission_id, permissions(permission_key)')
              .eq('role_id', roleId),
          ]);

        if (permError || prevPermsError) {
          throw new AppError('INTERNAL_ERROR', { cause: permError ?? prevPermsError });
        }

        const existingRolePermissions = (prevPerms ?? [])
          .map((r) => (r.permissions as unknown as { permission_key?: string } | null)?.permission_key)
          .filter((k): k is string => Boolean(k));

        assertCanModifyRolePermissions({
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetRoleKey: roleRow.role_key,
          existingRolePermissions,
          requestedRolePermissions: requestedKeys,
        });

        // Prevent stripping core admin permissions from system admin role
        if (
          roleRow.role_key === 'admin' &&
          (!requestedKeys.includes('roles.manage') || !requestedKeys.includes('users.manage'))
        ) {
          throw new AppError('LAST_ADMIN_PROTECTED');
        }

        const prevPermissionIds = (prevPerms ?? [])
          .map((r) => r.permission_id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        const desiredPermissionIds = (permRows ?? []).map((p) => p.id);

        const { toAdd, toRemove } = planRolePermissionDiff(prevPermissionIds, desiredPermissionIds);

        // Two-phase non-destructive diff update: insert new permissions first, then delete
        // removed ones, rolling back inserts if deletion fails so a role is never wiped empty.
        if (toAdd.length > 0) {
          const inserts = toAdd.map((permissionId) => ({
            role_id: roleId,
            permission_id: permissionId,
          }));
          const { error: insertError } = await adminClient
            .from('role_permissions')
            .insert(inserts);
          if (insertError) {
            throw new AppError('INTERNAL_ERROR', { cause: insertError });
          }
        }

        if (toRemove.length > 0) {
          const { error: deleteError } = await adminClient
            .from('role_permissions')
            .delete()
            .eq('role_id', roleId)
            .in('permission_id', toRemove);
          if (deleteError) {
            if (toAdd.length > 0) {
              await adminClient
                .from('role_permissions')
                .delete()
                .eq('role_id', roleId)
                .in('permission_id', toAdd);
            }
            throw new AppError('INTERNAL_ERROR', { cause: deleteError });
          }
        }

        await writeAuthAuditLog({
          actorUserId: auth.userId,
          action: 'PERMISSION_CHANGE',
          module: 'roles',
          recordId: roleId,
          beforeValue: existingRolePermissions,
          afterValue: requestedKeys,
        });

        await invalidateAuthCache();
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 14. User-specific permission overrides (roles.manage)
  router.get(
    '/users/:id/overrides',
    requireAuthAndPermission('roles.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('user_permission_overrides')
          .select('effect, reason, permissions(permission_key)')
          .eq('user_id', req.params.id);

        if (error) {
          throw new AppError('INTERNAL_ERROR', { cause: error });
        }

        const overrides = (data ?? [])
          .map((row) => {
            const perm = row.permissions as unknown as { permission_key?: string } | null;
            if (!perm?.permission_key) return null;
            return {
              permissionKey: perm.permission_key,
              effect: row.effect,
              reason: row.reason,
            };
          })
          .filter(Boolean);

        res.json({ ok: true, overrides });
      } catch (error) {
        next(error);
      }
    },
  );

  router.put(
    '/users/:id/overrides',
    requireAuthAndPermission('roles.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const targetUserId = requireUuidParam(req.params.id);
        const body = parseWithAppError(upsertUserOverrideSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: targetUser, error: targetErr }, { data: permRow }] = await Promise.all([
          adminClient
            .from('user_profiles')
            .select('id, roles(role_key)')
            .eq('id', targetUserId)
            .is('deleted_at', null)
            .single(),
          adminClient
            .from('permissions')
            .select('id')
            .eq('permission_key', body.permissionKey)
            .single(),
        ]);

        if (targetErr || !targetUser) {
          throw new AppError('NOT_FOUND');
        }

        if (!permRow) {
          throw new AppError('VALIDATION_FAILED', {
            details: { permissionKey: ['Unknown permission key'] },
          });
        }

        const targetRoleRel = targetUser.roles as unknown as { role_key?: string } | null;
        const targetRoleKey = targetRoleRel?.role_key ?? 'cashier';

        assertCanUpsertUserOverride({
          actorUserId: auth.userId,
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetUserId,
          targetRoleKey,
          permissionKey: body.permissionKey,
          effect: body.effect,
        });

        if (body.effect === 'INHERIT') {
          await adminClient
            .from('user_permission_overrides')
            .delete()
            .eq('user_id', targetUserId)
            .eq('permission_id', permRow.id);
        } else {
          const { error: upsertError } = await adminClient
            .from('user_permission_overrides')
            .upsert(
              {
                user_id: targetUserId,
                permission_id: permRow.id,
                effect: body.effect,
                reason: body.reason ?? null,
                granted_by: auth.userId,
              },
              { onConflict: 'user_id,permission_id' },
            );
          if (upsertError) {
            throw new AppError('INTERNAL_ERROR', { cause: upsertError });
          }
        }

        await writeAuthAuditLog({
          actorUserId: auth.userId,
          action: 'PERMISSION_CHANGE',
          module: 'user_overrides',
          recordId: targetUserId,
          afterValue: {
            permissionKey: body.permissionKey,
            effect: body.effect,
          },
        });

        await invalidateAuthCache(targetUserId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 15. Immutable Audit Log Viewer (audit.view)
  router.get(
    '/audit-logs',
    requireAuthAndPermission('audit.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const queryParams = parseWithAppError(paginationSchema, req.query);
        const moduleFilter =
          typeof req.query.module === 'string' && req.query.module.trim().length > 0
            ? req.query.module.trim()
            : null;
        const actionFilter =
          typeof req.query.action === 'string' && req.query.action.trim().length > 0
            ? req.query.action.trim()
            : null;
        const actorUserIdFilter =
          typeof req.query.actorUserId === 'string' && req.query.actorUserId.trim().length > 0
            ? requireUuidParam(req.query.actorUserId.trim())
            : null;
        const rawFrom = typeof req.query.from === 'string' ? req.query.from.trim() : '';
        const rawTo = typeof req.query.to === 'string' ? req.query.to.trim() : '';
        const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom)
          ? new Date(`${rawFrom}T00:00:00.000+07:00`).toISOString()
          : null;
        const toDate = /^\d{4}-\d{2}-\d{2}$/.test(rawTo)
          ? new Date(`${rawTo}T23:59:59.999+07:00`).toISOString()
          : null;
        const searchTerm =
          typeof req.query.q === 'string' && req.query.q.trim().length > 0
            ? req.query.q.trim().toLowerCase()
            : null;

        const adminClient = createServerAdminSupabaseClient();
        const from = (queryParams.page - 1) * queryParams.pageSize;
        const to = from + queryParams.pageSize - 1;

        const buildAuditQuery = (includeUsername: boolean) => {
          let q = adminClient
            .from('audit_logs')
            .select(
              includeUsername
                ? 'id, actor_user_id, action, module, record_id, before_value, after_value, metadata, created_at, user_profiles(username, email)'
                : 'id, actor_user_id, action, module, record_id, before_value, after_value, metadata, created_at, user_profiles(email)',
              { count: 'exact' },
            )
            .order('created_at', { ascending: false });

          if (moduleFilter) q = q.eq('module', moduleFilter);
          if (actionFilter) q = q.eq('action', actionFilter);
          if (actorUserIdFilter) q = q.eq('actor_user_id', actorUserIdFilter);
          if (fromDate) q = q.gte('created_at', fromDate);
          if (toDate) q = q.lte('created_at', toDate);

          if (searchTerm) {
            q = q.range(0, 299);
          } else {
            q = q.range(from, to);
          }
          return q;
        };

        let auditRes = await buildAuditQuery(true);
        if (isMissingUsernameColumnError(auditRes.error)) {
          auditRes = (await buildAuditQuery(false)) as typeof auditRes;
        }
        const { data, count, error } = auditRes;
        if (error) {
          throw new AppError('INTERNAL_ERROR', { cause: error });
        }

        const mapped = (data ?? []).map((row) => {
          const actor = row.user_profiles as unknown as {
            username?: string | null;
            email?: string | null;
          } | null;
          const actorLabel = actor?.username
            ? `@${actor.username}`
            : (actor?.email ?? null);
          return {
            id: row.id,
            actorUserId: row.actor_user_id,
            actorEmail: actorLabel,
            action: row.action,
            module: row.module,
            recordId: row.record_id,
            beforeValue: row.before_value,
            afterValue: row.after_value,
            metadata: row.metadata ?? {},
            createdAt: row.created_at,
          };
        });

        let logs = mapped;
        let totalCount = count ?? 0;
        if (searchTerm) {
          const filtered = mapped.filter((log) => {
            const hay = [
              log.actorEmail ?? '',
              log.module,
              log.action,
              log.recordId,
              JSON.stringify(log.beforeValue ?? ''),
              JSON.stringify(log.afterValue ?? ''),
            ]
              .join(' ')
              .toLowerCase();
            return hay.includes(searchTerm);
          });
          totalCount = filtered.length;
          logs = filtered.slice(from, to + 1);
        }

        res.json({
          ok: true,
          logs,
          total: totalCount,
          page: queryParams.page,
          pageSize: queryParams.pageSize,
        });
      } catch (error) {
        next(error);
      }
    },
  );
}
