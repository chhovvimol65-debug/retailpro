import { AppError } from '@/src/lib/errors/app-error';
import type { PermissionKey, UserOverrideEffect } from '@/src/types/domain';

function forbiddenEscalation(en: string, km: string): AppError {
  return new AppError('AUTH_FORBIDDEN', {
    messages: { en, km },
  });
}

function actorHasAllPermissions(
  actorEffectivePermissions: readonly PermissionKey[],
  requiredPermissions: readonly string[],
): boolean {
  const actorSet = new Set<string>(actorEffectivePermissions);
  return requiredPermissions.every((perm) => actorSet.has(perm));
}

export function assertCanAssignRole(params: {
  actorRoleKey: string;
  actorEffectivePermissions: readonly PermissionKey[];
  targetRoleKey: string;
  targetRolePermissions: readonly string[];
}): void {
  if (params.actorRoleKey === 'admin') {
    return;
  }

  if (params.targetRoleKey === 'admin') {
    throw forbiddenEscalation(
      'Only an Admin can assign the Admin role or create Admin accounts.',
      'មានតែគណនី Admin ប៉ុណ្ណោះដែលអាចបង្កើត ឬផ្តល់តួនាទី Admin បាន។',
    );
  }

  if (!actorHasAllPermissions(params.actorEffectivePermissions, params.targetRolePermissions)) {
    throw forbiddenEscalation(
      'You cannot assign a role containing permissions you do not hold.',
      'អ្នកមិនអាចផ្តល់តួនាទីដែលមានសិទ្ធិលើសពីសិទ្ធិផ្ទាល់ខ្លួនរបស់អ្នកបានទេ។',
    );
  }
}

export function assertCanModifyTargetUser(params: {
  actorUserId: string;
  actorRoleKey: string;
  actorEffectivePermissions: readonly PermissionKey[];
  targetUserId: string;
  targetCurrentRoleKey: string;
  targetNextRoleKey: string;
  targetNextRolePermissions: readonly string[];
  roleChanged: boolean;
}): void {
  if (params.actorRoleKey === 'admin') {
    return;
  }

  if (params.targetCurrentRoleKey === 'admin') {
    throw forbiddenEscalation(
      'Only an Admin can modify an Admin account.',
      'មានតែគណនី Admin ប៉ុណ្ណោះដែលអាចកែប្រែគណនី Admin បាន។',
    );
  }

  if (params.roleChanged) {
    if (params.targetUserId === params.actorUserId) {
      throw forbiddenEscalation(
        'Non-Admin users cannot change their own role.',
        'អ្នកប្រើប្រាស់ក្រៅពី Admin មិនអាចកែតួនាទីរបស់ខ្លួនឯងបានទេ។',
      );
    }

    assertCanAssignRole({
      actorRoleKey: params.actorRoleKey,
      actorEffectivePermissions: params.actorEffectivePermissions,
      targetRoleKey: params.targetNextRoleKey,
      targetRolePermissions: params.targetNextRolePermissions,
    });
  }
}

export function assertCanResetTargetPassword(params: {
  actorRoleKey: string;
  targetRoleKey: string;
}): void {
  if (params.actorRoleKey === 'admin') {
    return;
  }

  if (params.targetRoleKey === 'admin') {
    throw forbiddenEscalation(
      'Only an Admin can reset an Admin account password.',
      'មានតែគណនី Admin ប៉ុណ្ណោះដែលអាចកំណត់ពាក្យសម្ងាត់របស់ Admin ឡើងវិញបាន។',
    );
  }
}

export function assertCanModifyRolePermissions(params: {
  actorRoleKey: string;
  actorEffectivePermissions: readonly PermissionKey[];
  targetRoleKey: string;
  existingRolePermissions: readonly string[];
  requestedRolePermissions: readonly string[];
}): void {
  if (params.actorRoleKey === 'admin') {
    return;
  }

  if (params.targetRoleKey === 'admin') {
    throw forbiddenEscalation(
      'Only an Admin can modify the Admin role permissions.',
      'មានតែគណនី Admin ប៉ុណ្ណោះដែលអាចកែសិទ្ធិរបស់តួនាទី Admin បាន។',
    );
  }

  if (!actorHasAllPermissions(params.actorEffectivePermissions, params.existingRolePermissions)) {
    throw forbiddenEscalation(
      'You cannot modify a role that includes permissions you do not hold.',
      'អ្នកមិនអាចកែប្រែតួនាទីដែលមានសិទ្ធិខ្ពស់ជាងសិទ្ធិផ្ទាល់ខ្លួនរបស់អ្នកបានទេ។',
    );
  }

  if (!actorHasAllPermissions(params.actorEffectivePermissions, params.requestedRolePermissions)) {
    throw forbiddenEscalation(
      'You cannot grant role permissions that you do not hold.',
      'អ្នកមិនអាចផ្តល់សិទ្ធិដែលខ្លួនអ្នកផ្ទាល់មិនមានទៅឱ្យតួនាទីណាមួយបានទេ។',
    );
  }
}

export function assertCanUpsertUserOverride(params: {
  actorUserId: string;
  actorRoleKey: string;
  actorEffectivePermissions: readonly PermissionKey[];
  targetUserId: string;
  targetRoleKey: string;
  permissionKey: string;
  effect: 'INHERIT' | UserOverrideEffect;
}): void {
  if (params.actorRoleKey === 'admin') {
    return;
  }

  if (params.targetRoleKey === 'admin') {
    throw forbiddenEscalation(
      'Only an Admin can modify permission overrides for an Admin account.',
      'មានតែគណនី Admin ប៉ុណ្ណោះដែលអាចកែសិទ្ធិពិសេសរបស់គណនី Admin បាន។',
    );
  }

  if (params.targetUserId === params.actorUserId && params.effect === 'ALLOW') {
    throw forbiddenEscalation(
      'Non-Admin users cannot grant permission overrides to themselves.',
      'អ្នកប្រើប្រាស់ក្រៅពី Admin មិនអាចផ្តល់សិទ្ធិបន្ថែមឱ្យខ្លួនឯងបានទេ។',
    );
  }

  if (
    params.effect === 'ALLOW' &&
    !actorHasAllPermissions(params.actorEffectivePermissions, [params.permissionKey])
  ) {
    throw forbiddenEscalation(
      'You cannot grant a permission override that you do not hold.',
      'អ្នកមិនអាចផ្តល់សិទ្ធិពិសេសដែលខ្លួនអ្នកផ្ទាល់មិនមានបានទេ។',
    );
  }
}

export function planRolePermissionDiff(
  existingPermissionIds: readonly string[],
  desiredPermissionIds: readonly string[],
): { toAdd: string[]; toRemove: string[] } {
  const existingSet = new Set(existingPermissionIds);
  const desiredSet = new Set(desiredPermissionIds);

  const toAdd = Array.from(desiredSet).filter((id) => !existingSet.has(id));
  const toRemove = Array.from(existingSet).filter((id) => !desiredSet.has(id));

  return { toAdd, toRemove };
}
