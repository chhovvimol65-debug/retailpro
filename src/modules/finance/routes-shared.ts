import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { toPhnomPenhDateStr } from '@/src/lib/utils/analytics';
import type { AuthenticatedRequest } from '@/src/modules/auth/server-guard';
import { mapPostgresError, writePhase3Audit } from '@/src/modules/inventory/shared';
import type { AuditAction } from '@/src/services/audit-service';
import type { PermissionKey } from '@/src/types/domain';

export function assertAnyPermission(req: AuthenticatedRequest, allowed: PermissionKey[]): void {
  const perms = req.auth?.effectivePermissions ?? [];
  if (!allowed.some((p) => perms.includes(p))) {
    throw new AppError('AUTH_FORBIDDEN');
  }
}

export async function writeFinanceAudit(params: {
  actorUserId: string;
  actorEmail: string;
  action: AuditAction;
  event: string;
  module: string;
  recordId: string;
  beforeValue?: unknown;
  afterValue?: unknown;
}): Promise<void> {
  await writePhase3Audit({
    actorUserId: params.actorUserId,
    action: params.action,
    module: params.module,
    recordId: params.recordId,
    beforeValue: params.beforeValue,
    afterValue: params.afterValue,
    metadata: { event: params.event, actorEmail: params.actorEmail },
  });
}

export async function nextSequenceDoc(
  docType: 'CUSTOMER_PAYMENT' | 'SUPPLIER_PAYMENT' | 'EXPENSE',
): Promise<string> {
  const adminClient = createServerAdminSupabaseClient();
  const ppYear = Number(toPhnomPenhDateStr(new Date()).slice(0, 4));
  const { data, error } = await adminClient.rpc('generate_next_document_number', {
    p_document_type: docType,
    p_year: ppYear,
  });
  if (error || !data) {
    throw mapPostgresError(error);
  }
  return String(data);
}

export async function nextFinancePaymentDoc(prefix: string): Promise<string> {
  const adminClient = createServerAdminSupabaseClient();
  const ppYear = Number(toPhnomPenhDateStr(new Date()).slice(0, 4));
  const { data, error } = await adminClient.rpc('next_finance_doc_number', {
    p_prefix: prefix,
    p_seq_name: 'finance_payment_seq',
    p_year: ppYear,
  });
  if (error || !data) {
    throw mapPostgresError(error);
  }
  return String(data);
}

export function toIsoDate(value: string | null | undefined): string {
  return toPhnomPenhDateStr(value ?? new Date());
}
