import { fromUnits4, round4, roundKhr, toUnits4 } from '@/src/lib/utils/currency';
import type {
  BalanceSheetAccountLine,
  BalanceSheetStatement,
  BalanceSheetTrialBalanceRow,
  CashFlowActivityRow,
  CashFlowMovementRow,
  CashFlowStatement,
  CashSessionXZReport,
  CurrencyCode,
  LedgerAccountRecord,
} from '@/src/types/domain';

export interface BalanceSheetAccountInput {
  code: string;
  name_en: string;
  name_km: string;
  account_type: LedgerAccountRecord['accountType'];
  normal_balance: 'DEBIT' | 'CREDIT';
  is_active?: boolean | null;
}

export interface JournalLineAmountInput {
  account_code: string;
  debit_usd: number | string | null;
  credit_usd: number | string | null;
}

export function computeBalanceSheetStatement(params: {
  asOfDate: string;
  accounts: BalanceSheetAccountInput[];
  lines: JournalLineAmountInput[];
}): BalanceSheetStatement {
  const debitUnitsByCode = new Map<string, number>();
  const creditUnitsByCode = new Map<string, number>();

  let totalDebitUnitsAll = 0;
  let totalCreditUnitsAll = 0;

  for (const ln of params.lines) {
    const code = String(ln.account_code ?? '').trim();
    if (!code) continue;
    const dUnits = toUnits4(Number(ln.debit_usd ?? 0));
    const cUnits = toUnits4(Number(ln.credit_usd ?? 0));
    totalDebitUnitsAll += dUnits;
    totalCreditUnitsAll += cUnits;
    debitUnitsByCode.set(code, (debitUnitsByCode.get(code) ?? 0) + dUnits);
    creditUnitsByCode.set(code, (creditUnitsByCode.get(code) ?? 0) + cUnits);
  }

  const accountByCode = new Map<string, BalanceSheetAccountInput>();
  for (const acc of params.accounts) {
    if (acc.code) accountByCode.set(acc.code, acc);
  }

  // Ensure any posted account code missing from COA metadata still surfaces cleanly
  const allCodes = Array.from(
    new Set([...accountByCode.keys(), ...debitUnitsByCode.keys(), ...creditUnitsByCode.keys()]),
  ).sort((a, b) => a.localeCompare(b));

  const assets: BalanceSheetAccountLine[] = [];
  const liabilities: BalanceSheetAccountLine[] = [];
  const equity: BalanceSheetAccountLine[] = [];
  const trialBalanceRows: BalanceSheetTrialBalanceRow[] = [];

  let totalAssetsUnits = 0;
  let totalLiabilitiesUnits = 0;
  let contributedEquityUnits = 0;
  let currentNetEarningsUnits = 0;

  for (const code of allCodes) {
    const meta = accountByCode.get(code);
    const inferredType: LedgerAccountRecord['accountType'] = meta?.account_type ?? (
      code.startsWith('1')
        ? 'ASSET'
        : code.startsWith('2')
          ? 'LIABILITY'
          : code.startsWith('3')
            ? 'EQUITY'
            : code.startsWith('4')
              ? 'REVENUE'
              : code.startsWith('5')
                ? 'COGS'
                : 'EXPENSE'
    );
    const inferredNormal: 'DEBIT' | 'CREDIT' =
      meta?.normal_balance ??
      (inferredType === 'LIABILITY' || inferredType === 'EQUITY' || inferredType === 'REVENUE'
        ? 'CREDIT'
        : 'DEBIT');

    const dUnits = debitUnitsByCode.get(code) ?? 0;
    const cUnits = creditUnitsByCode.get(code) ?? 0;
    const endingUnits =
      inferredNormal === 'DEBIT' ? dUnits - cUnits : cUnits - dUnits;

    trialBalanceRows.push({
      accountCode: code,
      nameEn: meta?.name_en ?? `Account ${code}`,
      nameKm: meta?.name_km ?? `គណនី ${code}`,
      accountType: inferredType,
      normalBalance: inferredNormal,
      totalDebitUsd: fromUnits4(dUnits),
      totalCreditUsd: fromUnits4(cUnits),
      endingBalanceUsd: fromUnits4(endingUnits),
    });

    if (inferredType === 'ASSET') {
      const assetNetUnits = dUnits - cUnits;
      totalAssetsUnits += assetNetUnits;
      if (dUnits !== 0 || cUnits !== 0 || meta?.is_active !== false) {
        assets.push({
          accountCode: code,
          nameEn: meta?.name_en ?? `Asset ${code}`,
          nameKm: meta?.name_km ?? `ទ្រព្យសកម្ម ${code}`,
          accountType: 'ASSET',
          normalBalance: inferredNormal,
          balanceUsd: fromUnits4(assetNetUnits),
        });
      }
    } else if (inferredType === 'LIABILITY') {
      const liabNetUnits = cUnits - dUnits;
      totalLiabilitiesUnits += liabNetUnits;
      if (dUnits !== 0 || cUnits !== 0 || meta?.is_active !== false) {
        liabilities.push({
          accountCode: code,
          nameEn: meta?.name_en ?? `Liability ${code}`,
          nameKm: meta?.name_km ?? `បំណុល ${code}`,
          accountType: 'LIABILITY',
          normalBalance: inferredNormal,
          balanceUsd: fromUnits4(liabNetUnits),
        });
      }
    } else if (inferredType === 'EQUITY') {
      const eqNetUnits = cUnits - dUnits;
      contributedEquityUnits += eqNetUnits;
      if (dUnits !== 0 || cUnits !== 0 || meta?.is_active !== false) {
        equity.push({
          accountCode: code,
          nameEn: meta?.name_en ?? `Equity ${code}`,
          nameKm: meta?.name_km ?? `ដើមទុន ${code}`,
          accountType: 'EQUITY',
          normalBalance: inferredNormal,
          balanceUsd: fromUnits4(eqNetUnits),
        });
      }
    } else {
      // Unclosed P&L accounts (REVENUE, COGS, EXPENSE): credit increases net earnings, debit decreases
      currentNetEarningsUnits += cUnits - dUnits;
    }
  }

  // Synthesize Current & Unclosed Net Earnings into Equity so Assets = Liabilities + Equity
  equity.push({
    accountCode: '3900-CURR',
    nameEn: 'Current & Unclosed Net Earnings (4xxx–6xxx)',
    nameKm: 'ប្រាក់ចំណេញ/(ខាត) សុទ្ធបច្ចុប្បន្នមិនទាន់បិទគ្រា (4xxx–6xxx)',
    accountType: 'EQUITY',
    normalBalance: 'CREDIT',
    balanceUsd: fromUnits4(currentNetEarningsUnits),
    isSynthesized: true,
  });

  const totalEquityUnits = contributedEquityUnits + currentNetEarningsUnits;
  const totalLiabEqUnits = totalLiabilitiesUnits + totalEquityUnits;
  const balanceVarianceUnits = totalAssetsUnits - totalLiabEqUnits;
  const trialVarianceUnits = totalDebitUnitsAll - totalCreditUnitsAll;

  return {
    asOfDate: params.asOfDate,
    assets,
    liabilities,
    equity,
    trialBalanceRows,
    totalAssetsUsd: fromUnits4(totalAssetsUnits),
    totalLiabilitiesUsd: fromUnits4(totalLiabilitiesUnits),
    contributedEquityUsd: fromUnits4(contributedEquityUnits),
    currentNetEarningsUsd: fromUnits4(currentNetEarningsUnits),
    totalEquityUsd: fromUnits4(totalEquityUnits),
    totalLiabilitiesAndEquityUsd: fromUnits4(totalLiabEqUnits),
    balanceVarianceUsd: fromUnits4(balanceVarianceUnits),
    balanced: Math.abs(fromUnits4(balanceVarianceUnits)) <= 0.02,
    totalDebitsUsd: fromUnits4(totalDebitUnitsAll),
    totalCreditsUsd: fromUnits4(totalCreditUnitsAll),
    trialBalanceVarianceUsd: fromUnits4(trialVarianceUnits),
    trialBalanced: Math.abs(fromUnits4(trialVarianceUnits)) <= 0.02,
  };
}

// ----------------------------------------------------------------------------
// Cash Flow Book (1010 Cash on Hand + 1020 Bank/QR, with 1030 COD Clearing Note)
// ----------------------------------------------------------------------------
export interface CashFlowEntryInput {
  id: string;
  entry_number: string;
  entry_date: string;
  source_type: string;
  reference_number: string | null;
  description: string;
  fx_rate_snapshot: number | string | null;
}

export interface CashFlowLineInput {
  journal_entry_id: string;
  account_code: string;
  debit_usd: number | string | null;
  credit_usd: number | string | null;
}

const SOURCE_LABELS: Record<string, { en: string; km: string }> = {
  SALE: { en: 'Cash / QR Sales Checkouts', km: 'ការលក់ទទួលសាច់ប្រាក់ / ធនាគារ' },
  PAYMENT: { en: 'Customer Receipts & Debt/AP/Expense Payments', km: 'ការប្រមូលបំណុល និងទូទាត់វិក្កយបត្រ' },
  SALES_RETURN: { en: 'Sales Return Cash Refunds', km: 'ការសងប្រាក់វិញពីការបង្វិលទំនិញ' },
  SALE_VOID: { en: 'Voided Sale Refunds', km: 'ការសងប្រាក់វិញពីការបោះបង់វិក្កយបត្រ' },
  PURCHASE_RETURN: { en: 'Supplier Cash Refunds (Purchase Return)', km: 'ប្រាក់សងវិញពីអ្នកផ្គត់ផ្គង់' },
  EXPENSE: { en: 'Paid Operating Expenses', km: 'ចំណាយប្រតិបត្តិការបានទូទាត់' },
  PAYMENT_REVERSAL: { en: 'Payment Reversals', km: 'ការត្រឡប់ការទូទាត់វិញ' },
  MANUAL_ADJUSTMENT: { en: 'Manual Cash / Capital Entries', km: 'កំណត់ត្រាទិនានុប្បវត្តិដោយដៃ / ដើមទុន' },
  SHIPPING_COST: { en: 'Shipping Cash Settlements', km: 'ការទូទាត់ថ្លៃដឹកជញ្ជូន' },
  ADDITIONAL_CHARGE: { en: 'Additional Purchase Charges', km: 'ការទូទាត់ចំណាយបន្ថែមទិញទំនិញ' },
};

export function computeCashFlowStatement(params: {
  fromDate: string;
  toDate: string;
  defaultFxRateUsdToKhr: number;
  accounts: BalanceSheetAccountInput[];
  entries: CashFlowEntryInput[];
  lines: CashFlowLineInput[];
}): CashFlowStatement {
  const accountByCode = new Map(params.accounts.map((a) => [a.code, a]));
  const linesByEntry = new Map<string, CashFlowLineInput[]>();
  for (const ln of params.lines) {
    const eid = String(ln.journal_entry_id ?? '');
    if (!eid) continue;
    const arr = linesByEntry.get(eid) ?? [];
    arr.push(ln);
    linesByEntry.set(eid, arr);
  }

  const sortedEntries = [...params.entries].sort((a, b) => {
    const dCmp = String(a.entry_date).localeCompare(String(b.entry_date));
    if (dCmp !== 0) return dCmp;
    const nCmp = String(a.entry_number).localeCompare(String(b.entry_number));
    if (nCmp !== 0) return nCmp;
    return String(a.id).localeCompare(String(b.id));
  });

  let openingCashUnits = 0;
  let openingBankUnits = 0;
  let periodCashDeltaUnits = 0;
  let periodBankDeltaUnits = 0;

  let openingCodUnits = 0;
  let codAddedUnits = 0;
  let codClearedUnits = 0;

  let totalInflowUnits = 0;
  let totalOutflowUnits = 0;
  let operatingNetUnits = 0;
  let financingNetUnits = 0;
  let runningUnits = 0;
  let runningInitialized = false;

  const activityMap = new Map<
    string,
    {
      category: 'OPERATING' | 'FINANCING';
      sourceType: string;
      inflowUnits: number;
      outflowUnits: number;
      txCount: number;
    }
  >();

  const movements: CashFlowMovementRow[] = [];

  for (const entry of sortedEntries) {
    const dt = String(entry.entry_date ?? '').slice(0, 10);
    if (!dt || dt > params.toDate) continue;
    const entryLines = linesByEntry.get(entry.id) ?? [];

    if (dt < params.fromDate) {
      for (const ln of entryLines) {
        const delta = toUnits4(Number(ln.debit_usd ?? 0)) - toUnits4(Number(ln.credit_usd ?? 0));
        if (ln.account_code === '1010') openingCashUnits += delta;
        else if (ln.account_code === '1020') openingBankUnits += delta;
        else if (ln.account_code === '1030') openingCodUnits += delta;
      }
      continue;
    }

    if (!runningInitialized) {
      runningUnits = openingCashUnits + openingBankUnits;
      runningInitialized = true;
    }

    for (const ln of entryLines) {
      if (ln.account_code === '1030') {
        codAddedUnits += toUnits4(Number(ln.debit_usd ?? 0));
        codClearedUnits += toUnits4(Number(ln.credit_usd ?? 0));
      }
    }

    const cashLines = entryLines.filter(
      (ln) => ln.account_code === '1010' || ln.account_code === '1020',
    );
    if (cashLines.length === 0) continue;

    // Determine whether this cash movement touches Equity (3xxx) -> Financing vs Operating
    const nonCashLines = entryLines.filter(
      (ln) => ln.account_code !== '1010' && ln.account_code !== '1020',
    );
    const touchesEquity = nonCashLines.some((ln) => {
      const meta = accountByCode.get(ln.account_code);
      return meta?.account_type === 'EQUITY' || ln.account_code.startsWith('3');
    });
    const activityCategory: 'OPERATING' | 'FINANCING' = touchesEquity ? 'FINANCING' : 'OPERATING';

    const fxRate =
      Number(entry.fx_rate_snapshot ?? 0) > 0
        ? Number(entry.fx_rate_snapshot)
        : params.defaultFxRateUsdToKhr;

    for (const cl of cashLines) {
      const inUnits = toUnits4(Number(cl.debit_usd ?? 0));
      const outUnits = toUnits4(Number(cl.credit_usd ?? 0));
      if (inUnits === 0 && outUnits === 0) continue;
      const netUnits = inUnits - outUnits;
      const accountCode = cl.account_code as '1010' | '1020';

      if (accountCode === '1010') periodCashDeltaUnits += netUnits;
      else periodBankDeltaUnits += netUnits;

      totalInflowUnits += inUnits;
      totalOutflowUnits += outUnits;
      if (activityCategory === 'FINANCING') financingNetUnits += netUnits;
      else operatingNetUnits += netUnits;
      runningUnits += netUnits;

      const acctMeta = accountByCode.get(accountCode);
      const otherLines = entryLines.filter((other) => other !== cl);
      const counterAccounts = Array.from(
        new Set(
          otherLines.map((other) => {
            const m = accountByCode.get(other.account_code);
            return m ? `${other.account_code} ${m.name_en}` : other.account_code;
          }),
        ),
      ).join(', ');

      const netCashUsd = fromUnits4(netUnits);
      movements.push({
        entryId: entry.id,
        entryDate: dt,
        entryNumber: entry.entry_number,
        sourceType: entry.source_type,
        referenceNumber: entry.reference_number ?? '',
        description: entry.description,
        accountCode,
        accountNameEn: acctMeta?.name_en ?? (accountCode === '1010' ? 'Cash on Hand' : 'Bank / QR'),
        accountNameKm: acctMeta?.name_km ?? (accountCode === '1010' ? 'សាច់ប្រាក់ក្នុងដៃ' : 'ធនាគារ / QR'),
        activityCategory,
        counterAccounts: counterAccounts || '—',
        cashInUsd: fromUnits4(inUnits),
        cashOutUsd: fromUnits4(outUnits),
        netCashUsd,
        fxRateSnapshot: fxRate,
        netCashKhr: roundKhr(netCashUsd * fxRate),
        runningBalanceUsd: fromUnits4(runningUnits),
      });

      const actKey = `${activityCategory}:${entry.source_type}`;
      const existingAct = activityMap.get(actKey) ?? {
        category: activityCategory,
        sourceType: entry.source_type,
        inflowUnits: 0,
        outflowUnits: 0,
        txCount: 0,
      };
      existingAct.inflowUnits += inUnits;
      existingAct.outflowUnits += outUnits;
      existingAct.txCount += 1;
      activityMap.set(actKey, existingAct);
    }
  }

  const openingTotalUnits = openingCashUnits + openingBankUnits;
  const netCashChangeUnits = totalInflowUnits - totalOutflowUnits;
  const closingCashUnits = openingCashUnits + periodCashDeltaUnits;
  const closingBankUnits = openingBankUnits + periodBankDeltaUnits;
  const closingTotalUnits = closingCashUnits + closingBankUnits;
  const reconciledClosingUnits = openingTotalUnits + netCashChangeUnits;
  const reconciliationVarianceUnits = closingTotalUnits - reconciledClosingUnits;
  const closingCodUnits = openingCodUnits + codAddedUnits - codClearedUnits;

  const activitySummary: CashFlowActivityRow[] = Array.from(activityMap.values())
    .sort((a, b) => {
      if (a.category !== b.category) return a.category.localeCompare(b.category);
      return a.sourceType.localeCompare(b.sourceType);
    })
    .map((a) => {
      const lbl = SOURCE_LABELS[a.sourceType] ?? {
        en: a.sourceType,
        km: a.sourceType,
      };
      return {
        category: a.category,
        sourceType: a.sourceType,
        labelEn: lbl.en,
        labelKm: lbl.km,
        inflowUsd: fromUnits4(a.inflowUnits),
        outflowUsd: fromUnits4(a.outflowUnits),
        netCashUsd: fromUnits4(a.inflowUnits - a.outflowUnits),
        txCount: a.txCount,
      };
    });

  return {
    period: { from: params.fromDate, to: params.toDate },
    openingCashUsd: fromUnits4(openingCashUnits),
    openingBankUsd: fromUnits4(openingBankUnits),
    openingTotalUsd: fromUnits4(openingTotalUnits),
    totalInflowUsd: fromUnits4(totalInflowUnits),
    totalOutflowUsd: fromUnits4(totalOutflowUnits),
    netCashChangeUsd: fromUnits4(netCashChangeUnits),
    closingCashUsd: fromUnits4(closingCashUnits),
    closingBankUsd: fromUnits4(closingBankUnits),
    closingTotalUsd: fromUnits4(closingTotalUnits),
    reconciledClosingUsd: fromUnits4(reconciledClosingUnits),
    reconciliationVarianceUsd: fromUnits4(reconciliationVarianceUnits),
    reconciled: Math.abs(fromUnits4(reconciliationVarianceUnits)) <= 0.02,
    operatingNetUsd: fromUnits4(operatingNetUnits),
    financingNetUsd: fromUnits4(financingNetUnits),
    codClearingMemo: {
      accountCode: '1030',
      openingUsd: fromUnits4(openingCodUnits),
      addedUsd: fromUnits4(codAddedUnits),
      clearedUsd: fromUnits4(codClearedUnits),
      closingUsd: fromUnits4(closingCodUnits),
      noteEn:
        'Non-cash clearing account (1030): Tracks courier-held COD receivables until received into Cash (1010) or Bank (1020). Excluded from Cash Flow.',
      noteKm:
        'គណនីបណ្តោះអាសន្នមិនមែនសាច់ប្រាក់ (1030)៖ តាមដានប្រាក់ COD នៅជាប់នឹងក្រុមហ៊ុនដឹកជញ្ជូន មុនពេលចូលសាច់ប្រាក់ (1010) ឬធនាគារ (1020)។ មិនរាប់បញ្ចូលក្នុងសាច់ប្រាក់ក្នុងដៃ/ធនាគារទេ។',
    },
    activitySummary,
    movements,
  };
}

// ----------------------------------------------------------------------------
// Cash Session X/Z Report Pure Computation
// ----------------------------------------------------------------------------
const DEFAULT_METHOD_LABELS: Record<string, { en: string; km: string }> = {
  CASH: { en: 'Cash', km: 'សាច់ប្រាក់' },
  ABA: { en: 'ABA Pay / QR', km: 'ABA Pay / QR' },
  KHQR: { en: 'KHQR Bank', km: 'KHQR ធនាគារ' },
  BANK: { en: 'Bank Transfer', km: 'ផ្ទេរប្រាក់តាមធនាគារ' },
  CARD: { en: 'Bank Card', km: 'កាតធនាគារ' },
  COD_VIA_COURIER: { en: 'COD via Courier (Cleared)', km: 'ទូទាត់ COD តាមដឹកជញ្ជូន' },
};

export function computeCashSessionXZSummary(params: {
  session: {
    id: string;
    session_number: string;
    status: 'OPEN' | 'CLOSED';
    opened_at: string;
    opening_usd: number | string | null;
    opening_khr: number | string | null;
    cash_in_usd: number | string | null;
    cash_in_khr: number | string | null;
    cash_out_usd: number | string | null;
    cash_out_khr: number | string | null;
    expected_usd: number | string | null;
    expected_khr: number | string | null;
    actual_usd: number | string | null;
    actual_khr: number | string | null;
    difference_usd: number | string | null;
    difference_khr: number | string | null;
    closed_at: string | null;
    closing_notes: string | null;
    reviewed_at: string | null;
    review_notes: string | null;
  };
  register: {
    code: string;
    name_en: string;
    name_km: string;
  };
  actors: {
    openedByName: string;
    closedByName: string | null;
    reviewedByName: string | null;
  };
  store: CashSessionXZReport['store'];
  paymentMethods: Array<{ code: string; name_en: string; name_km: string }>;
  sales: Array<{
    id: string;
    status: string;
    discount_usd: number | string | null;
    total_usd: number | string | null;
  }>;
  salePayments: Array<{
    payment_method: string;
    currency_code: CurrencyCode | string;
    amount_original: number | string | null;
    amount_usd: number | string | null;
  }>;
  receiptPayments: Array<{
    id: string;
    status: string;
    payment_scope?: string | null;
  }>;
  receiptTenders: Array<{
    payment_id: string;
    payment_method_code: string;
    currency_code: CurrencyCode | string;
    amount_original: number | string | null;
    amount_usd: number | string | null;
  }>;
  salesReturns: Array<{
    id: string;
    inspection_status?: string | null;
    total_refund_usd: number | string | null;
    total_debt_reduction_usd: number | string | null;
  }>;
  generatedAt?: string;
}): CashSessionXZReport {
  const s = params.session;
  const methodMeta = new Map(params.paymentMethods.map((m) => [m.code, m]));

  let invoiceCount = 0;
  let completedCount = 0;
  let creditOrPartialCount = 0;
  let codCount = 0;
  let voidedCount = 0;
  let grossSalesUnits = 0;
  let discountUnits = 0;
  let voidedUnits = 0;

  for (const sale of params.sales) {
    invoiceCount += 1;
    const totalU = toUnits4(Number(sale.total_usd ?? 0));
    const discU = toUnits4(Number(sale.discount_usd ?? 0));
    if (sale.status === 'VOIDED') {
      voidedCount += 1;
      voidedUnits += totalU;
      continue;
    }
    grossSalesUnits += totalU + discU;
    discountUnits += discU;
    if (sale.status === 'COMPLETED') completedCount += 1;
    else if (sale.status === 'COD') codCount += 1;
    else creditOrPartialCount += 1;
  }

  const netSalesUnits = Math.max(0, grossSalesUnits - discountUnits);

  const confirmedReturns = params.salesReturns.filter(
    (sr) => sr.inspection_status !== 'PENDING_INSPECTION',
  );
  const cashRefundsUnits = confirmedReturns.reduce(
    (sum, sr) => sum + toUnits4(Number(sr.total_refund_usd ?? 0)),
    0,
  );
  const debtReductionRefundsUnits = confirmedReturns.reduce(
    (sum, sr) => sum + toUnits4(Number(sr.total_debt_reduction_usd ?? 0)),
    0,
  );

  // Combine checkout sale_payments and posted customer receipt tenders on this cash session
  const tenderAgg = new Map<
    string,
    {
      code: string;
      txCount: number;
      origUsdUnits: number;
      origKhr: number;
      usdEqUnits: number;
    }
  >();

  const addTenderLine = (
    methodCode: string,
    currency: string,
    origAmount: number,
    usdAmount: number,
  ) => {
    const code = (methodCode || 'CASH').trim().toUpperCase();
    const cur = tenderAgg.get(code) ?? {
      code,
      txCount: 0,
      origUsdUnits: 0,
      origKhr: 0,
      usdEqUnits: 0,
    };
    cur.txCount += 1;
    if (currency === 'KHR') {
      cur.origKhr += roundKhr(origAmount);
    } else {
      cur.origUsdUnits += toUnits4(origAmount);
    }
    cur.usdEqUnits += toUnits4(usdAmount);
    tenderAgg.set(code, cur);
  };

  for (const sp of params.salePayments) {
    const usdAmt = Number(sp.amount_usd ?? 0);
    if (usdAmt <= 0) continue;
    addTenderLine(
      sp.payment_method,
      String(sp.currency_code ?? 'USD'),
      Number(sp.amount_original ?? usdAmt),
      usdAmt,
    );
  }

  const postedReceiptIds = new Set(
    params.receiptPayments
      .filter(
        (p) =>
          p.status === 'POSTED' &&
          (!p.payment_scope || p.payment_scope === 'CUSTOMER_RECEIPT'),
      )
      .map((p) => p.id),
  );
  for (const rt of params.receiptTenders) {
    if (!postedReceiptIds.has(rt.payment_id)) continue;
    const usdAmt = Number(rt.amount_usd ?? 0);
    if (usdAmt <= 0) continue;
    addTenderLine(
      rt.payment_method_code,
      String(rt.currency_code ?? 'USD'),
      Number(rt.amount_original ?? usdAmt),
      usdAmt,
    );
  }

  const tenderBreakdown = Array.from(tenderAgg.values())
    .sort((a, b) => b.usdEqUnits - a.usdEqUnits)
    .map((t) => {
      const m = methodMeta.get(t.code);
      const fallback = DEFAULT_METHOD_LABELS[t.code];
      return {
        paymentMethodCode: t.code,
        labelEn: m?.name_en ?? fallback?.en ?? t.code,
        labelKm: m?.name_km ?? fallback?.km ?? t.code,
        txCount: t.txCount,
        totalOriginalUsd: fromUnits4(t.origUsdUnits),
        totalOriginalKhr: roundKhr(t.origKhr),
        totalUsdEquivalent: fromUnits4(t.usdEqUnits),
      };
    });

  const openingUsd = round4(Number(s.opening_usd ?? 0));
  const openingKhr = roundKhr(Number(s.opening_khr ?? 0));
  const cashInUsd = round4(Number(s.cash_in_usd ?? 0));
  const cashInKhr = roundKhr(Number(s.cash_in_khr ?? 0));
  const cashOutUsd = round4(Number(s.cash_out_usd ?? 0));
  const cashOutKhr = roundKhr(Number(s.cash_out_khr ?? 0));
  const expectedUsd =
    s.status === 'OPEN'
      ? round4(openingUsd + cashInUsd - cashOutUsd)
      : round4(Number(s.expected_usd ?? 0));
  const expectedKhr =
    s.status === 'OPEN'
      ? roundKhr(openingKhr + cashInKhr - cashOutKhr)
      : roundKhr(Number(s.expected_khr ?? 0));

  return {
    reportType: s.status === 'OPEN' ? 'X' : 'Z',
    generatedAt: params.generatedAt ?? new Date().toISOString(),
    store: params.store,
    session: {
      id: s.id,
      sessionNumber: s.session_number,
      registerCode: params.register.code,
      registerNameEn: params.register.name_en,
      registerNameKm: params.register.name_km,
      status: s.status,
      openedByName: params.actors.openedByName,
      openedAt: s.opened_at,
      closedByName: params.actors.closedByName,
      closedAt: s.closed_at,
      reviewedByName: params.actors.reviewedByName,
      reviewedAt: s.reviewed_at,
      closingNotes: s.closing_notes ?? null,
      reviewNotes: s.review_notes ?? null,
    },
    salesSummary: {
      invoiceCount,
      completedCount,
      creditOrPartialCount,
      codCount,
      voidedCount,
      grossSalesUsd: fromUnits4(grossSalesUnits),
      discountTotalUsd: fromUnits4(discountUnits),
      netSalesUsd: fromUnits4(netSalesUnits),
      voidedTotalUsd: fromUnits4(voidedUnits),
      refundCount: confirmedReturns.length,
      cashRefundsUsd: fromUnits4(cashRefundsUnits),
      debtReductionRefundsUsd: fromUnits4(debtReductionRefundsUnits),
    },
    tenderBreakdown,
    drawerReconciliation: {
      openingUsd,
      openingKhr,
      cashInUsd,
      cashInKhr,
      cashOutUsd,
      cashOutKhr,
      expectedUsd,
      expectedKhr,
      actualUsd: s.actual_usd !== null && s.actual_usd !== undefined ? round4(Number(s.actual_usd)) : null,
      actualKhr: s.actual_khr !== null && s.actual_khr !== undefined ? roundKhr(Number(s.actual_khr)) : null,
      differenceUsd:
        s.difference_usd !== null && s.difference_usd !== undefined
          ? round4(Number(s.difference_usd))
          : null,
      differenceKhr:
        s.difference_khr !== null && s.difference_khr !== undefined
          ? roundKhr(Number(s.difference_khr))
          : null,
    },
  };
}
