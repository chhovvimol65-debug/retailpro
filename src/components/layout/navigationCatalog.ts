import type React from 'react';
import {
  AlertTriangle,
  BarChart3,
  Barcode,
  Bell,
  BookOpen,
  Boxes,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FileBarChart2,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Layers,
  LayoutDashboard,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Tags,
  Truck,
  UserCheck,
  UserCog,
  Users,
  Wallet,
} from 'lucide-react';
import type { Messages } from '@/src/i18n';
import type { PermissionKey } from '@/src/types/domain';

export type FoundationTab =
  | 'overview'
  | 'dashboard'
  | 'reportsCenter'
  | 'notifications'
  | 'globalSearch'
  | 'systemAdmin'
  | 'posTerminal'
  | 'customers'
  | 'salesHistory'
  | 'products'
  | 'catalogMeta'
  | 'barcodes'
  | 'inventory'
  | 'stockCount'
  | 'damagedLost'
  | 'suppliers'
  | 'purchaseOrders'
  | 'receivingShipping'
  | 'paymentsCenter'
  | 'expenses'
  | 'financialLedger'
  | 'users'
  | 'roles'
  | 'sessions'
  | 'audit'
  | 'profile'
  | 'architecture'
  | 'database'
  | 'security'
  | 'roadmap';

export type NavCategoryTone = 'teal' | 'indigo' | 'amber' | 'sky' | 'emerald' | 'slate';

export interface NavItem {
  id: FoundationTab;
  label: string;
  shortLabelKm: string;
  shortLabelEn: string;
  icon: React.ComponentType<{ className?: string }>;
  visible: boolean;
  tone: NavCategoryTone;
  featured?: boolean;
}

export interface NavGroup {
  id: string;
  titleEn: string;
  titleKm: string;
  items: NavItem[];
}

export function buildNavigationGroups(
  messages: Messages,
  hasPermission: (permission: PermissionKey) => boolean,
): NavGroup[] {
  return [
    {
      id: 'sales',
      titleEn: 'POS & Sales',
      titleKm: 'ការលក់ និងអតិថិជន',
      items: [
        {
          id: 'posTerminal',
          label: messages.nav.posTerminal,
          shortLabelKm: 'បញ្ជរលក់',
          shortLabelEn: 'POS',
          icon: ShoppingCart,
          visible: hasPermission('pos.access'),
          tone: 'teal',
          featured: true,
        },
        {
          id: 'salesHistory',
          label: messages.nav.salesHistory,
          shortLabelKm: 'វិក្កយបត្រ & COD',
          shortLabelEn: 'Sales & COD',
          icon: Receipt,
          visible: hasPermission('pos.access'),
          tone: 'teal',
        },
        {
          id: 'customers',
          label: messages.nav.customers,
          shortLabelKm: 'អតិថិជន',
          shortLabelEn: 'Customers',
          icon: UserCheck,
          visible: hasPermission('pos.access'),
          tone: 'teal',
        },
      ],
    },
    {
      id: 'overview',
      titleEn: 'Overview & Analytics',
      titleKm: 'ទិដ្ឋភាព និងការវិភាគ',
      items: [
        {
          id: 'dashboard',
          label: messages.nav.dashboard,
          shortLabelKm: 'ផ្ទាំងវិភាគ',
          shortLabelEn: 'Analytics',
          icon: BarChart3,
          visible: hasPermission('dashboard.view'),
          tone: 'indigo',
        },
        {
          id: 'reportsCenter',
          label: messages.nav.reportsCenter,
          shortLabelKm: 'របាយការណ៍',
          shortLabelEn: 'Reports',
          icon: FileBarChart2,
          visible: hasPermission('reports.view'),
          tone: 'indigo',
        },
        {
          id: 'notifications',
          label: messages.nav.notifications,
          shortLabelKm: 'ជូនដំណឹង',
          shortLabelEn: 'Alerts',
          icon: Bell,
          visible: true,
          tone: 'indigo',
        },
        {
          id: 'globalSearch',
          label: messages.nav.globalSearch,
          shortLabelKm: 'ស្វែងរក',
          shortLabelEn: 'Search',
          icon: Search,
          visible: true,
          tone: 'indigo',
        },
        {
          id: 'overview',
          label: messages.nav.overview,
          shortLabelKm: 'ទិដ្ឋភាពទូទៅ',
          shortLabelEn: 'Overview',
          icon: LayoutDashboard,
          visible: true,
          tone: 'slate',
        },
      ],
    },
    {
      id: 'inventory',
      titleEn: 'Catalog & Inventory',
      titleKm: 'ទំនិញ និងស្តុក',
      items: [
        {
          id: 'products',
          label: messages.nav.products,
          shortLabelKm: 'ទំនិញ',
          shortLabelEn: 'Products',
          icon: ShoppingBag,
          visible: hasPermission('products.view'),
          tone: 'amber',
        },
        {
          id: 'inventory',
          label: messages.nav.inventory,
          shortLabelKm: 'ស្តុកឃ្លាំង',
          shortLabelEn: 'Inventory',
          icon: Boxes,
          visible: hasPermission('inventory.view'),
          tone: 'amber',
        },
        {
          id: 'stockCount',
          label: messages.nav.stockCount,
          shortLabelKm: 'រាប់ស្តុក',
          shortLabelEn: 'Stock Count',
          icon: ClipboardCheck,
          visible: hasPermission('inventory.view'),
          tone: 'amber',
        },
        {
          id: 'damagedLost',
          label: messages.nav.damagedLost,
          shortLabelKm: 'ខូច & បាត់',
          shortLabelEn: 'Damaged',
          icon: AlertTriangle,
          visible: hasPermission('inventory.view'),
          tone: 'amber',
        },
        {
          id: 'catalogMeta',
          label: messages.nav.catalogMeta,
          shortLabelKm: 'ម៉ាក & ប្រភេទ',
          shortLabelEn: 'Catalog',
          icon: Tags,
          visible: hasPermission('products.view'),
          tone: 'amber',
        },
        {
          id: 'barcodes',
          label: messages.nav.barcodes,
          shortLabelKm: 'បាកូដ',
          shortLabelEn: 'Barcodes',
          icon: Barcode,
          visible: hasPermission('products.view'),
          tone: 'amber',
        },
      ],
    },
    {
      id: 'finance',
      titleEn: 'Purchasing & Finance',
      titleKm: 'ការបញ្ជាទិញ និងហិរញ្ញវត្ថុ',
      items: [
        {
          id: 'suppliers',
          label: messages.nav.suppliers,
          shortLabelKm: 'អ្នកផ្គត់ផ្គង់',
          shortLabelEn: 'Suppliers',
          icon: Building2,
          visible: hasPermission('purchases.view'),
          tone: 'sky',
        },
        {
          id: 'purchaseOrders',
          label: messages.nav.purchaseOrders,
          shortLabelKm: 'បញ្ជាទិញ',
          shortLabelEn: 'Purchases',
          icon: FileSpreadsheet,
          visible: hasPermission('purchases.view'),
          tone: 'sky',
        },
        {
          id: 'receivingShipping',
          label: messages.nav.receivingShipping,
          shortLabelKm: 'ទទួលទំនិញ',
          shortLabelEn: 'Receiving',
          icon: Truck,
          visible: hasPermission('purchases.view'),
          tone: 'sky',
        },
        {
          id: 'paymentsCenter',
          label: messages.nav.paymentsCenter,
          shortLabelKm: 'ការទូទាត់',
          shortLabelEn: 'Payments',
          icon: Wallet,
          visible:
            hasPermission('pos.access') ||
            hasPermission('purchases.view') ||
            hasPermission('expenses.create') ||
            hasPermission('reports.view'),
          tone: 'emerald',
        },
        {
          id: 'expenses',
          label: messages.nav.expenses,
          shortLabelKm: 'ចំណាយ',
          shortLabelEn: 'Expenses',
          icon: FileCheck2,
          visible:
            hasPermission('expenses.create') ||
            hasPermission('expenses.approve') ||
            hasPermission('reports.view'),
          tone: 'emerald',
        },
        {
          id: 'financialLedger',
          label: messages.nav.financialLedger,
          shortLabelKm: 'គណនេយ្យ & P&L',
          shortLabelEn: 'Ledger & P&L',
          icon: BookOpen,
          visible: hasPermission('reports.view'),
          tone: 'emerald',
        },
      ],
    },
    {
      id: 'admin',
      titleEn: 'Administration & System',
      titleKm: 'រដ្ឋបាល និងប្រព័ន្ធ',
      items: [
        {
          id: 'users',
          label: messages.nav.users,
          shortLabelKm: 'អ្នកប្រើប្រាស់',
          shortLabelEn: 'Users',
          icon: Users,
          visible: hasPermission('users.manage'),
          tone: 'slate',
        },
        {
          id: 'roles',
          label: messages.nav.roles,
          shortLabelKm: 'តួនាទី & សិទ្ធិ',
          shortLabelEn: 'Roles',
          icon: KeyRound,
          visible: hasPermission('roles.manage'),
          tone: 'slate',
        },
        {
          id: 'sessions',
          label: messages.nav.sessions,
          shortLabelKm: 'ឧបករណ៍',
          shortLabelEn: 'Sessions',
          icon: Smartphone,
          visible: true,
          tone: 'slate',
        },
        {
          id: 'audit',
          label: messages.nav.audit,
          shortLabelKm: 'សវនកម្ម',
          shortLabelEn: 'Audit Logs',
          icon: FileText,
          visible: hasPermission('audit.view'),
          tone: 'slate',
        },
        {
          id: 'profile',
          label: messages.nav.profile,
          shortLabelKm: 'គណនីខ្ញុំ',
          shortLabelEn: 'Profile',
          icon: UserCog,
          visible: true,
          tone: 'slate',
        },
        {
          id: 'systemAdmin',
          label: messages.nav.systemAdmin,
          shortLabelKm: 'ការកំណត់ប្រព័ន្ធ',
          shortLabelEn: 'Settings',
          icon: Settings,
          visible: hasPermission('settings.manage') || hasPermission('backups.manage'),
          tone: 'slate',
        },
        {
          id: 'architecture',
          label: messages.nav.architecture,
          shortLabelKm: 'ស្ថាបត្យកម្ម',
          shortLabelEn: 'Architecture',
          icon: Layers,
          visible: true,
          tone: 'slate',
        },
        {
          id: 'database',
          label: messages.nav.database,
          shortLabelKm: 'មូលដ្ឋានទិន្នន័យ',
          shortLabelEn: 'Database',
          icon: Database,
          visible: true,
          tone: 'slate',
        },
        {
          id: 'security',
          label: messages.nav.security,
          shortLabelKm: 'សាកល្បងសិទ្ធិ',
          shortLabelEn: 'RBAC',
          icon: ShieldCheck,
          visible: true,
          tone: 'slate',
        },
        {
          id: 'roadmap',
          label: messages.nav.roadmap,
          shortLabelKm: 'ផែនទីប្រព័ន្ធ',
          shortLabelEn: 'Roadmap',
          icon: CheckCircle2,
          visible: true,
          tone: 'slate',
        },
      ],
    },
  ];
}
