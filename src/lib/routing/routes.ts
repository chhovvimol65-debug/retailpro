import type { FoundationTab } from '@/src/components/layout/navigationCatalog';

export interface RouteState {
  tab: FoundationTab;
  standalonePos: boolean;
}

export interface ParsedRouteState extends RouteState {
  hadLegacyQuery: boolean;
}

export const STANDALONE_POS_PATH = '/admin/pos';

export const VALID_TABS = new Set<FoundationTab>([
  'overview',
  'analyticsReports',
  'notifications',
  'globalSearch',
  'systemAdmin',
  'posTerminal',
  'customers',
  'salesHistory',
  'products',
  'catalogMeta',
  'barcodes',
  'inventory',
  'stockCount',
  'damagedLost',
  'suppliers',
  'purchaseOrders',
  'receivingShipping',
  'paymentsCenter',
  'expenses',
  'financialLedger',
  'users',
  'roles',
  'sessions',
  'audit',
  'profile',
  'architecture',
  'database',
  'security',
  'roadmap',
]);

export const TAB_TO_PATH: Record<FoundationTab, string> = {
  overview: '/',
  posTerminal: '/admin/pos-terminal',
  salesHistory: '/admin/sales',
  customers: '/admin/customers',
  analyticsReports: '/admin/analytics',
  notifications: '/admin/notifications',
  globalSearch: '/admin/search',
  products: '/admin/products',
  inventory: '/admin/inventory',
  stockCount: '/admin/stock-count',
  damagedLost: '/admin/damaged-lost',
  catalogMeta: '/admin/catalog',
  barcodes: '/admin/barcodes',
  suppliers: '/admin/suppliers',
  purchaseOrders: '/admin/purchase-orders',
  receivingShipping: '/admin/receiving',
  paymentsCenter: '/admin/payments',
  expenses: '/admin/expenses',
  financialLedger: '/admin/ledger',
  users: '/admin/users',
  roles: '/admin/roles',
  sessions: '/admin/sessions',
  audit: '/admin/audit-logs',
  profile: '/admin/profile',
  systemAdmin: '/admin/settings',
  architecture: '/admin/architecture',
  database: '/admin/database',
  security: '/admin/security',
  roadmap: '/admin/roadmap',
};

const PATH_TO_ROUTE = new Map<string, RouteState>();

// Canonical paths
for (const [tab, routePath] of Object.entries(TAB_TO_PATH) as Array<[FoundationTab, string]>) {
  PATH_TO_ROUTE.set(routePath, { tab, standalonePos: false });
}

// Standalone POS canonical path + alias
PATH_TO_ROUTE.set(STANDALONE_POS_PATH, { tab: 'posTerminal', standalonePos: true });
PATH_TO_ROUTE.set('/pos', { tab: 'posTerminal', standalonePos: true });

// Convenient short & legacy path aliases
const PATH_ALIASES: Array<[string, RouteState]> = [
  ['/admin', { tab: 'overview', standalonePos: false }],
  ['/admin/overview', { tab: 'overview', standalonePos: false }],
  ['/pos-terminal', { tab: 'posTerminal', standalonePos: false }],
  ['/sales', { tab: 'salesHistory', standalonePos: false }],
  ['/admin/sales-history', { tab: 'salesHistory', standalonePos: false }],
  ['/customers', { tab: 'customers', standalonePos: false }],
  ['/analytics', { tab: 'analyticsReports', standalonePos: false }],
  ['/admin/dashboard', { tab: 'analyticsReports', standalonePos: false }],
  ['/dashboard', { tab: 'analyticsReports', standalonePos: false }],
  ['/admin/reports', { tab: 'analyticsReports', standalonePos: false }],
  ['/reports', { tab: 'analyticsReports', standalonePos: false }],
  ['/admin/reports-center', { tab: 'analyticsReports', standalonePos: false }],
  ['/notifications', { tab: 'notifications', standalonePos: false }],
  ['/search', { tab: 'globalSearch', standalonePos: false }],
  ['/admin/global-search', { tab: 'globalSearch', standalonePos: false }],
  ['/products', { tab: 'products', standalonePos: false }],
  ['/inventory', { tab: 'inventory', standalonePos: false }],
  ['/stock-count', { tab: 'stockCount', standalonePos: false }],
  ['/damaged-lost', { tab: 'damagedLost', standalonePos: false }],
  ['/catalog', { tab: 'catalogMeta', standalonePos: false }],
  ['/admin/catalog-meta', { tab: 'catalogMeta', standalonePos: false }],
  ['/barcodes', { tab: 'barcodes', standalonePos: false }],
  ['/suppliers', { tab: 'suppliers', standalonePos: false }],
  ['/purchase-orders', { tab: 'purchaseOrders', standalonePos: false }],
  ['/receiving', { tab: 'receivingShipping', standalonePos: false }],
  ['/admin/receiving-shipping', { tab: 'receivingShipping', standalonePos: false }],
  ['/payments', { tab: 'paymentsCenter', standalonePos: false }],
  ['/admin/payments-center', { tab: 'paymentsCenter', standalonePos: false }],
  ['/expenses', { tab: 'expenses', standalonePos: false }],
  ['/ledger', { tab: 'financialLedger', standalonePos: false }],
  ['/admin/financial-ledger', { tab: 'financialLedger', standalonePos: false }],
  ['/users', { tab: 'users', standalonePos: false }],
  ['/roles', { tab: 'roles', standalonePos: false }],
  ['/sessions', { tab: 'sessions', standalonePos: false }],
  ['/audit-logs', { tab: 'audit', standalonePos: false }],
  ['/admin/audit', { tab: 'audit', standalonePos: false }],
  ['/profile', { tab: 'profile', standalonePos: false }],
  ['/settings', { tab: 'systemAdmin', standalonePos: false }],
  ['/admin/system-admin', { tab: 'systemAdmin', standalonePos: false }],
  ['/architecture', { tab: 'architecture', standalonePos: false }],
  ['/database', { tab: 'database', standalonePos: false }],
  ['/security', { tab: 'security', standalonePos: false }],
  ['/roadmap', { tab: 'roadmap', standalonePos: false }],
];

for (const [aliasPath, state] of PATH_ALIASES) {
  PATH_TO_ROUTE.set(aliasPath, state);
}

export function normalizePathname(pathname: string): string {
  const trimmed = pathname.trim();
  if (!trimmed || trimmed === '/') {
    return '/';
  }
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const collapsed = withLeadingSlash.replace(/\/{2,}/g, '/');
  const withoutTrailing = collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
  return withoutTrailing.toLowerCase();
}

export function readRouteStateFromLocation(pathname: string, search = ''): ParsedRouteState {
  const params = new URLSearchParams(search);
  const view = params.get('view');
  const rawTab = params.get('tab');

  if (view === 'pos' || (rawTab === 'posTerminal' && params.get('fullscreen') === '1')) {
    return { tab: 'posTerminal', standalonePos: true, hadLegacyQuery: true };
  }
  if (rawTab === 'dashboard' || rawTab === 'reportsCenter') {
    return { tab: 'analyticsReports', standalonePos: false, hadLegacyQuery: true };
  }
  if (rawTab && VALID_TABS.has(rawTab as FoundationTab)) {
    return { tab: rawTab as FoundationTab, standalonePos: false, hadLegacyQuery: true };
  }

  const normalized = normalizePathname(pathname);
  const matched = PATH_TO_ROUTE.get(normalized);
  if (matched) {
    return { ...matched, hadLegacyQuery: false };
  }

  return { tab: 'overview', standalonePos: false, hadLegacyQuery: false };
}

export function buildRoutePath(
  tab: FoundationTab,
  options?: { standalone?: boolean },
): string {
  if (options?.standalone && tab === 'posTerminal') {
    return STANDALONE_POS_PATH;
  }
  return TAB_TO_PATH[tab] ?? '/';
}

export function buildRouteUrl(
  tab: FoundationTab,
  options?: {
    standalone?: boolean;
    currentSearch?: string;
    currentHash?: string;
  },
): string {
  const path = buildRoutePath(tab, options);
  const params = new URLSearchParams(options?.currentSearch ?? '');
  params.delete('view');
  params.delete('fullscreen');
  params.delete('tab');
  const queryString = params.toString();
  const hash = options?.currentHash ?? '';
  return `${path}${queryString ? `?${queryString}` : ''}${hash}`;
}
