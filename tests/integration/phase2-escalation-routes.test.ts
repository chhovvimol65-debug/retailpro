import express, { type NextFunction, type Request, type Response } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, normalizeUnknownError } from '@/src/lib/errors/app-error';
import type { AuthenticatedRequest, AuthenticatedRequestContext } from '@/src/modules/auth/server-guard';

const mockState = vi.hoisted(() => ({
  actorAuth: {
    userId: '11111111-1111-4111-8111-111111111111',
    authSessionId: 'sess-1',
    profile: {
      id: '11111111-1111-4111-8111-111111111111',
      username: 'manager1',
      email: null,
      fullNameEn: 'Manager One',
      fullNameKm: null,
      phone: null,
      roleId: '22222222-2222-4222-8222-222222222222',
      roleKey: 'manager',
      roleNameEn: 'Manager',
      roleNameKm: 'អ្នកគ្រប់គ្រង',
      isActive: true,
      preferredLocale: 'km' as const,
      preferredTheme: 'light' as const,
    },
    rolePermissions: ['users.manage', 'roles.manage', 'pos.access'],
    userOverrides: [],
    effectivePermissions: ['users.manage', 'roles.manage', 'pos.access'],
    aal: 'aal2',
  } as AuthenticatedRequestContext,
  adminClientFactory: () => ({} as Record<string, unknown>),
}));

vi.mock('@/src/modules/auth/server-guard', () => ({
  invalidateAuthCache: vi.fn(),
  isAdminMfaEnforced: () => false,
  assertAal2IfEnforced: vi.fn(),
  requireAuthAndPermission:
    (perm?: string) => (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
      req.auth = mockState.actorAuth;
      if (perm && !mockState.actorAuth.effectivePermissions.includes(perm as never)) {
        next(new AppError('AUTH_FORBIDDEN'));
        return;
      }
      next();
    },
}));

vi.mock('@/src/lib/supabase/server', () => ({
  createServerAdminSupabaseClient: () => mockState.adminClientFactory(),
  createServerAnonSupabaseClient: () => ({}),
}));

vi.mock('@/src/services/audit-service', () => ({
  buildImmutableAuditRecord: vi.fn((input: unknown) => input),
}));

import { createPhase2AuthRouter } from '@/src/modules/auth/routes';

const ADMIN_ROLE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CASHIER_ROLE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TARGET_USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ADMIN_USER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', createPhase2AuthRouter());
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const appErr = normalizeUnknownError(err);
    res.status(appErr.httpStatus).json(appErr.toPublicPayload('en'));
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

beforeEach(() => {
  mockState.actorAuth = {
    ...mockState.actorAuth,
    userId: '11111111-1111-4111-8111-111111111111',
    profile: {
      ...mockState.actorAuth.profile,
      id: '11111111-1111-4111-8111-111111111111',
      roleKey: 'manager',
    },
    effectivePermissions: ['users.manage', 'roles.manage', 'pos.access'],
  };
});

describe('RetailPro Auth Routes — Privilege Escalation & Safe Role Permission Diff', () => {
  it('blocks non-Admin with users.manage from creating an Admin user or assigning unheld permissions', async () => {
    let createUserCalled = false;
    mockState.adminClientFactory = () => ({
      auth: {
        admin: {
          createUser: async () => {
            createUserCalled = true;
            return { data: { user: { id: 'new-id' } }, error: null };
          },
        },
      },
      from: (table: string) => {
        if (table === 'roles') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: ADMIN_ROLE_ID,
                    role_key: 'admin',
                    role_permissions: [
                      { permissions: { permission_key: 'users.manage' } },
                      { permissions: { permission_key: 'roles.manage' } },
                    ],
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              is: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
        };
      },
    });

    const res = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({
        username: 'rogueadmin',
        password: 'StrongPassword1!',
        fullNameEn: 'Rogue Admin',
        roleId: ADMIN_ROLE_ID,
      }),
    });

    expect(res.status).toBe(403);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.error.code).toBe('AUTH_FORBIDDEN');
    expect(createUserCalled).toBe(false);
  });

  it('blocks non-Admin with users.manage from modifying Admin accounts or resetting Admin passwords', async () => {
    let updateCalled = false;
    mockState.adminClientFactory = () => ({
      auth: {
        admin: {
          updateUserById: async () => {
            updateCalled = true;
            return { data: {}, error: null };
          },
        },
      },
      from: (table: string) => {
        if (table === 'user_profiles') {
          return {
            select: () => ({
              eq: () => ({
                is: () => ({
                  single: async () => ({
                    data: {
                      id: ADMIN_USER_ID,
                      username: 'admin2',
                      email: null,
                      full_name_en: 'System Admin',
                      full_name_km: null,
                      phone: null,
                      role_id: ADMIN_ROLE_ID,
                      is_active: true,
                      roles: { role_key: 'admin' },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        return { insert: async () => ({ error: null }) };
      },
    });

    const patchRes = await fetch(`${baseUrl}/api/users/${ADMIN_USER_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({ isActive: false }),
    });
    expect(patchRes.status).toBe(403);

    const resetRes = await fetch(`${baseUrl}/api/users/${ADMIN_USER_ID}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({
        newPassword: 'NewPassword123!',
        confirmPassword: 'NewPassword123!',
      }),
    });
    expect(resetRes.status).toBe(403);
    expect(updateCalled).toBe(false);
  });

  it('blocks non-Admin with users.manage from promoting a staff user to a role with unheld permissions', async () => {
    mockState.adminClientFactory = () => ({
      from: (table: string) => {
        if (table === 'user_profiles') {
          return {
            select: () => ({
              eq: () => ({
                is: () => ({
                  single: async () => ({
                    data: {
                      id: TARGET_USER_ID,
                      username: 'cashier1',
                      email: null,
                      full_name_en: 'Cashier One',
                      full_name_km: null,
                      phone: null,
                      role_id: CASHIER_ROLE_ID,
                      is_active: true,
                      roles: { role_key: 'cashier' },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'roles') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: ADMIN_ROLE_ID,
                    role_key: 'finance_lead',
                    role_permissions: [{ permissions: { permission_key: 'finance.post' } }],
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {};
      },
    });

    const promoteRes = await fetch(`${baseUrl}/api/users/${TARGET_USER_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({ roleId: ADMIN_ROLE_ID }),
    });
    expect(promoteRes.status).toBe(403);
  });

  it('blocks non-Admin with roles.manage from modifying Admin role permissions or self-granting overrides', async () => {
    mockState.adminClientFactory = () => ({
      from: (table: string) => {
        if (table === 'roles') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: ADMIN_ROLE_ID, role_key: 'admin' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'permissions') {
          return {
            select: () => ({
              in: async () => ({
                data: [{ id: 'perm-1', permission_key: 'pos.access' }],
                error: null,
              }),
              eq: () => ({
                single: async () => ({ data: { id: 'perm-1' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'role_permissions') {
          return {
            select: () => ({
              eq: async () => ({
                data: [{ permission_id: 'perm-1', permissions: { permission_key: 'users.manage' } }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'user_profiles') {
          return {
            select: () => ({
              eq: () => ({
                is: () => ({
                  single: async () => ({
                    data: {
                      id: mockState.actorAuth.userId,
                      roles: { role_key: 'manager' },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        return {};
      },
    });

    const roleRes = await fetch(`${baseUrl}/api/roles/${ADMIN_ROLE_ID}/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({ permissionKeys: ['users.manage', 'roles.manage'] }),
    });
    expect(roleRes.status).toBe(403);

    const selfOverrideRes = await fetch(
      `${baseUrl}/api/users/${mockState.actorAuth.userId}/overrides`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
        body: JSON.stringify({
          permissionKey: 'pos.access',
          effect: 'ALLOW',
        }),
      },
    );
    expect(selfOverrideRes.status).toBe(403);
  });

  it('performs insert-first diff on PUT /roles/:id/permissions and rolls back added rows if delete fails', async () => {
    mockState.actorAuth = {
      ...mockState.actorAuth,
      profile: { ...mockState.actorAuth.profile, roleKey: 'admin' },
      effectivePermissions: ['users.manage', 'roles.manage', 'pos.access', 'reports.view'],
    };

    const currentRolePermIds = new Set(['perm-pos', 'perm-old']);
    const operations: string[] = [];

    mockState.adminClientFactory = () => ({
      from: (table: string) => {
        if (table === 'roles') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: CASHIER_ROLE_ID, role_key: 'cashier' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'permissions') {
          return {
            select: () => ({
              in: async () => ({
                data: [
                  { id: 'perm-pos', permission_key: 'pos.access' },
                  { id: 'perm-reports', permission_key: 'reports.view' },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'role_permissions') {
          return {
            select: () => ({
              eq: async () => ({
                data: [
                  { permission_id: 'perm-pos', permissions: { permission_key: 'pos.access' } },
                  { permission_id: 'perm-old', permissions: { permission_key: 'pos.discount' } },
                ],
                error: null,
              }),
            }),
            insert: async (rows: Array<{ permission_id: string }>) => {
              operations.push(`insert:${rows.map((r) => r.permission_id).join(',')}`);
              for (const row of rows) currentRolePermIds.add(row.permission_id);
              return { error: null };
            },
            delete: () => ({
              eq: () => ({
                in: async (_col: string, ids: string[]) => {
                  operations.push(`delete:${ids.join(',')}`);
                  if (ids.includes('perm-old')) {
                    return { error: { message: 'simulated delete failure' } };
                  }
                  for (const id of ids) currentRolePermIds.delete(id);
                  return { error: null };
                },
              }),
            }),
          };
        }
        return { insert: async () => ({ error: null }) };
      },
    });

    const res = await fetch(`${baseUrl}/api/roles/${CASHIER_ROLE_ID}/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({ permissionKeys: ['pos.access', 'reports.view'] }),
    });

    expect(res.status).toBe(500);
    // Insert happens BEFORE delete, and rollback deletes perm-reports without ever wiping perm-pos
    expect(operations).toEqual(['insert:perm-reports', 'delete:perm-old', 'delete:perm-reports']);
    expect(Array.from(currentRolePermIds).sort()).toEqual(['perm-old', 'perm-pos']);
  });
});
