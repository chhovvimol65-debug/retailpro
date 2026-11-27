import { redactSensitiveData } from '@/src/lib/logging/logger';

export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'DELETE'
  | 'SOFT_DELETE'
  | 'LOGIN'
  | 'LOGIN_FAILED'
  | 'LOGOUT'
  | 'PASSWORD_CHANGE'
  | 'SALE'
  | 'PURCHASE'
  | 'PAYMENT'
  | 'STOCK_ADJUSTMENT'
  | 'PRICE_CHANGE'
  | 'DISCOUNT_CHANGE'
  | 'PERMISSION_CHANGE'
  | 'EXPENSE_APPROVAL'
  | 'CREDIT_LIMIT_CHANGE'
  | 'FX_CHANGE'
  | 'SETTINGS_CHANGE'
  | 'SESSION_REVOKE'
  | 'REPORT_EXPORT'
  | 'FILE_UPLOAD'
  | 'BACKUP_CREATE'
  | 'BACKUP_RESTORE';

export interface AuditLogInput {
  actorUserId: string | null;
  action: AuditAction;
  module: string;
  recordId: string;
  beforeValue?: unknown;
  afterValue?: unknown;
  metadata?: Record<string, unknown>;
}

export function buildImmutableAuditRecord(input: AuditLogInput) {
  return {
    actor_user_id: input.actorUserId,
    action: input.action,
    module: input.module,
    record_id: input.recordId,
    before_value: input.beforeValue === undefined ? null : redactSensitiveData(input.beforeValue),
    after_value: input.afterValue === undefined ? null : redactSensitiveData(input.afterValue),
    metadata: input.metadata ? redactSensitiveData(input.metadata) : {},
  };
}
