import { AppError } from '@/src/lib/errors/app-error';
import type {
  DefaultRoleKey,
  PermissionKey,
  UserPermissionOverride,
} from '@/src/types/domain';

export interface PermissionDefinition {
  key: PermissionKey;
  module: string;
  labelEn: string;
  labelKm: string;
}

export const PERMISSION_CATALOG: readonly PermissionDefinition[] = [
  { key: 'dashboard.view', module: 'dashboard', labelEn: 'View Dashboard', labelKm: 'មើលផ្ទាំងគ្រប់គ្រង' },
  { key: 'products.view', module: 'products', labelEn: 'View Products', labelKm: 'មើលទំនិញ' },
  { key: 'products.create', module: 'products', labelEn: 'Create Products', labelKm: 'បង្កើតទំនិញ' },
  { key: 'products.edit', module: 'products', labelEn: 'Edit Products', labelKm: 'កែប្រែទំនិញ' },
  { key: 'products.delete', module: 'products', labelEn: 'Deactivate Products', labelKm: 'បិទដំណើរការទំនិញ' },
  { key: 'inventory.view', module: 'inventory', labelEn: 'View Inventory', labelKm: 'មើលស្តុក' },
  { key: 'inventory.adjust', module: 'inventory', labelEn: 'Request Stock Adjustment', labelKm: 'ស្នើសុំកែតម្រូវស្តុក' },
  { key: 'inventory.approve', module: 'inventory', labelEn: 'Approve Stock Adjustment', labelKm: 'អនុម័តកែតម្រូវស្តុក' },
  { key: 'purchases.view', module: 'purchases', labelEn: 'View Purchases', labelKm: 'មើលការបញ្ជាទិញ' },
  { key: 'purchases.create', module: 'purchases', labelEn: 'Create Purchase Orders', labelKm: 'បង្កើតការបញ្ជាទិញ' },
  { key: 'purchases.approve', module: 'purchases', labelEn: 'Approve Purchase Orders', labelKm: 'អនុម័តការបញ្ជាទិញ' },
  { key: 'pos.access', module: 'pos', labelEn: 'Access POS Checkout', labelKm: 'ប្រើប្រាស់ POS' },
  { key: 'pos.discount', module: 'pos', labelEn: 'Apply POS Discounts', labelKm: 'ផ្តល់ការបញ្ចុះតម្លៃ POS' },
  { key: 'sales.void', module: 'sales', labelEn: 'Void Sales Invoices', labelKm: 'បោះបង់វិក្កយបត្រលក់' },
  { key: 'cod.waybill.manage', module: 'sales', labelEn: 'Manage Courier Waybills & Tracking', labelKm: 'គ្រប់គ្រងប័ណ្ណដឹកជញ្ជូន និងការតាមដាន' },
  { key: 'cod.variance.approve', module: 'sales', labelEn: 'Approve Courier Payout Variances & AI Reviews', labelKm: 'អនុម័តភាពខុសគ្នានៃការទូទាត់ COD និងប័ណ្ណដឹកជញ្ជូន AI' },
  { key: 'cod.received.confirm', module: 'sales', labelEn: 'Confirm COD Recipient Received / Not Received', labelKm: 'បញ្ជាក់អ្នកទទួលបានទទួលប្រាក់ COD ឬមិនបានទទួល/ត្រឡប់វិញ' },
  { key: 'expenses.create', module: 'expenses', labelEn: 'Create Expenses', labelKm: 'បង្កើតចំណាយ' },
  { key: 'expenses.approve', module: 'expenses', labelEn: 'Approve Expenses', labelKm: 'អនុម័តចំណាយ' },
  { key: 'payments.supplier.create', module: 'finance', labelEn: 'Pay Suppliers & Shipping', labelKm: 'ទូទាត់ប្រាក់អ្នកផ្គត់ផ្គង់ និងដឹកជញ្ជូន' },
  { key: 'reports.view', module: 'reports', labelEn: 'View Financial Reports', labelKm: 'មើលរបាយការណ៍ហិរញ្ញវត្ថុ' },
  { key: 'reports.export', module: 'reports', labelEn: 'Export PDF & Excel', labelKm: 'នាំចេញ PDF និង Excel' },
  { key: 'users.manage', module: 'users', labelEn: 'Manage Users', labelKm: 'គ្រប់គ្រងអ្នកប្រើប្រាស់' },
  { key: 'roles.manage', module: 'roles', labelEn: 'Manage Roles & Permissions', labelKm: 'គ្រប់គ្រងតួនាទី និងសិទ្ធិ' },
  { key: 'settings.manage', module: 'settings', labelEn: 'Manage System Settings', labelKm: 'គ្រប់គ្រងការកំណត់ប្រព័ន្ធ' },
  { key: 'audit.view', module: 'audit', labelEn: 'View Audit Logs', labelKm: 'មើលកំណត់ត្រាសវនកម្ម' },
  { key: 'backups.manage', module: 'backups', labelEn: 'Manage Backups', labelKm: 'គ្រប់គ្រងការបម្រុងទុក' },
] as const;

export const DEFAULT_ROLE_PERMISSIONS: Record<DefaultRoleKey, readonly PermissionKey[]> = {
  admin: PERMISSION_CATALOG.map((p) => p.key),
  manager: [
    'dashboard.view',
    'products.view',
    'products.create',
    'products.edit',
    'inventory.view',
    'inventory.adjust',
    'inventory.approve',
    'purchases.view',
    'purchases.create',
    'purchases.approve',
    'pos.access',
    'pos.discount',
    'sales.void',
    'cod.waybill.manage',
    'cod.variance.approve',
    'cod.received.confirm',
    'expenses.create',
    'expenses.approve',
    'payments.supplier.create',
    'reports.view',
    'reports.export',
    'audit.view',
  ],
  cashier: ['dashboard.view', 'products.view', 'inventory.view', 'pos.access', 'cod.waybill.manage'],
  stock_keeper: [
    'dashboard.view',
    'products.view',
    'products.create',
    'products.edit',
    'inventory.view',
    'inventory.adjust',
    'purchases.view',
    'purchases.create',
    'cod.waybill.manage',
  ],
};

export type PermissionResolutionSource =
  | 'USER_DENY'
  | 'USER_ALLOW'
  | 'ROLE_ALLOW'
  | 'DEFAULT_DENY';

export interface PermissionEvaluationResult {
  allowed: boolean;
  source: PermissionResolutionSource;
}

/**
 * Evaluates effective permission using strict precedence:
 * Explicit User Deny > Explicit User Allow > Role Permission > Default Deny.
 */
export function evaluatePermission(
  rolePermissions: readonly PermissionKey[],
  userOverrides: readonly UserPermissionOverride[],
  targetPermission: PermissionKey,
): PermissionEvaluationResult {
  const userDeny = userOverrides.find(
    (entry) => entry.permissionKey === targetPermission && entry.effect === 'DENY',
  );
  if (userDeny) {
    return { allowed: false, source: 'USER_DENY' };
  }

  const userAllow = userOverrides.find(
    (entry) => entry.permissionKey === targetPermission && entry.effect === 'ALLOW',
  );
  if (userAllow) {
    return { allowed: true, source: 'USER_ALLOW' };
  }

  if (rolePermissions.includes(targetPermission)) {
    return { allowed: true, source: 'ROLE_ALLOW' };
  }

  return { allowed: false, source: 'DEFAULT_DENY' };
}

/**
 * Prevents deactivating or stripping Admin role from the final active Admin account.
 */
export function assertNotLastActiveAdmin(params: {
  targetIsCurrentlyActiveAdmin: boolean;
  targetWillRemainActiveAdmin: boolean;
  totalActiveAdmins: number;
}): void {
  if (
    params.targetIsCurrentlyActiveAdmin &&
    !params.targetWillRemainActiveAdmin &&
    params.totalActiveAdmins <= 1
  ) {
    throw new AppError('LAST_ADMIN_PROTECTED');
  }
}

/**
 * Determines whether the caller is authorized to view product/inventory cost data (WAC / unit cost).
 * Cashiers (products.view, inventory.view, pos.access) are excluded.
 */
export function canViewCostData(effectivePermissions: readonly string[]): boolean {
  return (
    effectivePermissions.includes('reports.view') ||
    effectivePermissions.includes('purchases.view') ||
    effectivePermissions.includes('inventory.approve') ||
    effectivePermissions.includes('inventory.adjust')
  );
}

/**
 * Determines whether the caller is authorized to view cash sessions opened by other staff members.
 * Matches cash session close-other & review policy (`sales.void`, `reports.view`, `settings.manage`).
 */
export function canViewAllCashSessions(effectivePermissions: readonly string[]): boolean {
  return (
    effectivePermissions.includes('sales.void') ||
    effectivePermissions.includes('reports.view') ||
    effectivePermissions.includes('settings.manage')
  );
}

/**
 * Determines whether the caller can manage COD delivery updates across all sellers' invoices.
 * Regular cashiers without supervisor/admin permissions may only update COD delivery status on their own invoices.
 */
export function canManageAllCodOrders(effectivePermissions: readonly string[]): boolean {
  return (
    effectivePermissions.includes('sales.void') ||
    effectivePermissions.includes('settings.manage')
  );
}

/**
 * Determines whether the caller holds the dedicated approval permission required to
 * acknowledge courier payout variances or approve DRAFT_AI / NEEDS_RESCAN waybills.
 * Does NOT rely on unrelated permissions such as sales.void or expenses.approve.
 */
export function canApproveCourierVariance(effectivePermissions: readonly string[]): boolean {
  return (
    effectivePermissions.includes('cod.variance.approve') ||
    effectivePermissions.includes('settings.manage')
  );
}

/**
 * Determines whether a manager/admin may confirm "Recipient received" or
 * "Not received / Returned" on COD parcels (`cod.received.confirm`).
 */
export function canConfirmCodReceived(effectivePermissions: readonly string[]): boolean {
  return effectivePermissions.includes('cod.received.confirm');
}
