import { describe, expect, it } from 'vitest';
import { AppError } from '@/src/lib/errors/app-error';
import {
  assertCanAssignRole,
  assertCanModifyRolePermissions,
  assertCanModifyTargetUser,
  assertCanResetTargetPassword,
  assertCanUpsertUserOverride,
  planRolePermissionDiff,
} from '@/src/lib/permissions/escalation-guard';

describe('RetailPro RBAC — Privilege Escalation Guards & Diff Planner', () => {
  it('blocks non-Admin users from creating/assigning Admin or higher-privilege roles', () => {
    expect(() =>
      assertCanAssignRole({
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['users.manage', 'pos.access'],
        targetRoleKey: 'admin',
        targetRolePermissions: ['users.manage', 'roles.manage'],
      }),
    ).toThrow(AppError);

    expect(() =>
      assertCanAssignRole({
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['users.manage', 'pos.access'],
        targetRoleKey: 'finance_lead',
        targetRolePermissions: ['pos.access', 'finance.post'],
      }),
    ).toThrow(AppError);

    expect(() =>
      assertCanAssignRole({
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['users.manage', 'pos.access'],
        targetRoleKey: 'cashier',
        targetRolePermissions: ['pos.access'],
      }),
    ).not.toThrow();

    expect(() =>
      assertCanAssignRole({
        actorRoleKey: 'admin',
        actorEffectivePermissions: ['users.manage'],
        targetRoleKey: 'admin',
        targetRolePermissions: ['users.manage', 'roles.manage', 'finance.post'],
      }),
    ).not.toThrow();
  });

  it('prevents non-Admin users from modifying Admin accounts or promoting themselves/others', () => {
    // Cannot touch an Admin account
    expect(() =>
      assertCanModifyTargetUser({
        actorUserId: 'mgr-1',
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['users.manage', 'pos.access'],
        targetUserId: 'admin-1',
        targetCurrentRoleKey: 'admin',
        targetNextRoleKey: 'admin',
        targetNextRolePermissions: [],
        roleChanged: false,
      }),
    ).toThrow(AppError);

    // Cannot change own role
    expect(() =>
      assertCanModifyTargetUser({
        actorUserId: 'mgr-1',
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['users.manage', 'pos.access'],
        targetUserId: 'mgr-1',
        targetCurrentRoleKey: 'manager',
        targetNextRoleKey: 'cashier',
        targetNextRolePermissions: ['pos.access'],
        roleChanged: true,
      }),
    ).toThrow(AppError);

    // Cannot promote another user to admin
    expect(() =>
      assertCanModifyTargetUser({
        actorUserId: 'mgr-1',
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['users.manage', 'pos.access'],
        targetUserId: 'cashier-1',
        targetCurrentRoleKey: 'cashier',
        targetNextRoleKey: 'admin',
        targetNextRolePermissions: ['users.manage'],
        roleChanged: true,
      }),
    ).toThrow(AppError);

    // Can update profile fields on a non-admin user
    expect(() =>
      assertCanModifyTargetUser({
        actorUserId: 'mgr-1',
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['users.manage', 'pos.access'],
        targetUserId: 'cashier-1',
        targetCurrentRoleKey: 'cashier',
        targetNextRoleKey: 'cashier',
        targetNextRolePermissions: [],
        roleChanged: false,
      }),
    ).not.toThrow();
  });

  it('blocks non-Admin users from resetting Admin passwords', () => {
    expect(() =>
      assertCanResetTargetPassword({
        actorRoleKey: 'manager',
        targetRoleKey: 'admin',
      }),
    ).toThrow(AppError);

    expect(() =>
      assertCanResetTargetPassword({
        actorRoleKey: 'manager',
        targetRoleKey: 'cashier',
      }),
    ).not.toThrow();

    expect(() =>
      assertCanResetTargetPassword({
        actorRoleKey: 'admin',
        targetRoleKey: 'admin',
      }),
    ).not.toThrow();
  });

  it('prevents non-Admin roles.manage holders from modifying Admin role or unheld permissions', () => {
    expect(() =>
      assertCanModifyRolePermissions({
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['roles.manage', 'pos.access'],
        targetRoleKey: 'admin',
        existingRolePermissions: ['roles.manage', 'users.manage'],
        requestedRolePermissions: ['roles.manage', 'users.manage'],
      }),
    ).toThrow(AppError);

    // Cannot grant unheld permission
    expect(() =>
      assertCanModifyRolePermissions({
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['roles.manage', 'pos.access'],
        targetRoleKey: 'cashier',
        existingRolePermissions: ['pos.access'],
        requestedRolePermissions: ['pos.access', 'finance.post'],
      }),
    ).toThrow(AppError);

    // Cannot alter a role that already holds permissions actor lacks
    expect(() =>
      assertCanModifyRolePermissions({
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['roles.manage', 'pos.access'],
        targetRoleKey: 'accountant',
        existingRolePermissions: ['finance.post'],
        requestedRolePermissions: ['pos.access'],
      }),
    ).toThrow(AppError);

    // Allowed when both existing and requested permissions are subsets of actor permissions
    expect(() =>
      assertCanModifyRolePermissions({
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['roles.manage', 'pos.access', 'reports.view'],
        targetRoleKey: 'cashier',
        existingRolePermissions: ['pos.access'],
        requestedRolePermissions: ['pos.access', 'reports.view'],
      }),
    ).not.toThrow();
  });

  it('enforces user override escalation guards for Admin targets, self-grants, and unheld permissions', () => {
    expect(() =>
      assertCanUpsertUserOverride({
        actorUserId: 'mgr-1',
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['roles.manage', 'pos.access'],
        targetUserId: 'admin-1',
        targetRoleKey: 'admin',
        permissionKey: 'pos.access',
        effect: 'DENY',
      }),
    ).toThrow(AppError);

    expect(() =>
      assertCanUpsertUserOverride({
        actorUserId: 'mgr-1',
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['roles.manage', 'pos.access'],
        targetUserId: 'mgr-1',
        targetRoleKey: 'manager',
        permissionKey: 'pos.access',
        effect: 'ALLOW',
      }),
    ).toThrow(AppError);

    expect(() =>
      assertCanUpsertUserOverride({
        actorUserId: 'mgr-1',
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['roles.manage', 'pos.access'],
        targetUserId: 'cashier-1',
        targetRoleKey: 'cashier',
        permissionKey: 'finance.post',
        effect: 'ALLOW',
      }),
    ).toThrow(AppError);

    expect(() =>
      assertCanUpsertUserOverride({
        actorUserId: 'mgr-1',
        actorRoleKey: 'manager',
        actorEffectivePermissions: ['roles.manage', 'pos.access'],
        targetUserId: 'cashier-1',
        targetRoleKey: 'cashier',
        permissionKey: 'pos.access',
        effect: 'ALLOW',
      }),
    ).not.toThrow();
  });

  it('plans minimal non-destructive role permission diffs', () => {
    expect(planRolePermissionDiff(['p1', 'p2', 'p3'], ['p2', 'p3', 'p4', 'p4'])).toEqual({
      toAdd: ['p4'],
      toRemove: ['p1'],
    });

    expect(planRolePermissionDiff(['p1', 'p2'], ['p2', 'p1'])).toEqual({
      toAdd: [],
      toRemove: [],
    });
  });
});
