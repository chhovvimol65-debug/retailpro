export type Locale = 'km' | 'en';
export type CurrencyCode = 'USD' | 'KHR';
export type ThemeMode = 'light' | 'dark' | 'system';

export type DefaultRoleKey = 'admin' | 'manager' | 'cashier' | 'stock_keeper';

export type PermissionAction =
  | 'view'
  | 'create'
  | 'edit'
  | 'delete'
  | 'approve'
  | 'reject'
  | 'export'
  | 'print'
  | 'manage_settings';

export type PermissionKey =
  | 'dashboard.view'
  | 'products.view'
  | 'products.create'
  | 'products.edit'
  | 'products.delete'
  | 'inventory.view'
  | 'inventory.adjust'
  | 'inventory.approve'
  | 'purchases.view'
  | 'purchases.create'
  | 'purchases.approve'
  | 'pos.access'
  | 'pos.discount'
  | 'sales.void'
  | 'cod.waybill.manage'
  | 'cod.variance.approve'
  | 'cod.received.confirm'
  | 'expenses.create'
  | 'expenses.approve'
  | 'payments.supplier.create'
  | 'reports.view'
  | 'reports.export'
  | 'users.manage'
  | 'roles.manage'
  | 'settings.manage'
  | 'audit.view'
  | 'backups.manage';

export type UserOverrideEffect = 'ALLOW' | 'DENY';

export interface UserPermissionOverride {
  permissionKey: PermissionKey;
  effect: UserOverrideEffect;
}

export interface AuthUserProfile {
  id: string;
  username: string;
  email: string | null;
  fullNameEn: string;
  fullNameKm: string | null;
  phone?: string | null;
  roleId: string;
  roleKey: string;
  roleNameEn?: string;
  roleNameKm?: string;
  isActive: boolean;
  preferredLocale: Locale;
  preferredTheme: ThemeMode;
}

export interface RoleSummary {
  id: string;
  roleKey: string;
  nameEn: string;
  nameKm: string;
  descriptionEn: string | null;
  descriptionKm: string | null;
  isSystemRole: boolean;
  isActive: boolean;
  permissions: PermissionKey[];
}

export interface UserSessionRecord {
  id: string;
  userId: string;
  authSessionId: string;
  deviceLabel: string | null;
  browserLabel: string | null;
  ipAddress: string | null;
  loginAt: string;
  lastActiveAt: string;
  revokedAt: string | null;
  isCurrent: boolean;
}

export interface AuditLogRecord {
  id: string;
  actorUserId: string | null;
  actorEmail: string | null;
  action: string;
  module: string;
  recordId: string;
  beforeValue: unknown;
  afterValue: unknown;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ExchangeRateSnapshot {
  baseCurrency: 'USD';
  quoteCurrency: 'KHR';
  rateUsdToKhr: number;
  capturedAt: string;
}

export interface BilingualText {
  km: string;
  en: string;
}

export interface ApiHealthStatus {
  status: 'ok';
  service: 'retailpro-api';
  phase: string;
  timestamp: string;
  supabase: {
    browserConfigured: boolean;
    serverConfigured: boolean;
    serviceRoleConfigured: boolean;
    connected: boolean;
    schemaReady: boolean;
    phase3SchemaReady: boolean;
    phase4SchemaReady: boolean;
    phase5SchemaReady: boolean;
    phase6SchemaReady: boolean;
    phase7SchemaReady: boolean;
    seeded: boolean;
  };
  environment: {
    nodeEnv: string;
    defaultLocale: Locale;
    defaultCurrency: CurrencyCode;
  };
  operations?: {
    region: string;
    upstashConfigured: boolean;
    jwtSecretConfigured: boolean;
    jwksVerified: boolean;
    appliedMigrationsCount: number;
    sentryConfigured: boolean;
    enforceAdminMfa?: boolean;
    activeAdminCount?: number;
    adminsWithoutTotpCount?: number;
    waybillAiUsage?: {
      usageDate: string;
      globalUsed: number;
      globalLimit: number;
      userLimit: number;
    };
  };
  warnings?: string[];
}

export type StockCondition = 'AVAILABLE' | 'DAMAGED' | 'LOST' | 'RETURN_PENDING';

export type CountScopeType =
  | 'FULL'
  | 'PARTIAL'
  | 'VARIANT'
  | 'CATEGORY'
  | 'LOCATION'
  | 'SCHEDULED';

export type CountConcurrencyMode =
  | 'BLOCK_OPERATIONS'
  | 'TRACK_MOVEMENTS'
  | 'FREEZE_SNAPSHOT';

export interface BrandRecord {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  descriptionEn: string | null;
  descriptionKm: string | null;
  isActive: boolean;
}

export interface CategoryRecord {
  id: string;
  code: string;
  skuPrefix: string;
  parentId: string | null;
  nameEn: string;
  nameKm: string;
  isActive: boolean;
}

export interface ColorRecord {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  hexCode: string | null;
  isActive: boolean;
}

export interface SizeRecord {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  sortOrder: number;
  isActive: boolean;
}

export interface WarehouseLocationRecord {
  id: string;
  warehouseId: string;
  locationCode: string;
  rack: string;
  shelf: string;
  bin: string;
  maxPcsCapacity: number | null;
  maxVolumeCm3: number | null;
  maxWeightKg: number | null;
  isActive: boolean;
  usedPcs?: number;
  usedVolumeCm3?: number;
  usedWeightKg?: number;
  pcsPct?: number | null;
  volumePct?: number | null;
  weightPct?: number | null;
  capacityStatus?: 'OK' | 'WARNING' | 'EXCEEDED';
}

export interface ProductVariantRecord {
  id: string;
  productId: string;
  colorId: string;
  colorCode?: string;
  colorNameEn?: string;
  colorNameKm?: string;
  colorHex?: string | null;
  sizeId: string;
  sizeCode?: string;
  sizeNameEn?: string;
  sizeNameKm?: string;
  sku: string;
  imageFileId?: string | null;
  imageUrl: string | null;
  externalImageUrl?: string | null;
  minStockPcs: number;
  weightKgOverride: number | null;
  lengthCmOverride: number | null;
  widthCmOverride: number | null;
  heightCmOverride: number | null;
  volumeCm3Override: number | null;
  locationOverrideId: string | null;
  currentWacUsd?: number;
  isActive: boolean;
  totalAvailablePcs?: number;
}

export interface ProductRecord {
  id: string;
  sku: string;
  barcode: string | null;
  nameEn: string;
  nameKm: string;
  descriptionEn: string | null;
  descriptionKm: string | null;
  categoryId: string;
  categoryNameEn?: string;
  categoryNameKm?: string;
  brandId: string | null;
  brandNameEn?: string | null;
  brandNameKm?: string | null;
  retailPriceUsd: number;
  retailPriceKhr: number;
  wholesalePriceUsd: number;
  wholesalePriceKhr: number;
  weightKg: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  volumeCm3: number | null;
  defaultLocationId: string | null;
  imageFileId?: string | null;
  imageUrl?: string | null;
  externalImageUrl?: string | null;
  isActive: boolean;
  variants?: ProductVariantRecord[];
  variantCount?: number;
  totalAvailablePcs?: number;
}

export interface BarcodeLabelTemplateRecord {
  id: string;
  name: string;
  presetCode: '40x30' | '50x30' | '60x40' | 'CUSTOM';
  widthMm: number;
  heightMm: number;
  columns: number;
  columnGapMm: number;
  marginTopMm: number;
  marginRightMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  paddingMm: number;
  fontSizePt: number;
  textPosition: 'TOP' | 'BOTTOM' | 'BOTH';
  textAlign: 'left' | 'center' | 'right';
  showName: boolean;
  showSku: boolean;
  showPrice: boolean;
  isDefault: boolean;
  isActive: boolean;
}

export interface InventoryBalanceRecord {
  id: string;
  variantId: string;
  variantSku: string;
  productId: string;
  productSku: string;
  productBarcode?: string | null;
  productNameEn: string;
  productNameKm: string;
  colorNameEn: string;
  colorNameKm: string;
  sizeCode: string;
  minStockPcs: number;
  warehouseId: string;
  locationId: string;
  locationCode: string;
  stockCondition: StockCondition;
  quantityPcs: number;
  wacUsdSnapshot?: number;
  updatedAt: string;
}

export interface StockMovementRecord {
  id: string;
  variantId: string;
  variantSku: string;
  productNameEn: string;
  productNameKm: string;
  locationCode: string;
  stockCondition: StockCondition;
  movementType: string;
  quantityDeltaPcs: number;
  balanceAfterPcs: number;
  unitCostUsdSnapshot?: number;
  fxRateSnapshot: number;
  referenceType: string;
  referenceNumber: string | null;
  notes: string | null;
  actorEmail: string | null;
  createdAt: string;
}

export interface VarianceReasonRecord {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  category: 'OPENING' | 'SHORTAGE' | 'SURPLUS' | 'DAMAGE' | 'LOSS' | 'RECOVERY';
  financialTreatment: 'EXPENSE_LOSS' | 'INVENTORY_ADJUSTMENT' | 'NO_FINANCIAL_POSTING';
  requiresEvidence: boolean;
  isActive: boolean;
}

// ----------------------------------------------------------------------------
// Phase 4 — Purchase & Shipping Management Types
// ----------------------------------------------------------------------------
export type BudgetPeriodType = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL';
export type PurchaseOrderStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'APPROVED'
  | 'PARTIALLY_RECEIVED'
  | 'RECEIVED'
  | 'CLOSED_EARLY'
  | 'REJECTED'
  | 'CANCELLED';
export type ShipmentDeliveryStatus = 'PENDING' | 'IN_TRANSIT' | 'ARRIVED' | 'DELIVERED' | 'CANCELLED';
export type ShippingResponsibility = 'SHOP' | 'SUPPLIER' | 'SHARED';
export type CostAllocationMethod = 'BY_QTY' | 'BY_VALUE' | 'BY_WEIGHT';
export type AdditionalChargeType = 'PACKAGING' | 'LOADING' | 'UNLOADING' | 'HANDLING' | 'OTHER';

export interface SupplierRecord {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  addressEn: string | null;
  addressKm: string | null;
  paymentTermsDays: number;
  notes: string | null;
  isActive: boolean;
  payableBalanceUsd?: number;
  totalPurchasedUsd?: number;
  createdAt: string;
}

export interface PurchaseBudgetRecord {
  id: string;
  nameEn: string;
  nameKm: string;
  periodType: BudgetPeriodType;
  periodYear: number;
  periodNumber: number;
  categoryId: string | null;
  categoryNameEn?: string | null;
  categoryNameKm?: string | null;
  totalBudgetUsd: number;
  reservedAmountUsd: number;
  actualSpendUsd: number;
  availableBudgetUsd: number;
  isActive: boolean;
}

export interface CostVarianceRuleRecord {
  id: string;
  nameEn: string;
  nameKm: string;
  scopeType: 'DEFAULT' | 'SUPPLIER' | 'CATEGORY' | 'PRODUCT';
  supplierId: string | null;
  categoryId: string | null;
  productId: string | null;
  pctThreshold: number;
  fixedUsdThreshold: number;
  priority: number;
  isDefault: boolean;
  isActive: boolean;
}

export interface ShippingProviderRecord {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  awbPattern?: string | null;
  isActive: boolean;
}

// ----------------------------------------------------------------------------
// Phase 5 — POS & Sales Management Types
// ----------------------------------------------------------------------------
export type CustomerType = 'RETAIL' | 'WHOLESALE';
export type PosPriceType = 'RETAIL' | 'WHOLESALE';
export type PosDiscountType = 'NONE' | 'PERCENTAGE' | 'FIXED_AMOUNT';
export type SaleStatus = 'COMPLETED' | 'PARTIAL_PAID' | 'UNPAID' | 'COD' | 'VOID_PENDING' | 'VOIDED';
export type CodDeliveryStatus =
  | 'PENDING_DISPATCH'
  | 'IN_TRANSIT'
  | 'DELIVERED'
  | 'COLLECTED'
  | 'FAILED'
  | 'RETURNED';
export type CashSessionStatus = 'OPEN' | 'CLOSED';

export interface CustomerRecord {
  id: string;
  customerCode: string;
  customerType: CustomerType;
  nameEn: string;
  nameKm: string;
  phone: string | null;
  facebookName?: string | null;
  email: string | null;
  addressEn: string | null;
  addressKm: string | null;
  creditLimitUsd: number;
  outstandingBalanceUsd: number;
  availableCreditUsd: number;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface RoleDiscountLimitRecord {
  roleId: string;
  roleKey?: string;
  roleNameEn?: string;
  roleNameKm?: string;
  maxDiscountPct: number;
  maxDiscountUsd: number;
  allowWholesalePrice: boolean;
  allowCreditSale: boolean;
}

export interface VoidApprovalThresholdRecord {
  id: string;
  transactionType: 'SALE_VOID' | 'SALES_RETURN';
  roleId: string | null;
  roleKey?: string | null;
  autoApproveMaxUsd: number;
  requiresAdminAboveUsd: number;
  isActive: boolean;
}

export interface PosUserPreferenceRecord {
  userId: string;
  layoutMode: 'GRID' | 'LIST';
  cartPosition: 'RIGHT' | 'LEFT';
  defaultPriceType: PosPriceType;
  quickActions: string[];
}

export interface CashRegisterRecord {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  warehouseId: string;
  isActive: boolean;
}

export interface CashSessionRecord {
  id: string;
  sessionNumber: string;
  registerId: string;
  registerCode?: string;
  registerNameEn?: string;
  registerNameKm?: string;
  status: CashSessionStatus;
  openedBy: string;
  openedByEmail?: string | null;
  openedAt: string;
  openingUsd: number;
  openingKhr: number;
  cashInUsd: number;
  cashInKhr: number;
  cashOutUsd: number;
  cashOutKhr: number;
  expectedUsd: number;
  expectedKhr: number;
  actualUsd: number | null;
  actualKhr: number | null;
  differenceUsd: number | null;
  differenceKhr: number | null;
  closedBy: string | null;
  closedAt: string | null;
  closingNotes: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
}

export type CourierFeePaymentType = 'PP_CASH' | 'PP_PM' | 'CC_CASH' | 'OTHER';
export type ShipmentExtractionSource = 'MANUAL' | 'SCAN' | 'AI' | 'IMPORT';
export type WaybillReviewStatus =
  | 'DRAFT_AI'
  | 'NEEDS_RESCAN'
  | 'APPROVED'
  | 'LINKED'
  | 'REJECTED';
export type ShipmentReconciliationStatus =
  | 'UNRECONCILED'
  | 'MATCHED'
  | 'VARIANCE_FLAGGED'
  | 'SETTLED'
  | 'DISPUTED';

export interface CourierFeeRuleRecord {
  id: string;
  shippingProviderId: string;
  providerCode?: string;
  providerNameEn?: string;
  providerNameKm?: string;
  ruleName: string;
  feePct: number;
  roundingStepKhr: number;
  roundingMode: 'CEIL' | 'ROUND' | 'FLOOR';
  minFeeKhr: number;
  maxFeeKhr: number | null;
  toleranceKhr: number;
  effectiveFrom: string;
  isActive: boolean;
}

export interface CourierShipmentRecord {
  id: string;
  shippingProviderId: string;
  providerCode?: string | null;
  providerNameEn?: string | null;
  providerNameKm?: string | null;
  saleId: string | null;
  invoiceNumber?: string | null;
  saleStatus?: string | null;
  saleDeliveryStatus?: CodDeliveryStatus | null;
  saleAmountCollectedAt?: string | null;
  salePaidUsd?: number | null;
  saleOutstandingUsd?: number | null;
  saleTotalUsd?: number | null;
  saleFxRateSnapshot?: number | null;
  saleCourierName?: string | null;
  saleCustomerName?: string | null;
  saleCustomerPhone?: string | null;
  saleCustomerAddress?: string | null;
  saleRecipientFbName?: string | null;
  saleWrittenOffAt?: string | null;
  saleWrittenOffUsd?: number | null;
  awbNumber: string;
  waybillSortingCode: string | null;
  fbPageName: string | null;
  shipDate: string;
  labelPrintedAt: string | null;
  hubCode: string | null;
  serviceCode: string | null;
  deliveryBranch: string | null;
  branchPhone: string | null;
  recipientNameWaybill: string | null;
  recipientPhoneWaybill: string | null;
  recipientAddressWaybill: string | null;
  recipientFbName?: string | null;
  senderInfoWaybill: string | null;
  senderPhoneWaybill?: string | null;
  shippingFeePaymentType: CourierFeePaymentType;
  weightKg: number | null;
  deliveryFeeKhr: number;
  codAmountKhr: number;
  codAmountUsd: number | null;
  courierFxRate: number | null;
  retailproFxRateSnapshot: number | null;
  expectedCourierFeeKhr: number;
  actualCourierFeeKhr: number | null;
  netPayoutKhr: number;
  payoutDate: string | null;
  source: ShipmentExtractionSource;
  barcodeTopAwb: string | null;
  barcodeBottomAwb: string | null;
  tripleCheckPassed: boolean;
  reviewStatus: WaybillReviewStatus;
  reconciliationStatus: ShipmentReconciliationStatus;
  aiConfidence?: number | null;
  aiRawJson?: Record<string, unknown> | null;
  waybillImageFileId?: string | null;
  extractionId?: string | null;
  payoutBatchId?: string | null;
  varianceReason?: string | null;
  shortageAmountKhr?: number | null;
  reportedCodKhr?: number | null;
  reportedNetPaidKhr?: number | null;
  notes: string | null;
  receivedAt?: string | null;
  receivedBy?: string | null;
  receivedByName?: string | null;
  receivedNote?: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TripleCheckResult {
  valid: boolean;
  tripleCheckPassed: boolean;
  normalizedAwb: string;
  normalizedTop: string | null;
  normalizedBottom: string | null;
  reason: 'OK' | 'TOP_AWB_MISMATCH' | 'BOTTOM_AWB_MISMATCH' | 'TOP_BOTTOM_MISMATCH';
}

export interface ExtractedWaybillDraft {
  awbNumber: string;
  barcodeTopAwb: string | null;
  barcodeBottomAwb: string | null;
  waybillSortingCode: string | null;
  shipDate: string | null;
  labelPrintedAt: string | null;
  hubCode: string | null;
  serviceCode: string | null;
  deliveryBranch: string | null;
  branchPhone: string | null;
  recipientNameWaybill: string | null;
  recipientPhoneWaybill: string | null;
  recipientAddressWaybill: string | null;
  senderInfoWaybill: string | null;
  senderPhoneWaybill?: string | null;
  shippingFeePaymentType: CourierFeePaymentType;
  deliveryFeeKhr: number;
  codAmountKhr: number;
  codAmountUsd: number | null;
  courierFxRate: number | null;
  weightKg: number | null;
  confidence: number;
  warnings: string[];
}

export type WaybillMatchReason =
  | 'PHONE_EXACT'
  | 'PHONE_PARTIAL'
  | 'NAME_MATCH'
  | 'AMOUNT_MATCH'
  | 'DATE_RECENT';

export interface WaybillCandidateSale {
  saleId: string;
  invoiceNumber: string;
  status: string;
  deliveryStatus: CodDeliveryStatus | null;
  customerName: string;
  customerPhone: string | null;
  totalUsd: number;
  totalKhr: number;
  createdAt: string;
  score: number;
  matchReasons: WaybillMatchReason[];
}

export type PayoutImportRowMatchStatus =
  | 'MATCHED'
  | 'VARIANCE'
  | 'ALREADY_SETTLED'
  | 'UNMATCHED_AWB'
  | 'NOT_PAID_IN_FILE'
  | 'DUPLICATE_IN_FILE';

export interface PayoutImportPreviewRow {
  rowNumber: number;
  awbNumber: string;
  shipDate: string | null;
  waybillSortingCode: string | null;
  fbPageName: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  weightKg: number | null;
  deliveryFeeKhr: number;
  reportedCodKhr: number;
  reportedCourierFeeKhr: number;
  reportedNetPaidKhr: number;
  payoutDate: string | null;
  reportedStatus: string;
  isPaidStatus: boolean;
  matchStatus: PayoutImportRowMatchStatus;
  shipmentId: string | null;
  saleId: string | null;
  invoiceNumber: string | null;
  saleStatus: string | null;
  saleDeliveryStatus: CodDeliveryStatus | null;
  systemCodKhr: number | null;
  systemExpectedFeeKhr: number | null;
  systemNetPayoutKhr: number | null;
  codDiffKhr: number;
  feeDiffKhr: number;
  netDiffKhr: number;
  varianceReasons: string[];
  canSettle: boolean;
  defaultSelected: boolean;
  withinTolerance?: boolean;
}

export interface PayoutImportPreviewSummary {
  totalRows: number;
  matchedCount: number;
  varianceCount: number;
  alreadySettledCount: number;
  unmatchedCount: number;
  notPaidCount: number;
  duplicateCount: number;
  eligibleCodKhr: number;
  eligibleCourierFeeKhr: number;
  eligibleNetPayoutKhr: number;
  withinToleranceCount?: number;
  autoSettleWithinToleranceEnabled?: boolean;
}

export interface CourierPayoutBatchRecord {
  id: string;
  batchNumber: string;
  shippingProviderId: string;
  providerCode?: string | null;
  providerNameEn?: string | null;
  providerNameKm?: string | null;
  payoutDate: string;
  paymentMethodId: string;
  paymentMethodCode?: string | null;
  paymentMethodNameEn?: string | null;
  paymentMethodNameKm?: string | null;
  cashSessionId: string | null;
  courierFxRate: number | null;
  sourceFilename: string | null;
  sourceFileSha256?: string | null;
  autoSettledWithinTolerance?: boolean;
  totalShipments: number;
  totalCodKhr: number;
  totalCourierFeeKhr: number;
  totalNetPayoutKhr: number;
  totalSettledUsd: number;
  notes: string | null;
  settledBy: string;
  settledAt: string;
}

export interface PayoutDuplicateFileWarning {
  alreadyImported: boolean;
  fileSha256: string;
  existingBatch: CourierPayoutBatchRecord;
}

export type CourierVarianceResolutionType = 'RECEIVED_LATER' | 'WRITE_OFF' | 'DISPUTE';

export interface CourierVarianceResolutionRecord {
  id: string;
  idempotencyKey: string;
  shipmentId: string;
  saleId: string;
  resolution: CourierVarianceResolutionType;
  note: string;
  resolutionDate: string;
  fxRateSnapshot: number;
  resolvedAmountKhr: number;
  resolvedAmountUsd: number;
  remainingShortageKhr: number | null;
  remainingOutstandingUsd: number;
  previousReconciliationStatus: ShipmentReconciliationStatus;
  resultingReconciliationStatus: ShipmentReconciliationStatus;
  paymentMethodId: string | null;
  cashSessionId: string | null;
  paymentId: string | null;
  journalEntryId: string | null;
  resolvedBy: string;
  resolvedByNameEn?: string | null;
  resolvedByNameKm?: string | null;
  resolvedByUsername?: string | null;
  resolvedAt: string;
}

// ----------------------------------------------------------------------------
// Phase 6 — Payments & Financial Management Types
// ----------------------------------------------------------------------------
export type PaymentMethodType = 'CASH' | 'BANK_TRANSFER' | 'MOBILE_BANKING' | 'CARD' | 'OTHER';
export type PaymentDirection = 'INBOUND' | 'OUTBOUND';
export type PaymentScope =
  | 'CUSTOMER_RECEIPT'
  | 'SUPPLIER_PAYABLE'
  | 'EXPENSE_PAYMENT'
  | 'SHIPPING_PAYMENT';
export type PaymentStatus = 'POSTED' | 'REVERSED';
export type ExpenseStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'PARTIAL_PAID' | 'PAID';
export type LedgerAccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'COGS' | 'EXPENSE';
export type NormalBalanceType = 'DEBIT' | 'CREDIT';
export type FinancialPeriodStatus = 'OPEN' | 'CLOSED';
export type JournalSourceType =
  | 'SALE'
  | 'SALES_RETURN'
  | 'SALE_VOID'
  | 'PURCHASE_RECEIPT'
  | 'PURCHASE_RETURN'
  | 'SHIPPING_COST'
  | 'ADDITIONAL_CHARGE'
  | 'COST_ADJUSTMENT'
  | 'STOCK_ADJUSTMENT'
  | 'DAMAGED_LOST'
  | 'LOST_RECOVERY'
  | 'EXPENSE'
  | 'PAYMENT'
  | 'PAYMENT_REVERSAL'
  | 'MANUAL_ADJUSTMENT';

export interface PaymentMethodRecord {
  id: string;
  code: string;
  methodType: PaymentMethodType;
  nameEn: string;
  nameKm: string;
  ledgerAccountCode: string;
  affectsCashSession: boolean;
  supportsUsd: boolean;
  supportsKhr: boolean;
  isSystem: boolean;
  isActive: boolean;
}

export interface ExpenseCategoryRecord {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  ledgerAccountCode: string;
  description: string | null;
  isActive: boolean;
}

export interface ExpenseRecord {
  id: string;
  expenseNumber: string;
  categoryId: string;
  categoryNameEn?: string;
  categoryNameKm?: string;
  titleEn: string;
  titleKm: string;
  expenseDate: string;
  vendorName: string | null;
  currencyCode: CurrencyCode;
  fxRateSnapshot: number;
  amountOriginal: number;
  amountUsd: number;
  paidUsd: number;
  outstandingUsd: number;
  status: ExpenseStatus;
  evidenceUrl: string | null;
  notes: string | null;
  requestedBy: string;
  requestedByEmail?: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

export interface LedgerAccountRecord {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  accountType: LedgerAccountType;
  normalBalance: NormalBalanceType;
  description: string | null;
  isSystem: boolean;
  isActive: boolean;
}

export interface FinancialPeriodRecord {
  id: string;
  periodCode: string;
  periodYear: number;
  periodMonth: number;
  startDate: string;
  endDate: string;
  status: FinancialPeriodStatus;
  closedBy: string | null;
  closedAt: string | null;
  notes: string | null;
}

// ----------------------------------------------------------------------------
// Phase 7 — Reports, Dashboard, Notifications, Storage, Settings & Backups
// ----------------------------------------------------------------------------
export type DashboardWidgetId =
  | 'kpi_sales'
  | 'kpi_profit'
  | 'kpi_receivables_payables'
  | 'kpi_courier_cod'
  | 'alerts_courier_cod'
  | 'insights_decisions'
  | 'analytics_business_trends'
  | 'analytics_by_period'
  | 'analytics_by_product'
  | 'analytics_by_staff';

export interface DashboardWidgetConfig {
  id: DashboardWidgetId;
  visible: boolean;
  order: number;
  cols: 1 | 2 | 3;
}

export type CourierOverdueAlertType =
  | 'STUCK_COD_FAILED'
  | 'STUCK_COD_IN_TRANSIT'
  | 'OVERDUE_UNRECONCILED_PAYOUT'
  | 'PAYOUT_VARIANCE'
  | 'NEEDS_RESCAN'
  | 'DRAFT_AI_REVIEW'
  | 'UNLINKED_COD_WAYBILL';

export type CourierOverdueAlertSeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export interface CourierOverdueAlertItem {
  alertKey: string;
  alertType: CourierOverdueAlertType;
  severity: CourierOverdueAlertSeverity;
  saleId: string | null;
  shipmentId: string | null;
  invoiceNumber: string | null;
  awbNumber: string | null;
  customerOrRecipient: string;
  courierName: string | null;
  deliveryStatus: CodDeliveryStatus | string | null;
  reconciliationStatus: ShipmentReconciliationStatus | string | null;
  reviewStatus: WaybillReviewStatus | string | null;
  varianceReason: string | null;
  ageDays: number;
  amountKhr: number;
  amountUsd: number;
  referenceDate: string | null;
}

export interface CourierDashboardKpis {
  totalShipments: number;
  codShipmentCount: number;
  prepaidShipmentCount: number;
  openCodReceivableKhr: number;
  openCodReceivableCount: number;
  settledNetPayoutKhr: number;
  settledShipmentCount: number;
  payoutBatchCount: number;
  batchSettledUsd: number;
  expectedCourierFeeKhr: number;
  actualCourierFeeKhr: number;
  feeVarianceKhr: number;
  varianceFlaggedCount: number;
  needsReviewCount: number;
  unlinkedCodCount: number;
  stuckCodCount: number;
  stuckCodAtRiskUsd: number;
  writtenOffCount: number;
  writtenOffUsd: number;
  noWaybillCount?: number;
}

export type CodParcelFilterStatus =
  | 'ALL'
  | 'NO_WAYBILL'
  | 'WAITING_DISPATCH'
  | 'IN_TRANSIT'
  | 'RECEIVED'
  | 'FAILED_RETURNED'
  | 'OVERDUE';

export interface CodParcelTrackingItem {
  rowKey: string;
  saleId: string | null;
  shipmentId: string | null;
  invoiceNumber: string | null;
  awbNumber: string | null;
  hasWaybill: boolean;
  noWaybillYet: boolean;
  isOverdue: boolean;
  overdueHours: number;
  shippingProviderId: string | null;
  providerCode: string | null;
  providerNameEn: string | null;
  providerNameKm: string | null;
  courierName: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  recipientAddress: string | null;
  recipientFbName?: string | null;
  codAmountKhr: number;
  codAmountUsd: number;
  deliveryFeeKhr?: number;
  saleTotalUsd?: number;
  saleTotalKhr?: number;
  saleNotes?: string | null;
  saleItemsSummary?: Array<{
    id: string;
    skuSnapshot: string;
    productNameEn: string;
    productNameKm: string;
    quantityPcs: number;
    unitPriceUsd: number;
    lineTotalUsd: number;
  }>;
  saleStatus: string | null;
  saleDeliveryStatus: CodDeliveryStatus | null;
  saleSellerId: string | null;
  salePaidUsd: number;
  saleOutstandingUsd: number;
  displayStatus:
    | 'WAITING_DISPATCH'
    | 'IN_TRANSIT'
    | 'DELIVERED_AWAITING_PAYOUT'
    | 'RECEIVED'
    | 'PAID'
    | 'NEEDS_ATTENTION'
    | 'FAILED_RETURNED';
  displayLabelEn: string;
  displayLabelKm: string;
  displayBadgeClass: string;
  receivedAt?: string | null;
  receivedBy?: string | null;
  receivedByName?: string | null;
  receivedNote?: string | null;
  waybillImageFileId?: string | null;
  createdAt: string;
  shipDate: string | null;
  shipment: CourierShipmentRecord | null;
}

export interface CourierDashboardAlertsSummary {
  thresholdDays: number;
  totalAlertCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  stuckFailedCount: number;
  stuckInTransitCount: number;
  overdueUnreconciledCount: number;
  varianceCount: number;
  reviewOrUnlinkedCount: number;
  items: CourierOverdueAlertItem[];
}

export interface DashboardCourierCodAnalytics {
  schemaPending: boolean;
  kpis: CourierDashboardKpis;
  alerts: CourierDashboardAlertsSummary;
}

export type ReportTypeKey =
  | 'sales'
  | 'purchases'
  | 'stock'
  | 'expenses'
  | 'profit-loss'
  | 'gross-profit'
  | 'customer-debt'
  | 'supplier-debt'
  | 'cod-stuck'
  | 'balance-sheet'
  | 'cash-flow';

export type NotificationType =
  | 'LOW_STOCK'
  | 'OUT_OF_STOCK'
  | 'PURCHASE'
  | 'STOCK_ADJUSTMENT'
  | 'PENDING_EXPENSE_APPROVAL'
  | 'SALES'
  | 'CUSTOMER_DEBT'
  | 'SUPPLIER_PAYMENT'
  | 'BACKUP_SUCCESS'
  | 'BACKUP_FAILURE'
  | 'COD_STUCK_SUMMARY';

export type NotificationPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

export interface NotificationRecord {
  id: string;
  recipientUserId: string | null;
  targetPermission: string | null;
  notificationType: NotificationType;
  priority: NotificationPriority;
  groupKey: string;
  titleEn: string;
  titleKm: string;
  bodyEn: string;
  bodyKm: string;
  entityType: string | null;
  entityId: string | null;
  actionStatus: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
  actionedBy: string | null;
  actionedAt: string | null;
  emailRequested: boolean;
  deliveryStatus: 'IN_APP_ONLY' | 'PENDING' | 'SENT' | 'FAILED';
  retryCount: number;
  lastError: string | null;
  isRead: boolean;
  readAt: string | null;
  isArchived: boolean;
  createdAt: string;
}

export interface NotificationPreferenceRecord {
  userId: string;
  inAppEnabled: boolean;
  emailEnabled: boolean;
  enabledTypes: NotificationType[];
  minPriority: NotificationPriority;
}

export interface FileStorageSettingsRecord {
  privateBucketName: string;
  allowedMimeTypes: string[];
  maxFileSizeBytes: number;
  uploadPermission: PermissionKey;
  viewPermission: PermissionKey;
  downloadPermission: PermissionKey;
  signedUrlTtlSeconds: number;
}

export interface FileMetadataRecord {
  id: string;
  bucketName: string;
  storagePath: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  entityType: string;
  entityId: string | null;
  notes: string | null;
  isPrivate: boolean;
  uploadedBy: string;
  createdAt: string;
}

export interface SystemSettingsRecord {
  id: number;
  storeNameEn: string;
  storeNameKm: string;
  storePhone: string | null;
  storeEmail: string | null;
  storeAddressEn: string | null;
  storeAddressKm: string | null;
  logoFileId: string | null;
  defaultLocale: Locale;
  defaultCurrency: CurrencyCode;
  functionalCurrency: CurrencyCode;
  exchangeRateUsdToKhr: number;
  defaultTheme: ThemeMode;
  brandPrimaryHex: string;
  receiptPaperWidthMm: 58 | 80;
  receiptHeaderEn: string | null;
  receiptHeaderKm: string | null;
  receiptFooterEn: string | null;
  receiptFooterKm: string | null;
  receiptShowLogo: boolean;
  receiptShowCustomer: boolean;
  receiptShowSeller: boolean;
  receiptDefaultLocale: Locale;
  selfApprovalThresholdUsd: number | null;
  autoTransitOnWaybillAttach?: boolean;
  waybillAiMinConfidence?: number;
  waybillAiDailyUserLimit?: number;
  waybillAiDailyGlobalLimit?: number;
  courierVarianceWriteoffAccountCode?: string | null;
  courierStaleVarianceDays?: number;
  payoutBatchMaxRows?: number;
  payoutAutoSettleWithinTolerance?: boolean;
  codDeliveredUnpaidOverdueDays?: number;
  codInTransitOverdueDays?: number;
  codRequireWaybillBeforeDispatch?: boolean;
  codNoWaybillOverdueHours?: number;
  courierPayoutReconciliationEnabled?: boolean;
  waybillAutoLinkProviderCodes?: string[];
}

export interface AdminSelfApprovalRecord {
  tableName: string;
  module: string;
  recordId: string;
  documentNumber: string;
  actorUserId: string;
  actorEmail: string | null;
  actorName: string | null;
  amountUsd: number;
  approvedAt: string;
}

export interface DocumentSequenceRecord {
  id: string;
  documentType: string;
  prefix: string;
  sequenceYear: number;
  startingNumber: number;
  currentNumber: number;
  digitLength: number;
  annualReset: boolean;
}

export interface BackupScheduleRecord {
  autoEnabled: boolean;
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  retentionDays: number;
  includeStorageManifest: boolean;
  lastRunAt: string | null;
}

export interface BackupRecordSummary {
  id: string;
  backupCode: string;
  backupScope: 'DATABASE' | 'STORAGE';
  triggerType: 'MANUAL' | 'SCHEDULED' | 'PRE_RESTORE';
  status: 'COMPLETED' | 'FAILED';
  checksumSha256: string;
  schemaVersion: string;
  sizeBytes: number;
  recordCounts: Record<string, number>;
  errorMessage: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface RestoreHistoryRecord {
  id: string;
  backupId: string;
  preRestoreBackupId: string | null;
  validationPassed: boolean;
  compatibilityChecked: boolean;
  adminConfirmed: boolean;
  status: 'COMPLETED' | 'FAILED' | 'REJECTED';
  summary: Record<string, unknown>;
  errorMessage: string | null;
  restoredBy: string;
  createdAt: string;
}

// ----------------------------------------------------------------------------
// Financial & Report Analytics / Period Comparison Types
// ----------------------------------------------------------------------------
export type AnalyticsGranularity = 'daily' | 'monthly' | 'yearly';
export type ComparisonMode = 'none' | 'previous_period' | 'year_over_year' | 'custom';

export interface AnalyticsPeriodRange {
  from: string;
  to: string;
}

export interface AnalyticsDeltaMetric {
  current: number;
  previous: number;
  delta: number;
  deltaPct: number | null;
}

export interface PnlTrendBucket {
  bucketKey: string;
  labelEn: string;
  labelKm: string;
  grossSalesUsd: number;
  salesReturnsUsd: number;
  netRevenueUsd: number;
  cogsUsd: number;
  grossProfitUsd: number;
  operatingExpensesUsd: number;
  otherExpensesUsd: number;
  totalExpensesUsd: number;
  netProfitUsd: number;
  grossMarginPct: number;
  orderCount: number;
  previous?: {
    bucketKey: string;
    labelEn: string;
    labelKm: string;
    netRevenueUsd: number;
    cogsUsd: number;
    grossProfitUsd: number;
    totalExpensesUsd: number;
    netProfitUsd: number;
    orderCount: number;
  } | null;
}

export interface ReportTrendBucket {
  bucketKey: string;
  labelEn: string;
  labelKm: string;
  primaryUsd: number;
  secondaryUsd?: number;
  tertiaryUsd?: number;
  count: number;
  previous?: {
    bucketKey: string;
    labelEn: string;
    labelKm: string;
    primaryUsd: number;
    secondaryUsd?: number;
    tertiaryUsd?: number;
    count: number;
  } | null;
}

export interface ReportRankingItem {
  key: string;
  labelEn: string;
  labelKm: string;
  subLabel?: string;
  valueUsd: number;
  secondaryValue?: number;
}

export interface ReportComparisonRow {
  metricKey: string;
  labelEn: string;
  labelKm: string;
  format: 'currency_usd' | 'integer' | 'percent';
  currentValue: number;
  previousValue: number;
  deltaValue: number;
  deltaPct: number | null;
  higherIsBetter: boolean;
}

export interface ReportAnalyticsPayload {
  granularity: AnalyticsGranularity;
  compareMode: ComparisonMode;
  period: AnalyticsPeriodRange;
  comparePeriod: AnalyticsPeriodRange | null;
  chartKind: 'trend' | 'ranking';
  seriesLabels: {
    primaryEn: string;
    primaryKm: string;
    secondaryEn?: string;
    secondaryKm?: string;
    tertiaryEn?: string;
    tertiaryKm?: string;
  };
  series: ReportTrendBucket[];
  ranking: ReportRankingItem[];
  comparisonRows: ReportComparisonRow[];
}

// ----------------------------------------------------------------------------
// Phase C Accounting Statements (Balance Sheet, Cash Flow Book, X/Z Report)
// ----------------------------------------------------------------------------
export interface BalanceSheetAccountLine {
  accountCode: string;
  nameEn: string;
  nameKm: string;
  accountType: 'ASSET' | 'LIABILITY' | 'EQUITY';
  normalBalance: 'DEBIT' | 'CREDIT';
  balanceUsd: number;
  isSynthesized?: boolean;
}

export interface BalanceSheetTrialBalanceRow {
  accountCode: string;
  nameEn: string;
  nameKm: string;
  accountType: LedgerAccountRecord['accountType'];
  normalBalance: 'DEBIT' | 'CREDIT';
  totalDebitUsd: number;
  totalCreditUsd: number;
  endingBalanceUsd: number;
}

export interface BalanceSheetStatement {
  asOfDate: string;
  assets: BalanceSheetAccountLine[];
  liabilities: BalanceSheetAccountLine[];
  equity: BalanceSheetAccountLine[];
  trialBalanceRows: BalanceSheetTrialBalanceRow[];
  totalAssetsUsd: number;
  totalLiabilitiesUsd: number;
  contributedEquityUsd: number;
  currentNetEarningsUsd: number;
  totalEquityUsd: number;
  totalLiabilitiesAndEquityUsd: number;
  balanceVarianceUsd: number;
  balanced: boolean;
  totalDebitsUsd: number;
  totalCreditsUsd: number;
  trialBalanceVarianceUsd: number;
  trialBalanced: boolean;
}

export interface CashFlowActivityRow {
  category: 'OPERATING' | 'FINANCING';
  sourceType: string;
  labelEn: string;
  labelKm: string;
  inflowUsd: number;
  outflowUsd: number;
  netCashUsd: number;
  txCount: number;
}

export interface CashFlowMovementRow {
  entryId: string;
  entryDate: string;
  entryNumber: string;
  sourceType: string;
  referenceNumber: string;
  description: string;
  accountCode: '1010' | '1020';
  accountNameEn: string;
  accountNameKm: string;
  activityCategory: 'OPERATING' | 'FINANCING';
  counterAccounts: string;
  cashInUsd: number;
  cashOutUsd: number;
  netCashUsd: number;
  fxRateSnapshot: number;
  netCashKhr: number;
  runningBalanceUsd: number;
}

export interface CashFlowStatement {
  period: AnalyticsPeriodRange;
  openingCashUsd: number;
  openingBankUsd: number;
  openingTotalUsd: number;
  totalInflowUsd: number;
  totalOutflowUsd: number;
  netCashChangeUsd: number;
  closingCashUsd: number;
  closingBankUsd: number;
  closingTotalUsd: number;
  reconciledClosingUsd: number;
  reconciliationVarianceUsd: number;
  reconciled: boolean;
  operatingNetUsd: number;
  financingNetUsd: number;
  codClearingMemo: {
    accountCode: '1030';
    openingUsd: number;
    addedUsd: number;
    clearedUsd: number;
    closingUsd: number;
    noteEn: string;
    noteKm: string;
  };
  activitySummary: CashFlowActivityRow[];
  movements: CashFlowMovementRow[];
}

export interface CashSessionXZReport {
  reportType: 'X' | 'Z';
  generatedAt: string;
  store: {
    nameEn: string;
    nameKm: string;
    phone: string | null;
    addressEn: string | null;
    addressKm: string | null;
    paperWidthMm: 58 | 80;
    exchangeRateUsdToKhr: number;
  };
  session: {
    id: string;
    sessionNumber: string;
    registerCode: string;
    registerNameEn: string;
    registerNameKm: string;
    status: 'OPEN' | 'CLOSED';
    openedByName: string;
    openedAt: string;
    closedByName: string | null;
    closedAt: string | null;
    reviewedByName: string | null;
    reviewedAt: string | null;
    closingNotes: string | null;
    reviewNotes: string | null;
  };
  salesSummary: {
    invoiceCount: number;
    completedCount: number;
    creditOrPartialCount: number;
    codCount: number;
    voidedCount: number;
    grossSalesUsd: number;
    discountTotalUsd: number;
    netSalesUsd: number;
    voidedTotalUsd: number;
    refundCount: number;
    cashRefundsUsd: number;
    debtReductionRefundsUsd: number;
  };
  tenderBreakdown: Array<{
    paymentMethodCode: string;
    labelEn: string;
    labelKm: string;
    txCount: number;
    totalOriginalUsd: number;
    totalOriginalKhr: number;
    totalUsdEquivalent: number;
  }>;
  drawerReconciliation: {
    openingUsd: number;
    openingKhr: number;
    cashInUsd: number;
    cashInKhr: number;
    cashOutUsd: number;
    cashOutKhr: number;
    expectedUsd: number;
    expectedKhr: number;
    actualUsd: number | null;
    actualKhr: number | null;
    differenceUsd: number | null;
    differenceKhr: number | null;
  };
}

// ----------------------------------------------------------------------------
// Business Intelligence, Ratios, Risk & Decision Insights
// ----------------------------------------------------------------------------
export type BusinessInsightSeverity = 'CRITICAL' | 'WARNING' | 'POSITIVE' | 'INFO';

export type BusinessInsightCategory =
  | 'PROFITABILITY'
  | 'CASH_LIQUIDITY'
  | 'RECEIVABLES_COD'
  | 'INVENTORY'
  | 'EXPENSES_STAFF';

export interface BusinessDecisionInsight {
  id: string;
  severity: BusinessInsightSeverity;
  category: BusinessInsightCategory;
  titleEn: string;
  titleKm: string;
  findingEn: string;
  findingKm: string;
  actionEn: string;
  actionKm: string;
  metricLabel: string;
  metricValue: string;
  targetTab?: string;
}

export interface BusinessRatiosSummary {
  grossMarginPct: number;
  netMarginPct: number;
  expenseToRevenuePct: number;
  cashRunwayDays: number | null;
  arDaysDso: number | null;
  inventoryTurnoverDays: number | null;
  codAtRiskPct: number;
  slowMovingStockCount: number;
  slowMovingStockValueUsd: number;
  workingCapitalUsd: number;
  avgDailyOutflowUsd: number;
  periodDays: number;
}

export interface AgingBucketsSummary {
  current0To30Usd: number;
  overdue31To60Usd: number;
  overdue61PlusUsd: number;
  totalReceivablesUsd: number;
  overduePct: number;
  supplierPayablesUsd: number;
}

export interface CashFlowTrendBucket {
  bucketKey: string;
  labelEn: string;
  labelKm: string;
  cashInUsd: number;
  cashOutUsd: number;
  netCashUsd: number;
  closingBalanceUsd: number;
}

export interface ExpenseCategoryBreakdownItem {
  categoryCode: string;
  nameEn: string;
  nameKm: string;
  amountUsd: number;
  sharePct: number;
  previousAmountUsd: number;
  deltaPct: number | null;
}

export interface StaffPerformanceItem {
  staffId: string;
  name: string;
  orders: number;
  netSalesUsd: number;
  avgTicketUsd: number;
  discountUsd: number;
  discountPct: number;
}

export interface TopProductPerformanceItem {
  productId: string;
  sku: string;
  nameEn: string;
  nameKm: string;
  qtySoldPcs: number;
  revenueUsd: number;
  cogsUsd: number | null;
  grossProfitUsd: number | null;
  marginPct: number | null;
}

export interface SlowMovingStockItem {
  variantId: string;
  sku: string;
  productNameEn: string;
  productNameKm: string;
  qtyOnHand: number;
  valuationUsd: number;
  daysSinceLastSale: number;
  lastSaleDate: string | null;
}

export interface BusinessIntelligenceSnapshot {
  granularity: AnalyticsGranularity;
  compareMode: ComparisonMode;
  period: AnalyticsPeriodRange;
  comparePeriod: AnalyticsPeriodRange | null;
  generatedAt: string;
  ratios: BusinessRatiosSummary;
  pnlSummary: {
    grossSalesUsd: number;
    salesReturnsUsd: number;
    netRevenueUsd: number;
    totalCogsUsd: number;
    grossProfitUsd: number;
    grossMarginPct: number;
    totalExpensesUsd: number;
    netProfitUsd: number;
    netMarginPct: number;
    orderCount: number;
  };
  previousPnlSummary: {
    grossSalesUsd: number;
    salesReturnsUsd: number;
    netRevenueUsd: number;
    totalCogsUsd: number;
    grossProfitUsd: number;
    grossMarginPct: number;
    totalExpensesUsd: number;
    netProfitUsd: number;
    netMarginPct: number;
    orderCount: number;
  } | null;
  deltas: {
    netRevenueUsd: AnalyticsDeltaMetric;
    grossProfitUsd: AnalyticsDeltaMetric;
    totalExpensesUsd: AnalyticsDeltaMetric;
    netProfitUsd: AnalyticsDeltaMetric;
    grossMarginPct: AnalyticsDeltaMetric;
    netMarginPct: AnalyticsDeltaMetric;
    orderCount: AnalyticsDeltaMetric;
  } | null;
  pnlSeries: PnlTrendBucket[];
  comparisonRows: ReportComparisonRow[];
  cashFlowSummary: {
    openingTotalUsd: number;
    totalInflowUsd: number;
    totalOutflowUsd: number;
    netCashChangeUsd: number;
    closingTotalUsd: number;
    closingCashUsd: number;
    closingBankUsd: number;
    codClearing1030Usd: number;
  };
  cashFlowBuckets: CashFlowTrendBucket[];
  aging: AgingBucketsSummary;
  codRisk: {
    openCodParcelsCount: number;
    openCodBalanceUsd: number;
    overdueCodParcelsCount: number;
    overdueCodBalanceUsd: number;
    codAtRiskPct: number;
    thresholdDays: number;
  };
  inventorySummary: {
    totalValuationUsd: number;
    totalActiveSkus: number;
    slowMovingCount: number;
    slowMovingValueUsd: number;
    slowStockThresholdDays: number;
  };
  expenseBreakdown: ExpenseCategoryBreakdownItem[];
  staffPerformance: StaffPerformanceItem[];
  topProducts: TopProductPerformanceItem[];
  slowMovingStock: SlowMovingStockItem[];
  insights: BusinessDecisionInsight[];
}



