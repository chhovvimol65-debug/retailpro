import { fromCents, roundUsd, toCents } from '@/src/lib/utils/currency';
import type { ApiHealthStatus } from '@/src/types/domain';

export interface JournalEntryCheckInput {
  id: string;
  entryNumber: string;
  status: string;
  lines: Array<{
    debitUsd: number;
    creditUsd: number;
  }>;
}

export interface JournalReconciliationResult {
  checkedEntries: number;
  postedEntries: number;
  unbalancedEntryIds: string[];
  unbalancedEntryNumbers: string[];
  emptyPostedEntryNumbers: string[];
  totalDebitUsd: number;
  totalCreditUsd: number;
  varianceUsd: number;
  balanced: boolean;
}

export interface InventoryBalanceCheckInput {
  variantId: string;
  locationId: string;
  stockCondition: 'AVAILABLE' | 'DAMAGED' | string;
  quantityPcs: number;
}

export interface InventoryMovementCheckInput {
  variantId: string;
  locationId: string;
  stockCondition: 'AVAILABLE' | 'DAMAGED' | string;
  quantityDeltaPcs: number;
}

export interface InventoryReconciliationResult {
  balanceRows: number;
  movementRows: number;
  negativeBalanceCount: number;
  totalAvailablePcs: number;
  totalDamagedPcs: number;
  movementMismatchCount: number;
  healthy: boolean;
}

export interface SaleBoundsCheckInput {
  id: string;
  invoiceNumber: string;
  status: string;
  totalUsd: number;
  paidUsd: number;
  outstandingUsd: number;
}

export interface PartyBalanceCheckInput {
  id: string;
  balanceUsd: number;
}

export interface SalesArApReconciliationResult {
  checkedSales: number;
  invalidSaleInvoices: string[];
  totalSalesUsd: number;
  totalPaidUsd: number;
  totalSaleOutstandingUsd: number;
  customerCount: number;
  negativeCustomerBalanceCount: number;
  totalCustomerReceivableUsd: number;
  supplierCount: number;
  negativeSupplierBalanceCount: number;
  totalSupplierPayableUsd: number;
  healthy: boolean;
}

export interface DeploymentReadinessInput {
  supabase: ApiHealthStatus['supabase'];
  documentSequenceCount: number;
  storagePolicyConfigured: boolean;
  defaultDashboardConfigured: boolean;
  activeBackupCount: number;
}

export interface DeploymentReadinessCheck {
  key: string;
  labelEn: string;
  labelKm: string;
  passed: boolean;
  detail: string;
}

export interface DeploymentReadinessResult {
  ready: boolean;
  passedCount: number;
  totalCount: number;
  checks: DeploymentReadinessCheck[];
}

const MONEY_TOLERANCE_CENTS = 2;

export function evaluateJournalReconciliation(
  entries: readonly JournalEntryCheckInput[],
): JournalReconciliationResult {
  let postedEntries = 0;
  let totalDebitCents = 0;
  let totalCreditCents = 0;
  const unbalancedEntryIds: string[] = [];
  const unbalancedEntryNumbers: string[] = [];
  const emptyPostedEntryNumbers: string[] = [];

  for (const entry of entries) {
    if (entry.status !== 'POSTED') continue;
    postedEntries += 1;

    if (!entry.lines || entry.lines.length === 0) {
      emptyPostedEntryNumbers.push(entry.entryNumber);
      unbalancedEntryIds.push(entry.id);
      unbalancedEntryNumbers.push(entry.entryNumber);
      continue;
    }

    let entryDebitCents = 0;
    let entryCreditCents = 0;
    for (const line of entry.lines) {
      entryDebitCents += toCents(Number(line.debitUsd || 0));
      entryCreditCents += toCents(Number(line.creditUsd || 0));
    }

    totalDebitCents += entryDebitCents;
    totalCreditCents += entryCreditCents;

    if (Math.abs(entryDebitCents - entryCreditCents) > MONEY_TOLERANCE_CENTS) {
      unbalancedEntryIds.push(entry.id);
      unbalancedEntryNumbers.push(entry.entryNumber);
    }
  }

  const varianceCents = totalDebitCents - totalCreditCents;
  const varianceUsd = fromCents(varianceCents);

  return {
    checkedEntries: entries.length,
    postedEntries,
    unbalancedEntryIds,
    unbalancedEntryNumbers,
    emptyPostedEntryNumbers,
    totalDebitUsd: fromCents(totalDebitCents),
    totalCreditUsd: fromCents(totalCreditCents),
    varianceUsd,
    balanced:
      unbalancedEntryIds.length === 0 &&
      emptyPostedEntryNumbers.length === 0 &&
      Math.abs(varianceCents) <= MONEY_TOLERANCE_CENTS,
  };
}

export function evaluateInventoryReconciliation(
  balances: readonly InventoryBalanceCheckInput[],
  movements?: readonly InventoryMovementCheckInput[],
): InventoryReconciliationResult {
  let negativeBalanceCount = 0;
  let totalAvailablePcs = 0;
  let totalDamagedPcs = 0;

  const balanceByKey = new Map<string, number>();

  for (const b of balances) {
    const qty = Number(b.quantityPcs || 0);
    if (qty < 0) negativeBalanceCount += 1;
    if (b.stockCondition === 'DAMAGED') {
      totalDamagedPcs += qty;
    } else if (b.stockCondition === 'AVAILABLE') {
      totalAvailablePcs += qty;
    }

    const key = `${b.variantId}::${b.locationId}::${b.stockCondition}`;
    balanceByKey.set(key, (balanceByKey.get(key) ?? 0) + qty);
  }

  let movementMismatchCount = 0;
  const movementList = movements ?? [];
  if (movementList.length > 0) {
    const ledgerByKey = new Map<string, number>();
    for (const m of movementList) {
      const key = `${m.variantId}::${m.locationId}::${m.stockCondition}`;
      ledgerByKey.set(key, (ledgerByKey.get(key) ?? 0) + Number(m.quantityDeltaPcs || 0));
    }

    const allKeys = new Set([...balanceByKey.keys(), ...ledgerByKey.keys()]);
    for (const key of allKeys) {
      const bal = balanceByKey.get(key) ?? 0;
      const led = ledgerByKey.get(key) ?? 0;
      if (bal !== led) {
        movementMismatchCount += 1;
      }
    }
  }

  return {
    balanceRows: balances.length,
    movementRows: movementList.length,
    negativeBalanceCount,
    totalAvailablePcs,
    totalDamagedPcs,
    movementMismatchCount,
    healthy: negativeBalanceCount === 0 && movementMismatchCount === 0,
  };
}

export function evaluateSalesArApReconciliation(
  sales: readonly SaleBoundsCheckInput[],
  customers: readonly PartyBalanceCheckInput[],
  suppliers: readonly PartyBalanceCheckInput[],
): SalesArApReconciliationResult {
  const invalidSaleInvoices: string[] = [];
  let totalSalesCents = 0;
  let totalPaidCents = 0;
  let totalSaleOutstandingCents = 0;

  for (const s of sales) {
    if (s.status === 'VOIDED') continue;
    const totalCents = toCents(Number(s.totalUsd || 0));
    const paidCents = toCents(Number(s.paidUsd || 0));
    const outstandingCents = toCents(Number(s.outstandingUsd || 0));

    totalSalesCents += totalCents;
    totalPaidCents += paidCents;
    totalSaleOutstandingCents += outstandingCents;

    if (
      totalCents < -MONEY_TOLERANCE_CENTS ||
      paidCents < -MONEY_TOLERANCE_CENTS ||
      outstandingCents < -MONEY_TOLERANCE_CENTS ||
      paidCents + outstandingCents > totalCents + MONEY_TOLERANCE_CENTS
    ) {
      invalidSaleInvoices.push(s.invoiceNumber);
    }
  }

  let negativeCustomerBalanceCount = 0;
  let totalCustomerReceivableCents = 0;
  for (const c of customers) {
    const balCents = toCents(Number(c.balanceUsd || 0));
    if (balCents < -MONEY_TOLERANCE_CENTS) negativeCustomerBalanceCount += 1;
    totalCustomerReceivableCents += balCents;
  }

  let negativeSupplierBalanceCount = 0;
  let totalSupplierPayableCents = 0;
  for (const sup of suppliers) {
    const balCents = toCents(Number(sup.balanceUsd || 0));
    if (balCents < -MONEY_TOLERANCE_CENTS) negativeSupplierBalanceCount += 1;
    totalSupplierPayableCents += balCents;
  }

  return {
    checkedSales: sales.length,
    invalidSaleInvoices,
    totalSalesUsd: roundUsd(fromCents(totalSalesCents)),
    totalPaidUsd: roundUsd(fromCents(totalPaidCents)),
    totalSaleOutstandingUsd: roundUsd(fromCents(totalSaleOutstandingCents)),
    customerCount: customers.length,
    negativeCustomerBalanceCount,
    totalCustomerReceivableUsd: roundUsd(fromCents(totalCustomerReceivableCents)),
    supplierCount: suppliers.length,
    negativeSupplierBalanceCount,
    totalSupplierPayableUsd: roundUsd(fromCents(totalSupplierPayableCents)),
    healthy:
      invalidSaleInvoices.length === 0 &&
      negativeCustomerBalanceCount === 0 &&
      negativeSupplierBalanceCount === 0,
  };
}

export function evaluateDeploymentReadiness(
  input: DeploymentReadinessInput,
): DeploymentReadinessResult {
  const allSchemasReady =
    input.supabase.schemaReady &&
    input.supabase.phase3SchemaReady &&
    input.supabase.phase4SchemaReady &&
    input.supabase.phase5SchemaReady &&
    input.supabase.phase6SchemaReady &&
    input.supabase.phase7SchemaReady;

  const checks: DeploymentReadinessCheck[] = [
    {
      key: 'env_split',
      labelEn: 'Supabase Browser & Server Secrets Isolated',
      labelKm: 'ការបំបែក Supabase Browser & Server Secrets',
      passed:
        input.supabase.browserConfigured &&
        input.supabase.serverConfigured &&
        input.supabase.serviceRoleConfigured,
      detail:
        input.supabase.serviceRoleConfigured && input.supabase.browserConfigured
          ? 'Browser uses VITE_SUPABASE_ANON_KEY; Service Role stays server-only.'
          : 'Missing required Supabase environment variables.',
    },
    {
      key: 'supabase_connected',
      labelEn: 'Live Supabase Connectivity & Core Seed',
      labelKm: 'ការតភ្ជាប់ Supabase និងទិន្នន័យចាប់ផ្តើម',
      passed: input.supabase.connected && input.supabase.seeded,
      detail: input.supabase.connected
        ? input.supabase.seeded
          ? 'Connected and core RBAC roles seeded.'
          : 'Connected, but core roles seed incomplete.'
        : 'Supabase connection unavailable.',
    },
    {
      key: 'schema_phases',
      labelEn: 'Phase 1–7 Database Schemas Applied',
      labelKm: 'Schema មូលដ្ឋានទិន្នន័យ Phase 1–7 ទាំងអស់',
      passed: allSchemasReady,
      detail: allSchemasReady
        ? 'All Phase 1 through Phase 7 tables verified.'
        : 'One or more phase migrations have not been applied yet.',
    },
    {
      key: 'document_sequences',
      labelEn: '8 Document Numbering Sequences Initialized',
      labelKm: 'លំដាប់លេខឯកសារទាំង ៨ ត្រូវបានកំណត់',
      passed: input.documentSequenceCount >= 8,
      detail: `${input.documentSequenceCount} / 8 document sequences active.`,
    },
    {
      key: 'private_storage',
      labelEn: 'Private File Storage Policy Configured',
      labelKm: 'គោលការណ៍ផ្ទុកឯកសារឯកជនត្រូវបានកំណត់',
      passed: input.storagePolicyConfigured,
      detail: input.storagePolicyConfigured
        ? 'Private bucket & MIME/size policy configured.'
        : 'Run supabase/seed_phase7.sql to seed file_storage_settings.',
    },
    {
      key: 'dashboard_default',
      labelEn: 'Global Default Dashboard Layout Seeded',
      labelKm: 'ទម្រង់ Dashboard លំនាំដើមត្រូវបានរៀបចំ',
      passed: input.defaultDashboardConfigured,
      detail: input.defaultDashboardConfigured
        ? 'Global dashboard widget layout is active.'
        : 'Run supabase/seed_phase7.sql to seed default dashboard layout.',
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;

  return {
    ready: passedCount === checks.length,
    passedCount,
    totalCount: checks.length,
    checks,
  };
}

export type BooksIntegrityCheckKey =
  | 'trial_balance'
  | 'inventory_gl_vs_stock'
  | 'ar_gl_vs_open_sales'
  | 'customer_subledger_vs_open_sales'
  | 'ap_gl_vs_receipt_payables'
  | 'shipping_payable_gl_vs_shipments'
  | 'cod_clearing_gl_vs_payments'
  | 'pnl_revenue_vs_gl'
  | 'pnl_net_profit_vs_gl';

export type BooksIntegrityCheckStatus = 'PASS' | 'WARN' | 'FAIL';

export interface BooksIntegrityCheck {
  key: BooksIntegrityCheckKey;
  titleEn: string;
  titleKm: string;
  expectedLabelEn: string;
  expectedLabelKm: string;
  expectedUsd: number;
  actualLabelEn: string;
  actualLabelKm: string;
  actualUsd: number;
  varianceUsd: number;
  status: BooksIntegrityCheckStatus;
  noteEn?: string;
  noteKm?: string;
}

export interface PendingSyncSummary {
  totalPendingCount: number;
  bySourceType: Record<string, number>;
}

export interface BooksIntegrityInput {
  checkedAt?: string;
  journal: JournalReconciliationResult;
  glInventory1200Usd: number;
  operationalInventoryAvailableUsd: number;
  operationalInventoryDamagedUsd: number;
  operationalInventoryLostUsd: number;
  glAr1100Usd: number;
  openSalesArUsd: number;
  registeredOpenSalesArUsd: number;
  walkInOpenCodUsd: number;
  customerSubledgerTotalUsd: number;
  glAp2010Usd: number;
  operationalApUsd: number;
  glShippingPayable2020Usd: number;
  operationalShippingPayableUsd: number;
  glCodClearing1030Usd: number;
  operationalCodClearingUsd: number;
  glRevenueNetUsd: number;
  ssotNetRevenueUsd: number;
  glNetProfitUsd: number;
  ssotNetProfitUsd: number;
  pendingSync: PendingSyncSummary;
}

export interface BooksIntegrityResult {
  checkedAt: string;
  healthy: boolean;
  passCount: number;
  warnCount: number;
  failCount: number;
  pendingSync: PendingSyncSummary;
  checks: BooksIntegrityCheck[];
  context: {
    walkInOpenCodUsd: number;
    registeredOpenArUsd: number;
    inventoryDamagedUsd: number;
    inventoryLostUsd: number;
  };
}

function classifyMoneyVariance(varianceUsd: number): BooksIntegrityCheckStatus {
  const absCents = Math.abs(toCents(varianceUsd));
  if (absCents <= 2) return 'PASS';
  if (absCents <= 5) return 'WARN';
  return 'FAIL';
}

export function evaluateBooksIntegrity(input: BooksIntegrityInput): BooksIntegrityResult {
  const pendingCount = input.pendingSync.totalPendingCount;
  const pendingNoteEn =
    pendingCount > 0
      ? `${pendingCount} operational record(s) pending Sync Financial Postings.`
      : undefined;
  const pendingNoteKm =
    pendingCount > 0
      ? `មានកំណត់ត្រាប្រតិបត្តិការចំនួន ${pendingCount} មិនទាន់ធ្វើសមកាលកម្មទៅសៀវភៅធំ (Sync Postings)។`
      : undefined;

  const buildCheck = (
    spec: Omit<BooksIntegrityCheck, 'varianceUsd' | 'status'> & {
      forceFail?: boolean;
      overrideNoteEn?: string;
      overrideNoteKm?: string;
    },
  ): BooksIntegrityCheck => {
    const expectedUsd = roundUsd(spec.expectedUsd);
    const actualUsd = roundUsd(spec.actualUsd);
    const varianceUsd = roundUsd(actualUsd - expectedUsd);
    const status: BooksIntegrityCheckStatus = spec.forceFail
      ? 'FAIL'
      : classifyMoneyVariance(varianceUsd);
    const noteEn =
      spec.overrideNoteEn ?? (status !== 'PASS' ? pendingNoteEn : undefined);
    const noteKm =
      spec.overrideNoteKm ?? (status !== 'PASS' ? pendingNoteKm : undefined);
    return {
      key: spec.key,
      titleEn: spec.titleEn,
      titleKm: spec.titleKm,
      expectedLabelEn: spec.expectedLabelEn,
      expectedLabelKm: spec.expectedLabelKm,
      expectedUsd,
      actualLabelEn: spec.actualLabelEn,
      actualLabelKm: spec.actualLabelKm,
      actualUsd,
      varianceUsd,
      status,
      ...(noteEn ? { noteEn } : {}),
      ...(noteKm ? { noteKm } : {}),
    };
  };

  const trialUnbalancedCount =
    input.journal.unbalancedEntryIds.length + input.journal.emptyPostedEntryNumbers.length;

  const checks: BooksIntegrityCheck[] = [
    buildCheck({
      key: 'trial_balance',
      titleEn: '1. Trial Balance (Total Debit = Total Credit)',
      titleKm: '១. តារាងតុល្យភាពសាកល្បង (សរុបឥណពន្ធ = សរុបឥណទាន)',
      expectedLabelEn: 'Posted Total Credit',
      expectedLabelKm: 'សរុបឥណទាន',
      expectedUsd: input.journal.totalCreditUsd,
      actualLabelEn: 'Posted Total Debit',
      actualLabelKm: 'សរុបឥណពន្ធ',
      actualUsd: input.journal.totalDebitUsd,
      forceFail: !input.journal.balanced,
      overrideNoteEn:
        trialUnbalancedCount > 0
          ? `${trialUnbalancedCount} unbalanced or empty posted journal entry(ies) detected.`
          : undefined,
      overrideNoteKm:
        trialUnbalancedCount > 0
          ? `រកឃើញទិនានុប្បវត្តិគ្មានតុល្យភាព ឬគ្មានជួរចំនួន ${trialUnbalancedCount}។`
          : undefined,
    }),
    buildCheck({
      key: 'inventory_gl_vs_stock',
      titleEn: '2. Inventory GL (1200) vs Available Stock Valuation',
      titleKm: '២. សន្និធិ GL (1200) ធៀបនឹងតម្លៃស្តុកអាចលក់បាន',
      expectedLabelEn: 'Operational Available Stock',
      expectedLabelKm: 'តម្លៃស្តុកប្រតិបត្តិការ',
      expectedUsd: input.operationalInventoryAvailableUsd,
      actualLabelEn: 'GL 1200 Inventory Asset',
      actualLabelKm: 'ទ្រព្យសកម្មស្តុក GL 1200',
      actualUsd: input.glInventory1200Usd,
    }),
    buildCheck({
      key: 'ar_gl_vs_open_sales',
      titleEn: '3. Accounts Receivable GL (1100) vs Open Sales AR',
      titleKm: '៣. បំណុលត្រូវទទួល GL (1100) ធៀបនឹងវិក្កយបត្រមិនទាន់បង់',
      expectedLabelEn: 'Open Non-Voided Sales AR',
      expectedLabelKm: 'បំណុលវិក្កយបត្រលក់បើក',
      expectedUsd: input.openSalesArUsd,
      actualLabelEn: 'GL 1100 Accounts Receivable',
      actualLabelKm: 'បំណុលត្រូវទទួល GL 1100',
      actualUsd: input.glAr1100Usd,
    }),
    buildCheck({
      key: 'customer_subledger_vs_open_sales',
      titleEn: '4. Customer Subledger vs Registered Customer Open Sales',
      titleKm: '៤. សៀវភៅរងអតិថិជន ធៀបនឹងវិក្កយបត្រអតិថិជនចុះបញ្ជី',
      expectedLabelEn: 'Registered Open Sales AR',
      expectedLabelKm: 'បំណុលអតិថិជនចុះបញ្ជី',
      expectedUsd: input.registeredOpenSalesArUsd,
      actualLabelEn: 'Customers Outstanding Sum',
      actualLabelKm: 'សមតុល្យបំណុលអតិថិជនសរុប',
      actualUsd: input.customerSubledgerTotalUsd,
      overrideNoteEn:
        input.walkInOpenCodUsd > 0.01
          ? `Excludes $${roundUsd(input.walkInOpenCodUsd).toFixed(2)} in Walk-In COD open invoices (tracked at invoice/GL 1100 level).`
          : undefined,
      overrideNoteKm:
        input.walkInOpenCodUsd > 0.01
          ? `មិនរាប់បញ្ចូល $${roundUsd(input.walkInOpenCodUsd).toFixed(2)} ពីវិក្កយបត្រ COD អតិថិជនទូទៅ (តាមដានលើវិក្កយបត្រ និង GL 1100)។`
          : undefined,
    }),
    buildCheck({
      key: 'ap_gl_vs_receipt_payables',
      titleEn: '5. Accounts Payable GL (2010) vs Receipt Payables',
      titleKm: '៥. បំណុលត្រូវសង GL (2010) ធៀបនឹងបំណុលបង្កាន់ដៃទិញ',
      expectedLabelEn: 'Net Unpaid Receipt Payables',
      expectedLabelKm: 'បំណុលបង្កាន់ដៃទិញនៅសល់',
      expectedUsd: input.operationalApUsd,
      actualLabelEn: 'GL 2010 Accounts Payable',
      actualLabelKm: 'បំណុលត្រូវសង GL 2010',
      actualUsd: input.glAp2010Usd,
    }),
    buildCheck({
      key: 'shipping_payable_gl_vs_shipments',
      titleEn: '6. Shipping Payable GL (2020) vs Open Shipment Balances',
      titleKm: '៦. បំណុលដឹកជញ្ជូន GL (2020) ធៀបនឹងជើងដឹកមិនទាន់ទូទាត់',
      expectedLabelEn: 'Unpaid Shipment Shop Share',
      expectedLabelKm: 'ថ្លៃដឹកជញ្ជូននៅសល់ត្រូវសង',
      expectedUsd: input.operationalShippingPayableUsd,
      actualLabelEn: 'GL 2020 Shipping Payable',
      actualLabelKm: 'បំណុលដឹកជញ្ជូន GL 2020',
      actualUsd: input.glShippingPayable2020Usd,
    }),
    buildCheck({
      key: 'cod_clearing_gl_vs_payments',
      titleEn: '7. Courier COD Clearing GL (1030) vs COD Payments',
      titleKm: '៧. គណនីឆ្លងកាត់ COD GL (1030) ធៀបនឹងការទូទាត់ COD',
      expectedLabelEn: 'Active COD_VIA_COURIER Tenders',
      expectedLabelKm: 'ទឹកប្រាក់ទទួលតាមក្រុមហ៊ុនដឹក',
      expectedUsd: input.operationalCodClearingUsd,
      actualLabelEn: 'GL 1030 COD Clearing',
      actualLabelKm: 'គណនី COD GL 1030',
      actualUsd: input.glCodClearing1030Usd,
    }),
    buildCheck({
      key: 'pnl_revenue_vs_gl',
      titleEn: '8. P&L Net Revenue vs GL Revenue (4010 - 4020)',
      titleKm: '៨. ចំណូលសុទ្ធ P&L ធៀបនឹងចំណូល GL (4010 - 4020)',
      expectedLabelEn: 'All-Time SSOT Net Revenue',
      expectedLabelKm: 'ចំណូលសុទ្ធតាមរូបមន្ត P&L',
      expectedUsd: input.ssotNetRevenueUsd,
      actualLabelEn: 'GL Revenue (4010/4020)',
      actualLabelKm: 'ចំណូលសៀវភៅធំ GL',
      actualUsd: input.glRevenueNetUsd,
    }),
    buildCheck({
      key: 'pnl_net_profit_vs_gl',
      titleEn: '9. P&L Net Profit vs GL Income (4xxx - 5xxx - 6xxx)',
      titleKm: '៩. ចំណេញសុទ្ធ P&L ធៀបនឹងសៀវភៅធំ GL (4xxx - 5xxx - 6xxx)',
      expectedLabelEn: 'All-Time SSOT Net Profit',
      expectedLabelKm: 'ចំណេញសុទ្ធតាមរូបមន្ត P&L',
      expectedUsd: input.ssotNetProfitUsd,
      actualLabelEn: 'GL Net Profit (4xxx-5xxx-6xxx)',
      actualLabelKm: 'ចំណេញសុទ្ធសៀវភៅធំ GL',
      actualUsd: input.glNetProfitUsd,
    }),
  ];

  const passCount = checks.filter((c) => c.status === 'PASS').length;
  const warnCount = checks.filter((c) => c.status === 'WARN').length;
  const failCount = checks.filter((c) => c.status === 'FAIL').length;

  return {
    checkedAt: input.checkedAt ?? new Date().toISOString(),
    healthy: failCount === 0,
    passCount,
    warnCount,
    failCount,
    pendingSync: input.pendingSync,
    checks,
    context: {
      walkInOpenCodUsd: roundUsd(input.walkInOpenCodUsd),
      registeredOpenArUsd: roundUsd(input.registeredOpenSalesArUsd),
      inventoryDamagedUsd: roundUsd(input.operationalInventoryDamagedUsd),
      inventoryLostUsd: roundUsd(input.operationalInventoryLostUsd),
    },
  };
}
