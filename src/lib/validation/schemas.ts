import { z } from 'zod';
import { isValidAwbForProviderPattern } from '@/src/lib/utils/courierShipments';
import { AppError } from '@/src/lib/errors/app-error';

export const localeSchema = z.enum(['km', 'en']);
export const currencySchema = z.enum(['USD', 'KHR']);
export const themeSchema = z.enum(['light', 'dark', 'system']);

export const bilingualTextSchema = z.object({
  km: z.string().trim().min(1, 'Khmer text is required').max(255),
  en: z.string().trim().min(1, 'English text is required').max(255),
});

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(120).optional(),
});

export const exchangeRateSnapshotSchema = z.object({
  baseCurrency: z.literal('USD'),
  quoteCurrency: z.literal('KHR'),
  rateUsdToKhr: z.number().positive().max(1_000_000),
  capturedAt: z.string().datetime(),
});

export const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    USERNAME_REGEX,
    'Username must be 3-32 lowercase characters (letters, numbers, ., _, or -)',
  );

export const signInSchema = z.object({
  username: usernameSchema,
  password: z.string().min(8).max(128),
});

export const bootstrapAdminSchema = z.object({
  username: usernameSchema,
  email: z.string().trim().email().max(254).optional().or(z.literal('')),
  password: z.string().min(8).max(128),
  fullNameEn: z.string().trim().min(2).max(120),
  fullNameKm: z.string().trim().max(120).optional().or(z.literal('')),
});

export const createUserSchema = z.object({
  username: usernameSchema,
  email: z.string().trim().email().max(254).optional().or(z.literal('')),
  password: z.string().min(8).max(128),
  fullNameEn: z.string().trim().min(2).max(120),
  fullNameKm: z.string().trim().max(120).optional().or(z.literal('')),
  phone: z.string().trim().max(32).optional().or(z.literal('')),
  roleId: z.string().uuid(),
});

export const updateUserSchema = z.object({
  username: usernameSchema.optional(),
  email: z.string().trim().email().max(254).nullable().optional().or(z.literal('')),
  fullNameEn: z.string().trim().min(2).max(120).optional(),
  fullNameKm: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  roleId: z.string().uuid().optional(),
  isActive: z.boolean().optional(),
  preferredLocale: localeSchema.optional(),
  preferredTheme: themeSchema.optional(),
});

export const createRoleSchema = z.object({
  roleKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{2,31}$/, 'Role key must be lowercase alphanumeric/underscore'),
  nameEn: z.string().trim().min(2).max(80),
  nameKm: z.string().trim().min(1).max(80),
  descriptionEn: z.string().trim().max(240).optional().or(z.literal('')),
  descriptionKm: z.string().trim().max(240).optional().or(z.literal('')),
});

export const updateRolePermissionsSchema = z.object({
  permissionKeys: z.array(z.string().min(1)).max(100),
});

export const upsertUserOverrideSchema = z.object({
  permissionKey: z.string().min(1),
  effect: z.enum(['INHERIT', 'ALLOW', 'DENY']),
  reason: z.string().trim().max(240).optional(),
});

export const registerSessionSchema = z.object({
  deviceLabel: z.string().trim().max(120).default('Desktop'),
  browserLabel: z.string().trim().max(120).default('Browser'),
});

export const changePasswordSchema = z
  .object({
    newPassword: z.string().min(8).max(128),
    confirmPassword: z.string().min(8).max(128),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

export const adminResetPasswordSchema = changePasswordSchema;

export const forgotPasswordRequestSchema = z.object({
  identifier: z.string().trim().min(3).max(254),
  redirectTo: z.string().trim().url().max(500).optional(),
});

export const userPreferencesSchema = z.object({
  preferredLocale: localeSchema.optional(),
  preferredTheme: themeSchema.optional(),
});

export const loginFailedAuditSchema = z
  .object({
    username: z.string().trim().min(1).max(64).optional(),
    email: z.string().trim().min(1).max(254).optional(),
  })
  .refine((data) => Boolean(data.username || data.email), {
    message: 'Username or email is required',
  });

export const serverEnvSchema = z.object({
  SUPABASE_URL: z.string().url().optional().or(z.literal('')),
  SUPABASE_ANON_KEY: z.string().optional().or(z.literal('')),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().or(z.literal('')),
  VITE_DEFAULT_LOCALE: localeSchema.default('km'),
  VITE_DEFAULT_CURRENCY: currencySchema.default('USD'),
  NODE_ENV: z.string().default('development'),
  ENFORCE_ADMIN_MFA: z.enum(['true', 'false']).optional().default('false'),
});

export function parseWithAppError<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  input: unknown,
): z.infer<TSchema> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of result.error.issues) {
      const pathKey = issue.path.length > 0 ? issue.path.join('.') : '_root';
      const existing = fieldErrors[pathKey] ?? [];
      existing.push(issue.message);
      fieldErrors[pathKey] = existing;
    }
    throw new AppError('VALIDATION_FAILED', { details: fieldErrors });
  }
  return result.data;
}

// ----------------------------------------------------------------------------
// Phase 3 Validation Schemas (Catalog, Inventory, Stock Count, Damaged/Lost)
// ----------------------------------------------------------------------------

export const stockConditionSchema = z.enum(['AVAILABLE', 'DAMAGED', 'LOST']);

export const brandCreateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120),
  descriptionEn: z.string().trim().max(500).optional().or(z.literal('')),
  descriptionKm: z.string().trim().max(500).optional().or(z.literal('')),
  isActive: z.boolean().default(true),
});

export const brandUpdateSchema = brandCreateSchema.partial();

export const categoryCreateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  skuPrefix: z.string().trim().min(2).max(12).default('BAG'),
  parentId: z.string().uuid().nullable().optional(),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120),
  isActive: z.boolean().default(true),
});

export const categoryUpdateSchema = categoryCreateSchema.partial();

export const colorCreateSchema = z.object({
  code: z.string().trim().min(1).max(16),
  nameEn: z.string().trim().min(1).max(80),
  nameKm: z.string().trim().min(1).max(80),
  hexCode: z
    .string()
    .trim()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .nullable()
    .optional()
    .or(z.literal('')),
  isActive: z.boolean().default(true),
});

export const colorUpdateSchema = colorCreateSchema.partial();

export const sizeCreateSchema = z.object({
  code: z.string().trim().min(1).max(16),
  nameEn: z.string().trim().min(1).max(80),
  nameKm: z.string().trim().min(1).max(80),
  sortOrder: z.coerce.number().int().min(0).max(999).default(0),
  isActive: z.boolean().default(true),
});

export const sizeUpdateSchema = sizeCreateSchema.partial();

export const skuSettingsUpdateSchema = z.object({
  defaultProductPrefix: z.string().trim().min(2).max(12),
  numericDigitLength: z.coerce.number().int().min(3).max(8),
  variantSeparator: z.string().trim().min(1).max(3),
});

export const productCreateSchema = z.object({
  sku: z.string().trim().max(64).optional().or(z.literal('')),
  barcode: z.string().trim().max(48).nullable().optional().or(z.literal('')),
  nameEn: z.string().trim().min(1).max(180),
  nameKm: z.string().trim().min(1).max(180),
  descriptionEn: z.string().trim().max(1000).optional().or(z.literal('')),
  descriptionKm: z.string().trim().max(1000).optional().or(z.literal('')),
  categoryId: z.string().uuid(),
  brandId: z.string().uuid().nullable().optional().or(z.literal('')),
  retailPriceUsd: z.coerce.number().min(0).max(1_000_000),
  retailPriceKhr: z.coerce.number().min(0).max(5_000_000_000),
  wholesalePriceUsd: z.coerce.number().min(0).max(1_000_000),
  wholesalePriceKhr: z.coerce.number().min(0).max(5_000_000_000),
  weightKg: z.coerce.number().min(0).max(10_000).nullable().optional(),
  lengthCm: z.coerce.number().min(0).max(10_000).nullable().optional(),
  widthCm: z.coerce.number().min(0).max(10_000).nullable().optional(),
  heightCm: z.coerce.number().min(0).max(10_000).nullable().optional(),
  volumeCm3: z.coerce.number().min(0).max(100_000_000).nullable().optional(),
  defaultLocationId: z.string().uuid().nullable().optional().or(z.literal('')),
  imageFileId: z.string().uuid().nullable().optional().or(z.literal('')),
  imageUrl: z.string().trim().url().max(500).nullable().optional().or(z.literal('')),
  isActive: z.boolean().default(true),
});

export const productUpdateSchema = productCreateSchema.partial();

export const variantCreateSchema = z.object({
  colorId: z.string().uuid(),
  sizeId: z.string().uuid(),
  sku: z.string().trim().max(80).optional().or(z.literal('')),
  imageFileId: z.string().uuid().nullable().optional().or(z.literal('')),
  imageUrl: z.string().trim().url().max(500).nullable().optional().or(z.literal('')),
  minStockPcs: z.coerce.number().int().min(0).max(1_000_000).default(0),
  weightKgOverride: z.coerce.number().min(0).max(10_000).nullable().optional(),
  lengthCmOverride: z.coerce.number().min(0).max(10_000).nullable().optional(),
  widthCmOverride: z.coerce.number().min(0).max(10_000).nullable().optional(),
  heightCmOverride: z.coerce.number().min(0).max(10_000).nullable().optional(),
  volumeCm3Override: z.coerce.number().min(0).max(100_000_000).nullable().optional(),
  locationOverrideId: z.string().uuid().nullable().optional().or(z.literal('')),
  isActive: z.boolean().default(true),
});

export const variantUpdateSchema = variantCreateSchema.partial();

export const warehouseLocationSchema = z.object({
  locationCode: z.string().trim().min(2).max(40),
  rack: z.string().trim().min(1).max(20),
  shelf: z.string().trim().min(1).max(20),
  bin: z.string().trim().min(1).max(20),
  maxPcsCapacity: z.coerce.number().int().min(0).max(10_000_000).nullable().optional(),
  maxVolumeCm3: z.coerce.number().min(0).max(1_000_000_000).nullable().optional(),
  maxWeightKg: z.coerce.number().min(0).max(1_000_000).nullable().optional(),
  isActive: z.boolean().default(true),
});

export const warehouseLocationUpdateSchema = warehouseLocationSchema.partial();

export const barcodeTemplateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  presetCode: z.enum(['40x30', '50x30', '60x40', 'CUSTOM']),
  widthMm: z.coerce.number().min(20).max(200),
  heightMm: z.coerce.number().min(15).max(200),
  columns: z.coerce.number().int().min(1).max(6).default(1),
  columnGapMm: z.coerce.number().min(0).max(30).default(2),
  marginTopMm: z.coerce.number().min(0).max(30).default(2),
  marginRightMm: z.coerce.number().min(0).max(30).default(2),
  marginBottomMm: z.coerce.number().min(0).max(30).default(2),
  marginLeftMm: z.coerce.number().min(0).max(30).default(2),
  paddingMm: z.coerce.number().min(0).max(20).default(1.5),
  fontSizePt: z.coerce.number().min(5).max(24).default(8.5),
  textPosition: z.enum(['TOP', 'BOTTOM', 'BOTH']).default('BOTTOM'),
  textAlign: z.enum(['left', 'center', 'right']).default('center'),
  showName: z.boolean().default(true),
  showSku: z.boolean().default(true),
  showPrice: z.boolean().default(true),
  isDefault: z.boolean().default(false),
});

export const varianceReasonSchema = z.object({
  code: z.string().trim().min(2).max(40),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120),
  category: z.enum(['OPENING', 'SHORTAGE', 'SURPLUS', 'DAMAGE', 'LOSS', 'RECOVERY']),
  financialTreatment: z.enum(['EXPENSE_LOSS', 'INVENTORY_ADJUSTMENT', 'NO_FINANCIAL_POSTING']),
  requiresEvidence: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export const stockAdjustmentCreateSchema = z.object({
  adjustmentKind: z.enum(['OPENING_STOCK', 'MANUAL_ADJUSTMENT']),
  reasonId: z.string().uuid(),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  autoSubmit: z.boolean().default(true),
  items: z
    .array(
      z.object({
        variantId: z.string().uuid(),
        locationId: z.string().uuid(),
        stockCondition: stockConditionSchema.default('AVAILABLE'),
        quantityDeltaPcs: z.coerce.number().int().refine((n) => n !== 0, 'Delta cannot be 0'),
        unitCostUsd: z.coerce.number().min(0).max(1_000_000).default(0),
      }),
    )
    .min(1)
    .max(200),
});

export const stockCountCreateSchema = z.object({
  titleEn: z.string().trim().min(2).max(160),
  titleKm: z.string().trim().min(1).max(160),
  scopeType: z.enum(['FULL', 'PARTIAL', 'VARIANT', 'CATEGORY', 'LOCATION', 'SCHEDULED']),
  concurrencyMode: z.enum(['BLOCK_OPERATIONS', 'TRACK_MOVEMENTS', 'FREEZE_SNAPSHOT']),
  isBlind: z.boolean().default(true),
  scheduledAt: z.string().datetime().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  variantIds: z.array(z.string().uuid()).max(200).optional(),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});

export const stockCountRecordSchema = z.object({
  items: z
    .array(
      z.object({
        itemId: z.string().uuid(),
        countedPcs: z.coerce.number().int().min(0).max(10_000_000),
        isRecount: z.boolean().default(false),
        varianceReasonId: z.string().uuid().nullable().optional(),
        notes: z.string().trim().max(300).optional().or(z.literal('')),
      }),
    )
    .min(1),
});

export const damagedLostCreateSchema = z.object({
  recordType: z.enum(['DAMAGED', 'LOST']),
  variantId: z.string().uuid(),
  locationId: z.string().uuid(),
  quantityPcs: z.coerce.number().int().min(1).max(1_000_000),
  reasonId: z.string().uuid(),
  inspectionNotes: z.string().trim().max(500).optional().or(z.literal('')),
});

export const repairRequestCreateSchema = z.object({
  quantityPcs: z.coerce.number().int().min(1).max(1_000_000),
  estimatedRepairCostUsd: z.coerce.number().min(0).max(1_000_000).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});

export const repairCompleteSchema = z.object({
  outcome: z.enum(['PASSED_INSPECTION', 'FAILED_REPAIR']),
  actualRepairCostUsd: z.coerce.number().min(0).max(1_000_000).default(0),
  inspectionNotes: z.string().trim().max(500).optional().or(z.literal('')),
});

export const lostRecoveryCreateSchema = z.object({
  quantityPcs: z.coerce.number().int().min(1).max(1_000_000),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});

// ----------------------------------------------------------------------------
// Phase 4 Validation Schemas (Purchase & Shipping Management)
// ----------------------------------------------------------------------------

export const supplierCreateSchema = z.object({
  code: z.string().trim().min(2).max(32),
  nameEn: z.string().trim().min(1).max(160),
  nameKm: z.string().trim().min(1).max(160),
  contactName: z.string().trim().max(120).optional().or(z.literal('')),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  addressEn: z.string().trim().max(300).optional().or(z.literal('')),
  addressKm: z.string().trim().max(300).optional().or(z.literal('')),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  isActive: z.boolean().default(true),
});

export const supplierUpdateSchema = supplierCreateSchema.partial();

export const purchaseBudgetCreateSchema = z.object({
  nameEn: z.string().trim().min(2).max(160),
  nameKm: z.string().trim().min(1).max(160),
  periodType: z.enum(['MONTHLY', 'QUARTERLY', 'ANNUAL']),
  periodYear: z.coerce.number().int().min(2024).max(2100),
  periodNumber: z.coerce.number().int().min(1).max(12),
  categoryId: z.string().uuid().nullable().optional().or(z.literal('')),
  totalBudgetUsd: z.coerce.number().positive().max(100_000_000),
  isActive: z.boolean().default(true),
});

export const purchaseBudgetUpdateSchema = z.object({
  nameEn: z.string().trim().min(2).max(160).optional(),
  nameKm: z.string().trim().min(1).max(160).optional(),
  totalBudgetUsd: z.coerce.number().positive().max(100_000_000).optional(),
  isActive: z.boolean().optional(),
});

export const poItemInputSchema = z.object({
  variantId: z.string().uuid(),
  orderedQtyPcs: z.coerce.number().int().min(1).max(1_000_000),
  unitCost: z.coerce.number().min(0).max(5_000_000_000),
  notes: z.string().trim().max(300).optional().or(z.literal('')),
});

export const purchaseOrderCreateSchema = z.object({
  supplierId: z.string().uuid(),
  assignedBuyerId: z.string().uuid().nullable().optional().or(z.literal('')),
  budgetId: z.string().uuid().nullable().optional().or(z.literal('')),
  currencyCode: currencySchema.default('USD'),
  expectedDeliveryDate: z.string().trim().max(32).nullable().optional().or(z.literal('')),
  notes: z.string().trim().max(800).optional().or(z.literal('')),
  attachmentUrl: z.string().trim().max(500).optional().or(z.literal('')),
  submitImmediately: z.boolean().default(false),
  items: z.array(poItemInputSchema).min(1).max(200),
});

export const purchaseOrderNonFinancialUpdateSchema = z.object({
  assignedBuyerId: z.string().uuid().nullable().optional().or(z.literal('')),
  expectedDeliveryDate: z.string().trim().max(32).nullable().optional().or(z.literal('')),
  notes: z.string().trim().max(800).optional().or(z.literal('')),
  attachmentUrl: z.string().trim().max(500).optional().or(z.literal('')),
});

export const purchaseOrderDraftUpdateSchema = purchaseOrderNonFinancialUpdateSchema.extend({
  supplierId: z.string().uuid().optional(),
  budgetId: z.string().uuid().nullable().optional().or(z.literal('')),
  currencyCode: currencySchema.optional(),
  items: z.array(poItemInputSchema).min(1).max(200).optional(),
});

export const poRevisionCreateSchema = z.object({
  reason: z.string().trim().min(2).max(500),
  items: z.array(poItemInputSchema).min(1).max(200),
});

export const poDecisionSchema = z.object({
  reason: z.string().trim().max(500).optional().or(z.literal('')),
});

export const costVarianceRuleCreateSchema = z.object({
  nameEn: z.string().trim().min(2).max(120),
  nameKm: z.string().trim().min(1).max(120),
  scopeType: z.enum(['DEFAULT', 'SUPPLIER', 'CATEGORY', 'PRODUCT']),
  supplierId: z.string().uuid().nullable().optional().or(z.literal('')),
  categoryId: z.string().uuid().nullable().optional().or(z.literal('')),
  productId: z.string().uuid().nullable().optional().or(z.literal('')),
  pctThreshold: z.coerce.number().min(0).max(1000),
  fixedUsdThreshold: z.coerce.number().min(0).max(1_000_000),
  priority: z.coerce.number().int().min(1).max(9999).default(100),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export const shippingProviderCreateSchema = z.object({
  code: z.string().trim().min(2).max(32),
  nameEn: z.string().trim().min(1).max(160),
  nameKm: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  awbPattern: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .optional()
    .or(z.literal(''))
    .refine(
      (val) => {
        if (!val) return true;
        try {
          new RegExp(val);
          return true;
        } catch {
          return false;
        }
      },
      { message: 'Invalid regular expression for AWB pattern' },
    ),
  isActive: z.boolean().default(true),
});

export const shippingProviderUpdateSchema = shippingProviderCreateSchema.partial();

export const purchaseShipmentCreateSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  shippingProviderId: z.string().uuid(),
  trackingNumber: z.string().trim().max(100).optional().or(z.literal('')),
  expectedArrivalDate: z.string().trim().max(32).nullable().optional().or(z.literal('')),
  deliveryStatus: z.enum(['PENDING', 'IN_TRANSIT', 'ARRIVED', 'DELIVERED', 'CANCELLED']).default('PENDING'),
  currencyCode: currencySchema.default('USD'),
  totalCharge: z.coerce.number().min(0).max(5_000_000_000),
  responsibility: z.enum(['SHOP', 'SUPPLIER', 'SHARED']).default('SHOP'),
  shopSharePct: z.coerce.number().min(0).max(100).optional(),
  shopShareUsd: z.coerce.number().min(0).max(1_000_000).optional(),
  allocationMethod: z.enum(['BY_QTY', 'BY_VALUE', 'BY_WEIGHT']).default('BY_QTY'),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});

export const shipmentStatusUpdateSchema = z.object({
  deliveryStatus: z.enum(['PENDING', 'IN_TRANSIT', 'ARRIVED', 'DELIVERED', 'CANCELLED']),
  trackingNumber: z.string().trim().max(100).optional().or(z.literal('')),
  expectedArrivalDate: z.string().trim().max(32).nullable().optional().or(z.literal('')),
});

export const shippingPaymentCreateSchema = z.object({
  currencyCode: currencySchema.default('USD'),
  amount: z.coerce.number().positive().max(5_000_000_000),
  paymentMethod: z.string().trim().min(2).max(40).default('CASH'),
  referenceNo: z.string().trim().max(100).optional().or(z.literal('')),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
});

export const additionalChargeCreateSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  chargeType: z.enum(['PACKAGING', 'LOADING', 'UNLOADING', 'HANDLING', 'OTHER']),
  description: z.string().trim().min(2).max(240),
  currencyCode: currencySchema.default('USD'),
  amount: z.coerce.number().positive().max(5_000_000_000),
  includeInInventoryCost: z.boolean().default(true),
  allocationMethod: z.enum(['BY_QTY', 'BY_VALUE', 'BY_WEIGHT']).default('BY_QTY'),
});

export const purchaseReceiptCreateSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  shipmentIds: z.array(z.string().uuid()).max(20).default([]),
  additionalChargeIds: z.array(z.string().uuid()).max(50).default([]),
  items: z
    .array(
      z.object({
        purchaseOrderItemId: z.string().uuid(),
        locationId: z.string().uuid(),
        receivedQtyPcs: z.coerce.number().int().min(1).max(1_000_000),
        receivedUnitCostUsd: z.coerce.number().min(0).max(1_000_000),
      }),
    )
    .min(1)
    .max(200),
});

export const postCostAdjustmentCreateSchema = z.object({
  receiptItemId: z.string().uuid(),
  newUnitCostUsd: z.coerce.number().min(0).max(1_000_000),
  reason: z.string().trim().min(2).max(500),
});

export const purchaseReturnCreateSchema = z.object({
  receiptId: z.string().uuid(),
  reason: z.string().trim().min(2).max(500),
  items: z
    .array(
      z.object({
        receiptItemId: z.string().uuid(),
        locationId: z.string().uuid().optional(),
        stockCondition: z.enum(['AVAILABLE', 'DAMAGED']).default('AVAILABLE'),
        quantityPcs: z.coerce.number().int().min(1).max(1_000_000),
        refundUsd: z.coerce.number().min(0).max(1_000_000).default(0),
        payableReductionUsd: z.coerce.number().min(0).max(1_000_000),
      }),
    )
    .min(1)
    .max(200),
});

// ----------------------------------------------------------------------------
// Phase 5 — POS & Sales Validation Schemas
// ----------------------------------------------------------------------------
export const customerCreateSchema = z.object({
  customerCode: z.string().trim().min(2).max(32),
  customerType: z.enum(['RETAIL', 'WHOLESALE']).default('RETAIL'),
  nameEn: z.string().trim().min(1).max(160),
  nameKm: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  facebookName: z.string().trim().max(120).optional().or(z.literal('')),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  addressEn: z.string().trim().max(300).optional().or(z.literal('')),
  addressKm: z.string().trim().max(300).optional().or(z.literal('')),
  creditLimitUsd: z.coerce.number().min(0).max(10_000_000).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  isActive: z.boolean().default(true),
});

export const customerUpdateSchema = customerCreateSchema.partial();

export const roleDiscountLimitUpsertSchema = z.object({
  roleId: z.string().uuid(),
  maxDiscountPct: z.coerce.number().min(0).max(100),
  maxDiscountUsd: z.coerce.number().min(0).max(1_000_000),
  allowWholesalePrice: z.boolean(),
  allowCreditSale: z.boolean(),
});

export const voidThresholdUpsertSchema = z.object({
  transactionType: z.enum(['SALE_VOID', 'SALES_RETURN']).default('SALE_VOID'),
  roleId: z.string().uuid().nullable().optional().or(z.literal('')),
  autoApproveMaxUsd: z.coerce.number().min(0).max(1_000_000),
  requiresAdminAboveUsd: z.coerce.number().min(0).max(1_000_000),
  isActive: z.boolean().default(true),
});

export const posPreferencesUpdateSchema = z.object({
  layoutMode: z.enum(['GRID', 'LIST']),
  cartPosition: z.enum(['RIGHT', 'LEFT']),
  defaultPriceType: z.enum(['RETAIL', 'WHOLESALE']),
  quickActions: z.array(z.string().trim().min(1).max(60)).max(12),
});

export const cashRegisterCreateSchema = z.object({
  code: z.string().trim().min(2).max(32),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120),
});

export const cashSessionOpenSchema = z.object({
  registerId: z.string().uuid(),
  openingUsd: z.coerce.number().min(0).max(10_000_000).default(0),
  openingKhr: z.coerce.number().min(0).max(50_000_000_000).default(0),
});

export const cashSessionCloseSchema = z.object({
  actualUsd: z.coerce.number().min(0).max(10_000_000),
  actualKhr: z.coerce.number().min(0).max(50_000_000_000),
  closingNotes: z.string().trim().max(500).optional().or(z.literal('')),
});

export const cashSessionReviewSchema = z.object({
  reviewNotes: z.string().trim().max(500).optional().or(z.literal('')),
});

export const posHeldCartCreateSchema = z.object({
  cartLabel: z.string().trim().min(1).max(100),
  customerId: z.string().uuid().nullable().optional().or(z.literal('')),
  priceType: z.enum(['RETAIL', 'WHOLESALE']).default('RETAIL'),
  currencyCode: currencySchema.default('USD'),
  discountType: z.enum(['NONE', 'PERCENTAGE', 'FIXED_AMOUNT']).default('NONE'),
  discountValue: z.coerce.number().min(0).max(10_000_000).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  items: z
    .array(
      z.object({
        variantId: z.string().uuid(),
        quantityPcs: z.coerce.number().int().min(1).max(100_000),
        locationId: z.string().uuid().optional().or(z.literal('')),
        discountType: z.enum(['NONE', 'PERCENTAGE', 'FIXED_AMOUNT']).optional().default('NONE'),
        discountValue: z.coerce.number().min(0).max(10_000_000).optional().default(0),
      }),
    )
    .min(1)
    .max(200),
});

export const posCheckoutSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
  cashSessionId: z.string().uuid().nullable().optional().or(z.literal('')),
  customerId: z.string().uuid().nullable().optional().or(z.literal('')),
  priceType: z.enum(['RETAIL', 'WHOLESALE']).default('RETAIL'),
  currencyCode: currencySchema.default('USD'),
  discountType: z.enum(['NONE', 'PERCENTAGE', 'FIXED_AMOUNT']).default('NONE'),
  discountValue: z.coerce.number().min(0).max(10_000_000).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  paymentMode: z.enum(['STANDARD', 'COD']).default('STANDARD'),
  shippingProviderId: z.string().uuid().nullable().optional().or(z.literal('')),
  courierName: z.string().trim().max(120).optional().or(z.literal('')),
  recipientName: z.string().trim().max(160).optional().or(z.literal('')),
  recipientPhone: z.string().trim().max(40).optional().or(z.literal('')),
  recipientAddress: z.string().trim().max(300).optional().or(z.literal('')),
  recipientFbName: z.string().trim().max(120).optional().or(z.literal('')),
  waybill: z
    .object({
      shippingProviderId: z.string().uuid(),
      awbNumber: z.string().trim().min(4).max(64),
      deliveryFeeKhr: z.coerce.number().min(0).max(50_000_000).default(0),
      codAmountKhr: z.coerce.number().min(0).max(5_000_000_000).optional(),
      shipDate: z
        .string()
        .trim()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      notes: z.string().trim().max(500).optional().or(z.literal('')),
      source: z.enum(['MANUAL', 'SCAN', 'AI']).default('MANUAL'),
      extractionId: z.string().uuid().nullable().optional().or(z.literal('')),
      barcodeTopAwb: z.string().trim().max(64).optional().or(z.literal('')),
      barcodeBottomAwb: z.string().trim().max(64).optional().or(z.literal('')),
      waybillImageFileId: z.string().uuid().nullable().optional().or(z.literal('')),
    })
    .optional(),
  items: z
    .array(
      z.object({
        variantId: z.string().uuid(),
        locationId: z.string().uuid().nullable().optional().or(z.literal('')),
        quantityPcs: z.coerce.number().int().min(1).max(100_000),
        discountType: z.enum(['NONE', 'PERCENTAGE', 'FIXED_AMOUNT']).optional().default('NONE'),
        discountValue: z.coerce.number().min(0).max(10_000_000).optional().default(0),
      }),
    )
    .min(1)
    .max(200),
  payments: z
    .array(
      z.object({
        paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'ABA', 'CARD']).default('CASH'),
        currencyCode: currencySchema.default('USD'),
        amountOriginal: z.coerce.number().positive().max(50_000_000_000),
        referenceNo: z.string().trim().max(100).optional().or(z.literal('')),
        notes: z.string().trim().max(300).optional().or(z.literal('')),
      }),
    )
    .max(10)
    .default([]),
});

export const saleNonFinancialUpdateSchema = z.object({
  customerId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  customerPhone: z.string().trim().max(40).optional().or(z.literal('')),
  customerAddress: z.string().trim().max(300).optional().or(z.literal('')),
  recipientFbName: z.string().trim().max(120).optional().or(z.literal('')),
});

export const saleCodStatusUpdateSchema = z.object({
  deliveryStatus: z.enum(['PENDING_DISPATCH', 'IN_TRANSIT', 'DELIVERED', 'FAILED', 'RETURNED']),
  shippingProviderId: z.string().uuid().nullable().optional().or(z.literal('')),
  courierName: z.string().trim().max(120).optional().or(z.literal('')),
  recipientPhone: z.string().trim().max(40).optional().or(z.literal('')),
  recipientAddress: z.string().trim().max(300).optional().or(z.literal('')),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  overrideNoWaybillReason: z.string().trim().min(3).max(300).optional().or(z.literal('')),
});

export const saleCodReceivedSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
  paymentDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
  overrideNoWaybillReason: z.string().trim().min(3).max(300).optional().or(z.literal('')),
});

export const saleCodNotReceivedSchema = z.object({
  outcome: z.enum(['FAILED', 'RETURNED']),
  reason: z.string().trim().max(400).optional().or(z.literal('')),
});

export const saleCodCollectSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
  paymentMethodId: z.string().uuid(),
  currencyCode: currencySchema.default('USD'),
  amountOriginal: z.coerce.number().positive().max(50_000_000_000),
  cashSessionId: z.string().uuid().nullable().optional().or(z.literal('')),
  paymentDate: z.string().trim().min(8).max(32).optional(),
  referenceNo: z.string().trim().max(100).optional().or(z.literal('')),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
});

export const salesReturnCreateSchema = z.object({
  saleId: z.string().uuid(),
  cashSessionId: z.string().uuid().nullable().optional().or(z.literal('')),
  reason: z.string().trim().min(2).max(500),
  items: z
    .array(
      z.object({
        saleItemId: z.string().uuid(),
        stockCondition: z.enum(['AVAILABLE', 'DAMAGED']).default('AVAILABLE'),
        quantityPcs: z.coerce.number().int().min(1).max(100_000),
        refundUsd: z.coerce.number().min(0).max(1_000_000).default(0),
        debtReductionUsd: z.coerce.number().min(0).max(1_000_000).default(0),
      }),
    )
    .min(1)
    .max(200),
});

export const saleVoidCreateSchema = z.object({
  reason: z.string().trim().min(2).max(500),
});

export const saleVoidDecisionSchema = z.object({
  reason: z.string().trim().max(500).optional().or(z.literal('')),
});

export const saleArchiveSchema = z
  .object({
    archived: z.boolean().default(true),
    reason: z.string().trim().max(500).optional().or(z.literal('')),
  })
  .superRefine((data, ctx) => {
    if (data.archived && (!data.reason || data.reason.trim().length < 2)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: 'Reason (at least 2 characters) is required when archiving an invoice.',
      });
    }
  });

const optionalNullableNumber = (max: number) =>
  z
    .union([z.coerce.number().min(0).max(max), z.literal('')])
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === '' || v === null ? null : Number(v)));

const optionalNullablePositiveNumber = (max: number) =>
  z
    .union([z.coerce.number().positive().max(max), z.literal('')])
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === '' || v === null ? null : Number(v)));

export const courierShipmentCreateSchema = z
  .object({
    shippingProviderId: z.string().uuid(),
    saleId: z.string().uuid('A linked COD invoice is required for every courier waybill.'),
    awbNumber: z.string().trim().min(4).max(64),
    awbPattern: z.string().trim().max(200).nullable().optional().or(z.literal('')),
    waybillSortingCode: z.string().trim().max(40).optional().or(z.literal('')),
    fbPageName: z.string().trim().max(120).optional().or(z.literal('')),
    shipDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    labelPrintedAt: z.string().trim().max(40).nullable().optional().or(z.literal('')),
    hubCode: z.string().trim().max(32).optional().or(z.literal('')),
    serviceCode: z.string().trim().max(32).optional().or(z.literal('')),
    deliveryBranch: z.string().trim().max(240).optional().or(z.literal('')),
    branchPhone: z.string().trim().max(40).optional().or(z.literal('')),
    recipientNameWaybill: z.string().trim().max(160).optional().or(z.literal('')),
    recipientPhoneWaybill: z.string().trim().max(40).optional().or(z.literal('')),
    recipientAddressWaybill: z.string().trim().max(300).optional().or(z.literal('')),
    recipientFbName: z.string().trim().max(120).optional().or(z.literal('')),
    senderInfoWaybill: z.string().trim().max(240).optional().or(z.literal('')),
    senderPhoneWaybill: z.string().trim().max(40).optional().or(z.literal('')),
    shippingFeePaymentType: z.enum(['PP_CASH', 'PP_PM', 'CC_CASH', 'OTHER']).default('PP_CASH'),
    weightKg: optionalNullableNumber(10_000),
    deliveryFeeKhr: z.coerce.number().min(0).max(50_000_000).default(0),
    codAmountKhr: z.coerce.number().min(0).max(5_000_000_000).optional(),
    overrideCodAmountReason: z.string().trim().min(3).max(300).optional().or(z.literal('')),
    codAmountUsd: optionalNullableNumber(1_000_000),
    courierFxRate: optionalNullablePositiveNumber(100_000),
    payoutDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional()
      .or(z.literal('')),
    reviewStatus: z.enum(['DRAFT_AI', 'NEEDS_RESCAN', 'APPROVED', 'LINKED']).optional(),
    source: z.enum(['MANUAL', 'SCAN', 'AI']).default('MANUAL'),
    extractionId: z.string().uuid().nullable().optional().or(z.literal('')),
    barcodeTopAwb: z.string().trim().max(64).optional().or(z.literal('')),
    barcodeBottomAwb: z.string().trim().max(64).optional().or(z.literal('')),
    waybillImageFileId: z.string().uuid().nullable().optional().or(z.literal('')),
    notes: z.string().trim().max(500).optional().or(z.literal('')),
  })
  .superRefine((data, ctx) => {
    const pattern = data.awbPattern?.trim();
    if (pattern && !isValidAwbForProviderPattern(data.awbNumber, pattern)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['awbNumber'],
        message: 'AWB number does not match the configured shipping provider pattern.',
      });
    }
  });

export const courierShipmentUpdateSchema = z
  .object({
    saleId: z.string().uuid().nullable().optional().or(z.literal('')),
    awbNumber: z.string().trim().min(4).max(64).optional(),
    awbPattern: z.string().trim().max(200).nullable().optional().or(z.literal('')),
    waybillSortingCode: z.string().trim().max(40).nullable().optional().or(z.literal('')),
    fbPageName: z.string().trim().max(120).nullable().optional().or(z.literal('')),
    shipDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    hubCode: z.string().trim().max(32).nullable().optional().or(z.literal('')),
    serviceCode: z.string().trim().max(32).nullable().optional().or(z.literal('')),
    deliveryBranch: z.string().trim().max(240).nullable().optional().or(z.literal('')),
    branchPhone: z.string().trim().max(40).nullable().optional().or(z.literal('')),
    recipientNameWaybill: z.string().trim().max(160).nullable().optional().or(z.literal('')),
    recipientPhoneWaybill: z.string().trim().max(40).nullable().optional().or(z.literal('')),
    recipientAddressWaybill: z.string().trim().max(300).nullable().optional().or(z.literal('')),
    recipientFbName: z.string().trim().max(120).nullable().optional().or(z.literal('')),
    senderInfoWaybill: z.string().trim().max(240).nullable().optional().or(z.literal('')),
    senderPhoneWaybill: z.string().trim().max(40).nullable().optional().or(z.literal('')),
    shippingFeePaymentType: z.enum(['PP_CASH', 'PP_PM', 'CC_CASH', 'OTHER']).optional(),
    weightKg: optionalNullableNumber(10_000),
    deliveryFeeKhr: z.coerce.number().min(0).max(50_000_000).optional(),
    codAmountKhr: z.coerce.number().min(0).max(5_000_000_000).optional(),
    overrideCodAmountReason: z.string().trim().min(3).max(300).optional().or(z.literal('')),
    codAmountUsd: optionalNullableNumber(1_000_000),
    courierFxRate: optionalNullablePositiveNumber(100_000),
    actualCourierFeeKhr: optionalNullableNumber(100_000_000),
    payoutDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional()
      .or(z.literal('')),
    reconciliationStatus: z
      .enum(['UNRECONCILED', 'MATCHED', 'VARIANCE_FLAGGED', 'DISPUTED'])
      .optional(),
    reviewStatus: z
      .enum(['DRAFT_AI', 'NEEDS_RESCAN', 'APPROVED', 'LINKED', 'REJECTED'])
      .optional(),
    waybillImageFileId: z.string().uuid().nullable().optional().or(z.literal('')),
    notes: z.string().trim().max(500).nullable().optional().or(z.literal('')),
  })
  .superRefine((data, ctx) => {
    if (data.saleId === null || data.saleId === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['saleId'],
        message: 'A linked COD invoice cannot be unlinked from a courier waybill.',
      });
    }
    const pattern = data.awbPattern?.trim();
    if (data.awbNumber !== undefined && pattern && !isValidAwbForProviderPattern(data.awbNumber, pattern)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['awbNumber'],
        message: 'AWB number does not match the configured shipping provider pattern.',
      });
    }
  });

export const courierShipmentsQuerySchema = z.object({
  from: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal('')),
  to: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal('')),
  shippingProviderId: z.string().uuid().optional().or(z.literal('')),
  payoutBatchId: z.string().uuid().optional().or(z.literal('')),
  paymentFilter: z.enum(['ALL', 'COD', 'NON_COD']).default('ALL'),
  reviewStatus: z
    .enum(['ALL', 'DRAFT_AI', 'NEEDS_RESCAN', 'APPROVED', 'LINKED', 'REJECTED'])
    .default('ALL'),
  reconciliationStatus: z
    .enum(['ALL', 'UNRECONCILED', 'MATCHED', 'VARIANCE_FLAGGED', 'SETTLED', 'DISPUTED'])
    .default('ALL'),
  displayStatus: z
    .enum([
      'ALL',
      'WAITING_DISPATCH',
      'IN_TRANSIT',
      'DELIVERED_AWAITING_PAYOUT',
      'RECEIVED',
      'PAID',
      'NEEDS_ATTENTION',
      'FAILED_RETURNED',
    ])
    .default('ALL'),
  unsettledOnly: z
    .preprocess((val) => val === true || val === 'true' || val === '1', z.boolean())
    .optional()
    .default(false),
  search: z.string().trim().max(80).optional().or(z.literal('')),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const courierExceptionsQuerySchema = z.object({
  reason: z
    .enum([
      'ALL',
      'COD_NO_WAYBILL',
      'AI_UNSURE',
      'BARCODE_MISMATCH',
      'UNLINKED_WAYBILL',
      'DELIVERED_UNPAID_OVERDUE',
      'IN_TRANSIT_OVERDUE',
      'VARIANCE_FLAGGED',
      'COD_DISPUTED',
      'DUPLICATE_AWB_ATTEMPT',
    ])
    .default('ALL'),
  shippingProviderId: z.string().uuid().optional().or(z.literal('')),
  sortBy: z.enum(['age']).default('age'),
  sortDir: z.enum(['desc', 'asc']).default('desc'),
  search: z.string().trim().max(80).optional().or(z.literal('')),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const codParcelsQuerySchema = z.object({
  filter: z
    .enum([
      'ALL',
      'NO_WAYBILL',
      'WAITING_DISPATCH',
      'IN_TRANSIT',
      'RECEIVED',
      'FAILED_RETURNED',
      'OVERDUE',
    ])
    .default('ALL'),
  shippingProviderId: z.string().uuid().optional().or(z.literal('')),
  search: z.string().trim().max(80).optional().or(z.literal('')),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const waybillExtractRequestSchema = z.object({
  imageBase64: z.string().trim().min(32).max(5_600_000),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  shippingProviderId: z.string().uuid().optional().or(z.literal('')),
  providerCode: z.string().trim().max(32).optional().or(z.literal('')),
  includeRawJson: z.boolean().optional(),
});

export const waybillMatchCandidatesQuerySchema = z.object({
  search: z.string().trim().max(80).optional().or(z.literal('')),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  name: z.string().trim().max(120).optional().or(z.literal('')),
  codAmountKhr: z.coerce.number().min(0).max(5_000_000_000).optional(),
  shipDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal('')),
});

export const payoutImportPreviewSchema = z.object({
  shippingProviderId: z.string().uuid().optional().or(z.literal('')),
  fileBase64: z.string().trim().min(16).max(6_000_000),
  filename: z.string().trim().min(1).max(200).default('payout.xlsx'),
  mimeType: z.string().trim().max(160).optional().or(z.literal('')),
});

export const courierReconcileBatchSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
  shippingProviderId: z.string().uuid().optional().or(z.literal('')),
  payoutDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/),
  paymentMethodId: z.string().uuid(),
  cashSessionId: z.string().uuid().nullable().optional().or(z.literal('')),
  courierFxRate: optionalNullablePositiveNumber(100_000),
  sourceFilename: z.string().trim().max(200).optional().or(z.literal('')),
  sourceFileSha256: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .optional()
    .or(z.literal('')),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  acknowledgeVariance: z.boolean().optional().default(false),
  items: z
    .array(
      z.object({
        shipmentId: z.string().uuid(),
        reportedCodKhr: z.coerce.number().min(0).max(5_000_000_000),
        reportedCourierFeeKhr: z.coerce.number().min(0).max(500_000_000),
        reportedNetPaidKhr: z.coerce.number().min(0).max(5_000_000_000),
        // Deprecated client field — server/RPC computes canonical variance_reason enum codes
        varianceReasons: z.array(z.string().trim().max(80)).max(20).optional().default([]),
      }),
    )
    .min(1)
    .max(5000),
});

export const courierPayoutBatchesQuerySchema = z.object({
  shippingProviderId: z.string().uuid().optional().or(z.literal('')),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const courierVarianceResolveSchema = z
  .object({
    resolution: z.enum(['RECEIVED_LATER', 'WRITE_OFF', 'DISPUTE']),
    note: z.string().trim().min(3).max(500),
    idempotencyKey: z.string().trim().min(8).max(120),
    paymentMethodId: z.string().uuid().nullable().optional().or(z.literal('')),
    cashSessionId: z.string().uuid().nullable().optional().or(z.literal('')),
    resolutionDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    receivedAmountKhr: optionalNullablePositiveNumber(5_000_000_000),
  })
  .superRefine((data, ctx) => {
    if (data.resolution === 'RECEIVED_LATER' && !data.paymentMethodId?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['paymentMethodId'],
        message: 'paymentMethodId is required when resolution is RECEIVED_LATER.',
      });
    }
  });

// ----------------------------------------------------------------------------
// Phase 6 — Payments, Expenses & Financial Ledger Schemas
// ----------------------------------------------------------------------------
export const paymentMethodCreateSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Z0-9_]+$/),
  methodType: z.enum(['CASH', 'BANK_TRANSFER', 'MOBILE_BANKING', 'CARD', 'OTHER']),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120),
  ledgerAccountCode: z.string().trim().min(3).max(20).default('1020'),
  affectsCashSession: z.boolean().default(false),
  supportsUsd: z.boolean().default(true),
  supportsKhr: z.boolean().default(true),
  isActive: z.boolean().default(true),
});

export const paymentMethodUpdateSchema = paymentMethodCreateSchema.partial();

export const unifiedPaymentCreateSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
  paymentScope: z.enum(['CUSTOMER_RECEIPT', 'SUPPLIER_PAYABLE', 'EXPENSE_PAYMENT', 'SHIPPING_PAYMENT']),
  customerId: z.string().uuid().nullable().optional().or(z.literal('')),
  supplierId: z.string().uuid().nullable().optional().or(z.literal('')),
  cashSessionId: z.string().uuid().nullable().optional().or(z.literal('')),
  paymentDate: z.string().trim().min(8).max(32).optional(),
  currencyCode: currencySchema.default('USD'),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  tenders: z
    .array(
      z.object({
        paymentMethodId: z.string().uuid(),
        currencyCode: currencySchema.default('USD'),
        amountOriginal: z.coerce.number().positive().max(50_000_000_000),
        referenceNo: z.string().trim().max(100).optional().or(z.literal('')),
        notes: z.string().trim().max(300).optional().or(z.literal('')),
      }),
    )
    .min(1)
    .max(10),
  allocations: z
    .array(
      z.object({
        saleId: z.string().uuid().nullable().optional(),
        purchaseReceiptId: z.string().uuid().nullable().optional(),
        expenseId: z.string().uuid().nullable().optional(),
        shipmentId: z.string().uuid().nullable().optional(),
        allocatedUsd: z.coerce.number().positive().max(10_000_000),
      }),
    )
    .min(1)
    .max(100),
});

export const paymentReverseSchema = z.object({
  reason: z.string().trim().min(2).max(500),
});

export const expenseCategoryCreateSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Z0-9_]+$/),
  nameEn: z.string().trim().min(1).max(140),
  nameKm: z.string().trim().min(1).max(140),
  ledgerAccountCode: z.string().trim().min(3).max(20).default('6190'),
  description: z.string().trim().max(400).optional().or(z.literal('')),
  isActive: z.boolean().default(true),
});

export const expenseCategoryUpdateSchema = expenseCategoryCreateSchema
  .omit({ code: true })
  .partial();

export const expenseCreateSchema = z.object({
  categoryId: z.string().uuid(),
  titleEn: z.string().trim().min(2).max(180),
  titleKm: z.string().trim().min(1).max(180),
  expenseDate: z.string().trim().min(8).max(32),
  vendorName: z.string().trim().max(140).optional().or(z.literal('')),
  currencyCode: currencySchema.default('USD'),
  amountOriginal: z.coerce.number().positive().max(50_000_000_000),
  evidenceUrl: z.string().trim().max(500).optional().or(z.literal('')),
  notes: z.string().trim().max(600).optional().or(z.literal('')),
  submitImmediately: z.boolean().default(true),
});

export const expenseUpdateSchema = expenseCreateSchema
  .omit({ submitImmediately: true })
  .partial();

export const expenseDeleteSchema = z.object({
  reason: z.string().trim().min(2).max(500),
});

export const expenseRejectSchema = z.object({
  reason: z.string().trim().min(2).max(500),
});

export const ledgerAccountCreateSchema = z.object({
  code: z.string().trim().min(3).max(20),
  nameEn: z.string().trim().min(2).max(140),
  nameKm: z.string().trim().min(1).max(140),
  accountType: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'COGS', 'EXPENSE']),
  normalBalance: z.enum(['DEBIT', 'CREDIT']),
  description: z.string().trim().max(300).optional().or(z.literal('')),
});

export const financialPeriodStatusSchema = z.object({
  status: z.enum(['OPEN', 'CLOSED']),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
});

export const manualJournalCreateSchema = z.object({
  entryDate: z.string().trim().min(8).max(32),
  referenceNumber: z.string().trim().max(80).optional().or(z.literal('')),
  description: z.string().trim().min(2).max(400),
  originalCurrency: currencySchema.default('USD'),
  lines: z
    .array(
      z.object({
        accountCode: z.string().trim().min(3).max(20),
        debitUsd: z.coerce.number().min(0).max(100_000_000).default(0),
        creditUsd: z.coerce.number().min(0).max(100_000_000).default(0),
        memo: z.string().trim().max(240).optional().or(z.literal('')),
      }),
    )
    .min(2)
    .max(50),
});

// ----------------------------------------------------------------------------
// Phase 7 — Reports, Dashboard, Notifications, Search, Storage, Settings, Backups
// ----------------------------------------------------------------------------
export const dashboardWidgetSchema = z.object({
  id: z.enum([
    'kpi_sales',
    'kpi_profit',
    'kpi_receivables_payables',
    'kpi_courier_cod',
    'alerts_courier_cod',
    'insights_decisions',
    'analytics_business_trends',
    'analytics_by_period',
    'analytics_by_product',
    'analytics_by_staff',
  ]),
  visible: z.boolean(),
  order: z.coerce.number().int().min(0).max(20),
  cols: z.union([z.literal(1), z.literal(2), z.literal(3)]),
});

export const dashboardLayoutSaveSchema = z.object({
  scopeType: z.enum(['USER', 'ROLE', 'GLOBAL']).default('USER'),
  roleId: z.string().uuid().nullable().optional(),
  userId: z.string().uuid().nullable().optional(),
  widgets: z.array(dashboardWidgetSchema).min(1).max(12),
});

export const notificationUpdateSchema = z.object({
  isRead: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  softDelete: z.boolean().optional(),
});

export const notificationActionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(500).optional().or(z.literal('')),
});

export const notificationPreferencesSchema = z.object({
  inAppEnabled: z.boolean(),
  emailEnabled: z.boolean(),
  enabledTypes: z
    .array(
      z.enum([
        'LOW_STOCK',
        'OUT_OF_STOCK',
        'PURCHASE',
        'STOCK_ADJUSTMENT',
        'PENDING_EXPENSE_APPROVAL',
        'SALES',
        'CUSTOMER_DEBT',
        'SUPPLIER_PAYMENT',
        'BACKUP_SUCCESS',
        'BACKUP_FAILURE',
        'COD_STUCK_SUMMARY',
      ]),
    )
    .max(20),
  minPriority: z.enum(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']),
});

export const savedSearchFilterCreateSchema = z.object({
  filterName: z.string().trim().min(2).max(80),
  queryText: z.string().trim().max(200).default(''),
  entityScope: z.enum(['ALL', 'PRODUCTS', 'CUSTOMERS', 'SUPPLIERS', 'SALES', 'PURCHASES', 'DOCUMENTS']).default('ALL'),
  filters: z.record(z.string(), z.unknown()).default({}),
});

export const storageSettingsUpdateSchema = z.object({
  allowedMimeTypes: z.array(z.string().trim().min(3).max(100)).min(1).max(20),
  maxFileSizeBytes: z.coerce.number().int().min(102400).max(52428800),
  uploadPermission: z.string().trim().min(3).max(60),
  viewPermission: z.string().trim().min(3).max(60),
  downloadPermission: z.string().trim().min(3).max(60),
  signedUrlTtlSeconds: z.coerce.number().int().min(60).max(3600),
});

export const fileUploadPayloadSchema = z.object({
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(3).max(100),
  base64Content: z.string().trim().min(4).max(75_000_000),
  entityType: z.enum([
    'PRODUCT',
    'VARIANT',
    'PURCHASE',
    'EXPENSE',
    'EVIDENCE',
    'TRANSACTION',
    'LOGO',
    'COURIER_WAYBILL',
  ]),
  entityId: z.string().uuid().nullable().optional().or(z.literal('')),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
});

export const fileSignedUploadUrlSchema = z.object({
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(3).max(100),
  sizeBytes: z.coerce.number().int().min(1).max(52_428_800),
  entityType: z.enum([
    'PRODUCT',
    'VARIANT',
    'PURCHASE',
    'EXPENSE',
    'EVIDENCE',
    'TRANSACTION',
    'LOGO',
    'COURIER_WAYBILL',
  ]),
  entityId: z.string().uuid().nullable().optional().or(z.literal('')),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
});

export const fileConfirmUploadSchema = z.object({
  storagePath: z.string().trim().min(5).max(400),
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(3).max(100),
  entityType: z.enum([
    'PRODUCT',
    'VARIANT',
    'PURCHASE',
    'EXPENSE',
    'EVIDENCE',
    'TRANSACTION',
    'LOGO',
    'COURIER_WAYBILL',
  ]),
  entityId: z.string().uuid().nullable().optional().or(z.literal('')),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
});

export const systemSettingsUpdateSchema = z.object({
  storeNameEn: z.string().trim().min(1).max(160),
  storeNameKm: z.string().trim().min(1).max(160),
  storePhone: z.string().trim().max(40).nullable().optional().or(z.literal('')),
  storeEmail: z.string().trim().email().max(160).nullable().optional().or(z.literal('')),
  storeAddressEn: z.string().trim().max(300).nullable().optional().or(z.literal('')),
  storeAddressKm: z.string().trim().max(300).nullable().optional().or(z.literal('')),
  logoFileId: z.string().uuid().nullable().optional().or(z.literal('')),
  defaultLocale: localeSchema,
  defaultCurrency: currencySchema,
  exchangeRateUsdToKhr: z.coerce.number().positive().max(100_000),
  defaultTheme: themeSchema,
  brandPrimaryHex: z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/),
  receiptPaperWidthMm: z.union([z.literal(58), z.literal(80)]).default(80),
  receiptHeaderEn: z.string().trim().max(300).nullable().optional().or(z.literal('')),
  receiptHeaderKm: z.string().trim().max(300).nullable().optional().or(z.literal('')),
  receiptFooterEn: z.string().trim().max(300).nullable().optional().or(z.literal('')),
  receiptFooterKm: z.string().trim().max(300).nullable().optional().or(z.literal('')),
  receiptShowLogo: z.boolean().default(true),
  receiptShowCustomer: z.boolean().default(true),
  receiptShowSeller: z.boolean().default(true),
  receiptDefaultLocale: localeSchema.default('km'),
  selfApprovalThresholdUsd: z
    .union([z.coerce.number().min(0).max(100_000_000), z.literal('')])
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === '' || v === null ? null : Number(v))),
  autoTransitOnWaybillAttach: z.boolean().optional(),
  waybillAiMinConfidence: z.coerce.number().min(0).max(1).optional(),
  waybillAiDailyUserLimit: z.coerce.number().int().min(0).max(100_000).optional(),
  waybillAiDailyGlobalLimit: z.coerce.number().int().min(0).max(1_000_000).optional(),
  courierVarianceWriteoffAccountCode: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .optional(),
  courierStaleVarianceDays: z.coerce.number().int().min(1).max(365).optional(),
  payoutBatchMaxRows: z.coerce.number().int().min(1).max(5000).optional(),
  payoutAutoSettleWithinTolerance: z.boolean().optional(),
  codDeliveredUnpaidOverdueDays: z.coerce.number().int().min(1).max(365).optional(),
  codInTransitOverdueDays: z.coerce.number().int().min(1).max(365).optional(),
  codRequireWaybillBeforeDispatch: z.boolean().optional(),
  codNoWaybillOverdueHours: z.coerce.number().int().min(1).max(720).optional(),
  courierPayoutReconciliationEnabled: z.boolean().optional(),
  waybillAutoLinkProviderCodes: z
    .array(z.string().trim().min(1).max(32))
    .max(20)
    .optional(),
});

export const saleCodReturnConfirmSchema = z.object({
  targetCondition: z.enum(['AVAILABLE', 'DAMAGED']),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
});

export const documentSequenceUpdateSchema = z.object({
  prefix: z.string().trim().min(1).max(16).regex(/^[A-Z0-9-]+$/),
  startingNumber: z.coerce.number().int().min(1).max(9_999_999),
  digitLength: z.coerce.number().int().min(3).max(10),
  annualReset: z.boolean(),
});

export const backupCreateSchema = z.object({
  backupScope: z.enum(['DATABASE', 'STORAGE']),
  triggerType: z.enum(['MANUAL', 'SCHEDULED']).default('MANUAL'),
});

export const backupScheduleUpdateSchema = z.object({
  autoEnabled: z.boolean(),
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
  retentionDays: z.coerce.number().int().min(7).max(365),
  includeStorageManifest: z.boolean(),
});

export const backupRestoreSchema = z.object({
  confirmRestore: z.literal(true),
});




