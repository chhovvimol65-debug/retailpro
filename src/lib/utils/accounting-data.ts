import { AppError } from '@/src/lib/errors/app-error';
import { canViewAllCashSessions } from '@/src/lib/permissions/rbac';
import {
  fetchAllPaginated,
  fetchInChunks,
  normalizePhnomPenhDateRangeFilter,
} from '@/src/lib/supabase/query-helpers';
import type { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { toPhnomPenhDateStr } from '@/src/lib/utils/analytics';
import {
  type BalanceSheetAccountInput,
  type CashFlowEntryInput,
  type CashFlowLineInput,
  computeBalanceSheetStatement,
  computeCashFlowStatement,
  computeCashSessionXZSummary,
  type JournalLineAmountInput,
} from '@/src/lib/utils/accounting-statements';
import type {
  BalanceSheetStatement,
  CashFlowStatement,
  CashSessionXZReport,
  PermissionKey,
} from '@/src/types/domain';

type AdminSupabaseClient = ReturnType<typeof createServerAdminSupabaseClient>;

function extractEntryDate(rel: unknown): string {
  const obj = Array.isArray(rel) ? rel[0] : rel;
  if (obj && typeof obj === 'object' && 'entry_date' in obj) {
    return String((obj as { entry_date?: unknown }).entry_date ?? '').slice(0, 10);
  }
  return '';
}

export async function fetchBalanceSheetData(params: {
  adminClient: AdminSupabaseClient;
  asOfDate?: string | null;
}): Promise<BalanceSheetStatement> {
  const normalized = normalizePhnomPenhDateRangeFilter(null, params.asOfDate ?? null);
  const effectiveAsOf = normalized.toDate ?? toPhnomPenhDateStr(new Date());

  const [accounts, rawLines] = await Promise.all([
    fetchAllPaginated<BalanceSheetAccountInput>((from, to) =>
      params.adminClient
        .from('ledger_accounts')
        .select('code, name_en, name_km, account_type, normal_balance, is_active')
        .order('code', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated<
      JournalLineAmountInput & {
        id?: string;
        journal_entries?: { entry_date?: string } | Array<{ entry_date?: string }> | null;
      }
    >((from, to) => {
      let q = params.adminClient
        .from('journal_lines')
        .select('id, account_code, debit_usd, credit_usd, journal_entries!inner(entry_date)')
        .order('id', { ascending: true });
      if (effectiveAsOf) {
        q = q.lte('journal_entries.entry_date', effectiveAsOf);
      }
      return q.range(from, to);
    }),
  ]);

  // Defensive post-filter on embedded entry_date (guards test mocks or edge joins)
  const filteredLines = rawLines.filter((ln) => {
    const dt = extractEntryDate(ln.journal_entries);
    return !dt || dt <= effectiveAsOf;
  });

  return computeBalanceSheetStatement({
    asOfDate: effectiveAsOf,
    accounts,
    lines: filteredLines,
  });
}

export async function fetchCashFlowData(params: {
  adminClient: AdminSupabaseClient;
  from?: string | null;
  to?: string | null;
}): Promise<CashFlowStatement> {
  const today = toPhnomPenhDateStr(new Date());
  const defaultFrom = `${today.slice(0, 7)}-01`;
  const normalized = normalizePhnomPenhDateRangeFilter(
    params.from || defaultFrom,
    params.to || today,
  );
  const fromDate = normalized.fromDate ?? defaultFrom;
  const toDate = normalized.toDate ?? today;

  const [settingsRes, accounts, rawEntries] = await Promise.all([
    params.adminClient
      .from('system_settings')
      .select('default_fx_rate_usd_to_khr')
      .eq('id', 1)
      .maybeSingle(),
    fetchAllPaginated<BalanceSheetAccountInput>((fromIdx, toIdx) =>
      params.adminClient
        .from('ledger_accounts')
        .select('code, name_en, name_km, account_type, normal_balance, is_active')
        .order('code', { ascending: true })
        .range(fromIdx, toIdx),
    ),
    fetchAllPaginated<CashFlowEntryInput>((fromIdx, toIdx) => {
      let q = params.adminClient
        .from('journal_entries')
        .select('id, entry_number, entry_date, source_type, reference_number, description, fx_rate_snapshot')
        .order('entry_date', { ascending: true })
        .order('id', { ascending: true });
      if (toDate) q = q.lte('entry_date', toDate);
      return q.range(fromIdx, toIdx);
    }),
  ]);

  const entries = rawEntries.filter((e) => {
    const dt = String(e.entry_date ?? '').slice(0, 10);
    return Boolean(dt) && dt <= toDate;
  });

  const entryIds = entries.map((e) => e.id).filter(Boolean);
  const lines =
    entryIds.length > 0
      ? await fetchInChunks<CashFlowLineInput, string>(entryIds, (ids) =>
          params.adminClient
            .from('journal_lines')
            .select('id, journal_entry_id, account_code, debit_usd, credit_usd')
            .in('journal_entry_id', ids),
        )
      : [];

  const defaultFx = Number(
    (settingsRes.data as { default_fx_rate_usd_to_khr?: number | null } | null)
      ?.default_fx_rate_usd_to_khr ?? 4100,
  );

  return computeCashFlowStatement({
    fromDate,
    toDate,
    defaultFxRateUsdToKhr: defaultFx > 0 ? defaultFx : 4100,
    accounts,
    entries,
    lines,
  });
}

export async function fetchCashSessionXZReport(params: {
  adminClient: AdminSupabaseClient;
  sessionId: string;
  actorUserId: string;
  effectivePermissions: PermissionKey[];
}): Promise<CashSessionXZReport> {
  const { data: sessionRow, error: sessErr } = await params.adminClient
    .from('cash_sessions')
    .select('*')
    .eq('id', params.sessionId)
    .maybeSingle();

  if (sessErr) throw sessErr;
  if (!sessionRow) throw new AppError('NOT_FOUND');

  const canViewAll = canViewAllCashSessions(params.effectivePermissions);
  if (sessionRow.opened_by !== params.actorUserId && !canViewAll) {
    throw new AppError('AUTH_FORBIDDEN', {
      messages: {
        en: 'You do not have permission to view another cashier’s cash session report.',
        km: 'អ្នកមិនមានសិទ្ធិមើលរបាយការណ៍វគ្គសាច់ប្រាក់របស់អ្នកគិតលុយផ្សេងទេ។',
      },
    });
  }

  const actorIds = Array.from(
    new Set(
      [sessionRow.opened_by, sessionRow.closed_by, sessionRow.reviewed_by].filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      ),
    ),
  );

  const [
    registerRes,
    sysRes,
    paymentMethods,
    actorProfiles,
    sales,
    salePayments,
    receiptPayments,
    salesReturns,
  ] = await Promise.all([
    params.adminClient
      .from('cash_registers')
      .select('id, code, name_en, name_km')
      .eq('id', sessionRow.register_id)
      .maybeSingle(),
    params.adminClient
      .from('system_settings')
      .select(
        'store_name_en, store_name_km, store_phone, store_address_en, store_address_km, receipt_paper_width_mm, default_fx_rate_usd_to_khr',
      )
      .eq('id', 1)
      .maybeSingle(),
    fetchAllPaginated<{ code: string; name_en: string; name_km: string }>((from, to) =>
      params.adminClient
        .from('payment_methods')
        .select('id, code, name_en, name_km')
        .order('code', { ascending: true })
        .range(from, to),
    ),
    actorIds.length > 0
      ? fetchInChunks<
          {
            id: string;
            full_name_en?: string | null;
            full_name_km?: string | null;
            email?: string | null;
            username?: string | null;
          },
          string
        >(actorIds, (ids) =>
          params.adminClient
            .from('user_profiles')
            .select('id, full_name_en, full_name_km, email, username')
            .in('id', ids),
        )
      : Promise.resolve([]),
    fetchAllPaginated<{
      id: string;
      status: string;
      discount_usd: number | null;
      total_usd: number | null;
    }>((from, to) =>
      params.adminClient
        .from('sales')
        .select('id, status, discount_usd, total_usd')
        .eq('cash_session_id', params.sessionId)
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated<{
      id: string;
      payment_method: string;
      currency_code: string;
      amount_original: number | null;
      amount_usd: number | null;
    }>((from, to) =>
      params.adminClient
        .from('sale_payments')
        .select('id, payment_method, currency_code, amount_original, amount_usd')
        .eq('cash_session_id', params.sessionId)
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated<{
      id: string;
      status: string;
      payment_scope?: string | null;
    }>((from, to) =>
      params.adminClient
        .from('payments')
        .select('id, status, payment_scope')
        .eq('cash_session_id', params.sessionId)
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated<{
      id: string;
      inspection_status?: string | null;
      total_refund_usd: number | null;
      total_debt_reduction_usd: number | null;
    }>((from, to) =>
      params.adminClient
        .from('sales_returns')
        .select('id, inspection_status, total_refund_usd, total_debt_reduction_usd')
        .eq('cash_session_id', params.sessionId)
        .order('id', { ascending: true })
        .range(from, to),
    ),
  ]);

  const paymentIds = receiptPayments.map((p) => p.id).filter(Boolean);
  const receiptTenders =
    paymentIds.length > 0
      ? await fetchInChunks<
          {
            payment_id: string;
            payment_method_code: string;
            currency_code: string;
            amount_original: number | null;
            amount_usd: number | null;
          },
          string
        >(paymentIds, (ids) =>
          params.adminClient
            .from('payment_tenders')
            .select('payment_id, payment_method_code, currency_code, amount_original, amount_usd')
            .in('payment_id', ids),
        )
      : [];

  const profileMap = new Map(actorProfiles.map((p) => [p.id, p]));
  const nameOf = (uid: string | null | undefined): string | null => {
    if (!uid) return null;
    const p = profileMap.get(uid);
    return p?.full_name_en ?? p?.email ?? p?.username ?? uid.slice(0, 8);
  };

  const sysRow = (sysRes.data ?? {}) as {
    store_name_en?: string | null;
    store_name_km?: string | null;
    store_phone?: string | null;
    store_address_en?: string | null;
    store_address_km?: string | null;
    receipt_paper_width_mm?: number | null;
    default_fx_rate_usd_to_khr?: number | null;
  };
  const regRow = (registerRes.data ?? {}) as {
    code?: string | null;
    name_en?: string | null;
    name_km?: string | null;
  };

  return computeCashSessionXZSummary({
    session: sessionRow,
    register: {
      code: regRow.code ?? 'REG',
      name_en: regRow.name_en ?? 'Cash Register',
      name_km: regRow.name_km ?? 'បញ្ជរគិតលុយ',
    },
    actors: {
      openedByName: nameOf(sessionRow.opened_by) ?? 'Cashier',
      closedByName: nameOf(sessionRow.closed_by),
      reviewedByName: nameOf(sessionRow.reviewed_by),
    },
    store: {
      nameEn: sysRow.store_name_en ?? 'RetailPro Store',
      nameKm: sysRow.store_name_km ?? 'ហាង RetailPro',
      phone: sysRow.store_phone ?? null,
      addressEn: sysRow.store_address_en ?? null,
      addressKm: sysRow.store_address_km ?? null,
      paperWidthMm: sysRow.receipt_paper_width_mm === 58 ? 58 : 80,
      exchangeRateUsdToKhr: Number(sysRow.default_fx_rate_usd_to_khr ?? 4100) || 4100,
    },
    paymentMethods,
    sales,
    salePayments,
    receiptPayments,
    receiptTenders,
    salesReturns,
  });
}
