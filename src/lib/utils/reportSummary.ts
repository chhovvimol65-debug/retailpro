import { formatMoney } from '@/src/lib/utils/currency';
import type { Locale } from '@/src/types/domain';

interface SummaryLabelEntry {
  en: string;
  km: string;
  kind?: 'usd' | 'khr' | 'pct' | 'int' | 'text';
  tone?: 'neutral' | 'positive' | 'negative' | 'warning';
}

const REPORT_SUMMARY_LABELS: Record<string, SummaryLabelEntry> = {
  // P&L & Gross Profit
  grossSalesUsd: { en: 'Gross Sales', km: 'ការលក់ដុល', kind: 'usd' },
  salesReturnsUsd: { en: 'Sales Returns', km: 'ការបង្វិលទំនិញ', kind: 'usd', tone: 'warning' },
  netRevenueUsd: { en: 'Net Revenue', km: 'ចំណូលសុទ្ធ', kind: 'usd', tone: 'positive' },
  historicalCogsUsd: { en: 'COGS (Historical)', km: 'ថ្លៃដើមលក់ (COGS)', kind: 'usd' },
  soldCogsAdjustmentUsd: { en: 'COGS Adjustment', km: 'កែតម្រូវថ្លៃដើមលក់', kind: 'usd' },
  totalCogsUsd: { en: 'Total COGS', km: 'ថ្លៃដើមទំនិញសរុប', kind: 'usd' },
  grossProfitUsd: { en: 'Gross Profit', km: 'ប្រាក់ចំណេញដុល', kind: 'usd', tone: 'positive' },
  grossMarginPct: { en: 'Gross Margin', km: 'អត្រាចំណេញដុល', kind: 'pct', tone: 'positive' },
  operatingExpensesUsd: { en: 'Operating Expenses', km: 'ចំណាយប្រតិបត្តិការ', kind: 'usd', tone: 'warning' },
  inventoryLossExpenseUsd: { en: 'Inventory Loss', km: 'ចំណាយខូច/បាត់ស្តុក', kind: 'usd', tone: 'warning' },
  shippingExpenseUsd: { en: 'Shipping Expense', km: 'ចំណាយដឹកជញ្ជូន', kind: 'usd' },
  totalExpensesUsd: { en: 'Total Expenses', km: 'ចំណាយសរុប', kind: 'usd', tone: 'warning' },
  netProfitUsd: { en: 'Net Profit', km: 'ប្រាក់ចំណេញសុទ្ធ', kind: 'usd', tone: 'positive' },
  remainingInventoryAdjustmentUsd: {
    en: 'Remaining Stock Cost Adj.',
    km: 'កែតម្រូវថ្លៃដើមស្តុកនៅសល់',
    kind: 'usd',
  },

  // Sales
  invoiceCount: { en: 'Invoices', km: 'ចំនួនវិក្កយបត្រ', kind: 'int' },
  totalSalesUsd: { en: 'Total Sales', km: 'ការលក់សរុប', kind: 'usd', tone: 'positive' },
  totalPaidUsd: { en: 'Collected', km: 'បានទូទាត់', kind: 'usd', tone: 'positive' },
  totalOutstandingUsd: { en: 'Outstanding Debt', km: 'ជំពាក់នៅសល់', kind: 'usd', tone: 'warning' },
  totalCostUsd: { en: 'Total Cost (COGS)', km: 'ថ្លៃដើមសរុប', kind: 'usd' },

  // Stock
  skuCount: { en: 'Variant SKUs', km: 'ចំនួនកូដទំនិញ', kind: 'int' },
  totalQuantityPcs: { en: 'Total Stock (PCS)', km: 'បរិមាណស្តុកសរុប', kind: 'int' },
  totalStockValueUsd: { en: 'Stock Valuation', km: 'តម្លៃស្តុកសរុប', kind: 'usd', tone: 'positive' },
  totalCostValueUsd: { en: 'Stock Valuation', km: 'តម្លៃស្តុកសរុប', kind: 'usd', tone: 'positive' },
  lowStockCount: { en: 'Low Stock Items', km: 'ទំនិញជិតអស់ស្តុក', kind: 'int', tone: 'warning' },
  outOfStockCount: { en: 'Out of Stock', km: 'ទំនិញអស់ស្តុក', kind: 'int', tone: 'negative' },
  negativeStockCount: { en: 'Negative Stock', km: 'ស្តុកអវិជ្ជមាន', kind: 'int', tone: 'negative' },

  // Purchases & Expenses
  poCount: { en: 'Purchase Orders', km: 'ចំនួនការបញ្ជាទិញ', kind: 'int' },
  totalPoUsd: { en: 'Total PO Value', km: 'តម្លៃបញ្ជាទិញសរុប', kind: 'usd' },
  expenseCount: { en: 'Expense Claims', km: 'ចំនួនកំណត់ត្រាចំណាយ', kind: 'int' },
  totalApprovedUsd: { en: 'Approved Expenses', km: 'ចំណាយអនុម័តរួច', kind: 'usd' },
  totalUnpaidUsd: { en: 'Unpaid Balance', km: 'នៅសល់មិនទាន់បង់', kind: 'usd', tone: 'warning' },

  // Customer & Supplier Debt
  customerCount: { en: 'Customers with Debt', km: 'អតិថិជនជំពាក់', kind: 'int' },
  supplierCount: { en: 'Suppliers with Balance', km: 'អ្នកផ្គត់ផ្គង់ជំពាក់', kind: 'int' },
  totalReceivableUsd: { en: 'Total Receivable', km: 'បំណុលអតិថិជនសរុប', kind: 'usd', tone: 'warning' },
  totalPayableUsd: { en: 'Total Payable', km: 'បំណុលត្រូវបង់សរុប', kind: 'usd', tone: 'warning' },
  bucket0To30Usd: { en: '0–30 Days', km: '០–៣០ ថ្ងៃ', kind: 'usd' },
  bucket31To60Usd: { en: '31–60 Days', km: '៣១–៦០ ថ្ងៃ', kind: 'usd' },
  bucket61To90Usd: { en: '61–90 Days', km: '៦១–៩០ ថ្ងៃ', kind: 'usd', tone: 'warning' },
  bucketOver90Usd: { en: '90+ Days Overdue', km: 'លើស ៩០ ថ្ងៃ', kind: 'usd', tone: 'negative' },

  // COD Stuck
  stuckOrderCount: { en: 'Stuck COD Parcels', km: 'បញ្ញើ COD ជាប់គាំង', kind: 'int', tone: 'warning' },
  totalAtRiskUsd: { en: 'Stuck COD Value', km: 'ទឹកប្រាក់ COD ជាប់គាំង', kind: 'usd', tone: 'negative' },
  maxDaysStuck: { en: 'Max Days Stuck', km: 'ថ្ងៃជាប់គាំងយូរបំផុត', kind: 'int', tone: 'warning' },

  // Balance Sheet
  totalAssetsUsd: { en: 'Total Assets', km: 'ទ្រព្យសកម្មសរុប', kind: 'usd', tone: 'positive' },
  totalLiabilitiesUsd: { en: 'Total Liabilities', km: 'បំណុលសរុប', kind: 'usd', tone: 'warning' },
  contributedEquityUsd: { en: 'Contributed Equity', km: 'ដើមទុនចូលរួម', kind: 'usd' },
  currentNetEarningsUsd: { en: 'Current Net Earnings', km: 'ចំណេញសុទ្ធមិនទាន់បិទគ្រា', kind: 'usd', tone: 'positive' },
  totalEquityUsd: { en: 'Total Equity', km: 'មូលធនសរុប', kind: 'usd', tone: 'positive' },
  totalLiabilitiesAndEquityUsd: {
    en: 'Liabilities + Equity',
    km: 'បំណុល + មូលធន',
    kind: 'usd',
    tone: 'positive',
  },
  balanceVarianceUsd: { en: 'Balance Sheet Variance', km: 'គម្លាតតុល្យការ', kind: 'usd', tone: 'warning' },

  // Cash Flow Book
  openingTotalUsd: { en: 'Opening Cash & Bank', km: 'សាច់ប្រាក់ & ធនាគារដើមគ្រា', kind: 'usd' },
  totalInflowUsd: { en: 'Total Cash Inflows', km: 'ចំណូលសាច់ប្រាក់សរុប', kind: 'usd', tone: 'positive' },
  totalOutflowUsd: { en: 'Total Cash Outflows', km: 'ចំណាយសាច់ប្រាក់សរុប', kind: 'usd', tone: 'warning' },
  netCashChangeUsd: { en: 'Net Cash Change', km: 'បម្រែបម្រួលសាច់ប្រាក់សុទ្ធ', kind: 'usd', tone: 'positive' },
  closingTotalUsd: { en: 'Closing Cash & Bank', km: 'សាច់ប្រាក់ & ធនាគារចុងគ្រា', kind: 'usd', tone: 'positive' },
  closingCashUsd: { en: 'Closing Cash (1010)', km: 'សាច់ប្រាក់ក្នុងដៃចុងគ្រា (1010)', kind: 'usd' },
  closingBankUsd: { en: 'Closing Bank / QR (1020)', km: 'ធនាគារ / QR ចុងគ្រា (1020)', kind: 'usd' },
  closingCodClearingUsd: {
    en: 'Courier COD Clearing (1030 Memo)',
    km: 'ប្រាក់ COD កំពុងរង់ចាំ (1030)',
    kind: 'usd',
    tone: 'warning',
  },
};

function humanizeCamelKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/Usd$/i, '(USD)')
    .replace(/Khr$/i, '(KHR)')
    .replace(/Pct$/i, '(%)')
    .replace(/^./, (c) => c.toUpperCase());
}

export function formatReportSummaryLabel(key: string, locale: Locale): string {
  const entry = REPORT_SUMMARY_LABELS[key];
  if (entry) {
    return locale === 'km' ? entry.km : entry.en;
  }
  return humanizeCamelKey(key);
}

export function formatReportSummaryValue(key: string, value: unknown): string {
  const entry = REPORT_SUMMARY_LABELS[key];
  const lower = key.toLowerCase();
  const num = Number(value ?? 0);

  if (entry?.kind === 'usd' || (!entry && lower.includes('usd'))) {
    return formatMoney(Number.isFinite(num) ? num : 0, 'USD');
  }
  if (entry?.kind === 'khr' || (!entry && lower.includes('khr'))) {
    return formatMoney(Number.isFinite(num) ? num : 0, 'KHR');
  }
  if (entry?.kind === 'pct' || (!entry && (lower.includes('pct') || lower.includes('margin')))) {
    return `${(Number.isFinite(num) ? num : 0).toFixed(2)}%`;
  }
  if (entry?.kind === 'int' && Number.isFinite(num)) {
    return num.toLocaleString();
  }
  return String(value ?? '0');
}

export function getReportSummaryTone(
  key: string,
  value: unknown,
): 'neutral' | 'positive' | 'negative' | 'warning' {
  const num = Number(value);
  if (Number.isFinite(num) && num < 0) {
    return 'negative';
  }
  const entry = REPORT_SUMMARY_LABELS[key];
  if (entry?.tone) {
    if ((entry.tone === 'warning' || entry.tone === 'negative') && Number.isFinite(num) && num === 0) {
      return 'neutral';
    }
    return entry.tone;
  }
  return 'neutral';
}
