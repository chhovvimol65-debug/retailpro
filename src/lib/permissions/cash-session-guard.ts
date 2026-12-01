import type { SupabaseClient } from '@supabase/supabase-js';
import { AppError } from '@/src/lib/errors/app-error';
import type { PaymentScope, PermissionKey } from '@/src/types/domain';

export async function assertOwnedOpenCashSession(params: {
  adminClient: SupabaseClient;
  cashSessionId: string | null;
  actorUserId: string;
  requireCashSession: boolean;
  missingSessionMessageEn?: string;
  missingSessionMessageKm?: string;
}): Promise<void> {
  if (!params.cashSessionId) {
    if (params.requireCashSession) {
      throw new AppError('VALIDATION_FAILED', {
        details: {
          cashSessionId: [
            params.missingSessionMessageEn ??
              'An open cash session belonging to your account is required for CASH transactions.',
          ],
        },
        messages: {
          en:
            params.missingSessionMessageEn ??
            'An open cash session belonging to your account is required for CASH transactions.',
          km:
            params.missingSessionMessageKm ??
            'តម្រូវឱ្យមានវគ្គសាច់ប្រាក់ដែលកំពុងបើករបស់គណនីអ្នកសម្រាប់ប្រតិបត្តិការសាច់ប្រាក់។',
        },
      });
    }
    return;
  }

  const { data: sessionRow, error } = await params.adminClient
    .from('cash_sessions')
    .select('id, status, opened_by')
    .eq('id', params.cashSessionId)
    .maybeSingle();

  if (error) {
    throw new AppError('INTERNAL_ERROR', { cause: error });
  }

  if (!sessionRow || sessionRow.status !== 'OPEN') {
    throw new AppError('CASH_SESSION_CLOSED');
  }

  if (sessionRow.opened_by !== params.actorUserId) {
    throw new AppError('AUTH_FORBIDDEN', {
      messages: {
        en: 'You cannot record transactions against a cash session opened by another user.',
        km: 'អ្នកមិនអាចកត់ត្រាប្រតិបត្តិការចូលក្នុងវគ្គសាច់ប្រាក់ដែលបើកដោយអ្នកប្រើផ្សេងបានទេ។',
      },
    });
  }
}

export function canDisburseSupplierPayment(
  effectivePermissions: readonly PermissionKey[],
): boolean {
  const perms = new Set<PermissionKey>(effectivePermissions);
  return (
    perms.has('payments.supplier.create') ||
    perms.has('purchases.approve') ||
    perms.has('expenses.approve')
  );
}

const VALID_PAYMENT_SCOPES: readonly PaymentScope[] = [
  'CUSTOMER_RECEIPT',
  'SUPPLIER_PAYABLE',
  'EXPENSE_PAYMENT',
  'SHIPPING_PAYMENT',
];

export function getAllowedPaymentScopes(
  effectivePermissions: readonly PermissionKey[],
): PaymentScope[] {
  const perms = new Set<PermissionKey>(effectivePermissions);
  const allowed: PaymentScope[] = [];

  if (perms.has('pos.access') || perms.has('reports.view') || perms.has('settings.manage')) {
    allowed.push('CUSTOMER_RECEIPT');
  }

  if (
    perms.has('purchases.view') ||
    perms.has('purchases.approve') ||
    perms.has('payments.supplier.create') ||
    perms.has('reports.view') ||
    perms.has('settings.manage')
  ) {
    allowed.push('SUPPLIER_PAYABLE', 'SHIPPING_PAYMENT');
  }

  if (
    perms.has('expenses.create') ||
    perms.has('expenses.approve') ||
    perms.has('reports.view') ||
    perms.has('settings.manage')
  ) {
    allowed.push('EXPENSE_PAYMENT');
  }

  return allowed;
}

export function assertCanReadPaymentScope(
  effectivePermissions: readonly PermissionKey[],
  requestedScope?: string | null,
): PaymentScope[] {
  const allowed = getAllowedPaymentScopes(effectivePermissions);
  if (allowed.length === 0) {
    throw new AppError('AUTH_FORBIDDEN');
  }

  if (requestedScope && requestedScope.trim().length > 0) {
    const normalized = requestedScope.trim() as PaymentScope;
    if (!VALID_PAYMENT_SCOPES.includes(normalized)) {
      throw new AppError('VALIDATION_FAILED', {
        details: { scope: ['Invalid payment scope filter.'] },
      });
    }
    if (!allowed.includes(normalized)) {
      throw new AppError('AUTH_FORBIDDEN', {
        messages: {
          en: 'You do not have permission to view payments for this scope.',
          km: 'អ្នកមិនមានសិទ្ធិមើលប្រវត្តិទូទាត់សម្រាប់ប្រភេទនេះទេ។',
        },
      });
    }
    return [normalized];
  }

  return allowed;
}
