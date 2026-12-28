import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@/src/lib/errors/app-error';
import {
  buildInternalEan13Barcode,
  computeEan13CheckDigit,
  encodeCode128B,
  isValidBarcodeFormat,
} from '@/src/lib/utils/barcode';
import {
  assertNotSelfApproval,
  computeLocationUtilization,
  computeStockCountLineVariance,
  evaluateAdjustmentRequiresApproval,
  resolveReceivingScanMatch,
  resolveStockCountScanMatch,
  resolveVariantSpecs,
  summarizeInventoryAnomalies,
} from '@/src/lib/utils/inventory';
import {
  productCreateSchema,
  productUpdateSchema,
  variantCreateSchema,
  variantUpdateSchema,
} from '@/src/lib/validation/schemas';
import { mapPostgresError } from '@/src/modules/inventory/shared';

describe('RetailPro Phase 3 — Barcode & Inventory Domain Logic', () => {
  it('generates and validates EAN-13 internal barcodes and check digits', () => {
    const code = buildInternalEan13Barcode('123456789');
    expect(code).toHaveLength(13);
    expect(code.startsWith('200123456789')).toBe(true);
    expect(isValidBarcodeFormat(code)).toBe(true);

    const checkDigit = computeEan13CheckDigit('200123456789');
    expect(code.endsWith(checkDigit)).toBe(true);

    const tampered = `${code.slice(0, 12)}${(Number(checkDigit) + 1) % 10}`;
    expect(isValidBarcodeFormat(tampered)).toBe(false);
    expect(isValidBarcodeFormat('BAG-SKU-001')).toBe(true);
    expect(isValidBarcodeFormat('AB')).toBe(false);
  });

  it('encodes Code128-B barcodes deterministically with non-zero bars and mod-103 checksum', () => {
    const encoded = encodeCode128B('2001234567895');
    expect(encoded.value).toBe('2001234567895');
    expect(encoded.checksum).toBeGreaterThanOrEqual(0);
    expect(encoded.checksum).toBeLessThan(103);
    expect(encoded.widthUnits).toBeGreaterThan(50);
    expect(encoded.bars.length).toBeGreaterThan(10);
  });

  it('resolves variant specification and location overrides cleanly from product defaults', () => {
    const resolved = resolveVariantSpecs(
      {
        weightKg: 0.85,
        lengthCm: 40,
        widthCm: 30,
        heightCm: 15,
        defaultLocationId: 'loc-product-default',
      },
      {
        weightKgOverride: 1.1,
        heightCmOverride: 20,
        locationOverrideId: null,
      },
    );

    expect(resolved.weightKg).toBe(1.1);
    expect(resolved.lengthCm).toBe(40);
    expect(resolved.widthCm).toBe(30);
    expect(resolved.heightCm).toBe(20);
    expect(resolved.volumeCm3).toBe(24000);
    expect(resolved.effectiveLocationId).toBe('loc-product-default');
  });

  it('computes WH-MAIN location utilization and capacity threshold statuses', () => {
    const nominal = computeLocationUtilization({
      usedPcs: 50,
      usedVolumeCm3: 20000,
      usedWeightKg: 40,
      maxPcsCapacity: 100,
      maxVolumeCm3: 100000,
      maxWeightKg: 100,
    });
    expect(nominal.status).toBe('OK');
    expect(nominal.pcsPct).toBe(50);

    const warning = computeLocationUtilization({
      usedPcs: 90,
      usedVolumeCm3: 20000,
      usedWeightKg: 40,
      maxPcsCapacity: 100,
      maxVolumeCm3: 100000,
      maxWeightKg: 100,
    });
    expect(warning.status).toBe('WARNING');

    const exceeded = computeLocationUtilization({
      usedPcs: 105,
      usedVolumeCm3: 20000,
      usedWeightKg: 40,
      maxPcsCapacity: 100,
      maxVolumeCm3: 100000,
      maxWeightKg: 100,
    });
    expect(exceeded.status).toBe('EXCEEDED');
  });

  it('enforces self-approval prevention for non-admins and allows Admin bypass & auto-approve rules', () => {
    expect(() => assertNotSelfApproval('user-1', 'user-1')).toThrow(AppError);
    expect(() => assertNotSelfApproval('user-1', 'user-1', { approverRoleKey: 'manager' })).toThrow(AppError);
    expect(() => assertNotSelfApproval('user-1', 'user-1', { approverRoleKey: 'admin' })).not.toThrow();
    expect(() => assertNotSelfApproval('user-1', 'user-2')).not.toThrow();

    const rules = [
      {
        categoryId: null,
        roleKey: 'manager',
        autoApproveMaxPcs: 5,
        autoApproveMaxShortageUsd: 25,
        autoApproveMaxShortageKhr: 102500,
      },
    ];

    const smallManual = evaluateAdjustmentRequiresApproval({
      adjustmentKind: 'MANUAL_ADJUSTMENT',
      totalAbsPcs: 3,
      totalShortageUsd: 15,
      fxRateUsdToKhr: 4100,
      requesterRoleKey: 'manager',
      productCategoryIds: ['cat-1'],
      rules,
    });
    expect(smallManual).toBe(false);

    const largeManual = evaluateAdjustmentRequiresApproval({
      adjustmentKind: 'MANUAL_ADJUSTMENT',
      totalAbsPcs: 8,
      totalShortageUsd: 10,
      fxRateUsdToKhr: 4100,
      requesterRoleKey: 'manager',
      productCategoryIds: ['cat-1'],
      rules,
    });
    expect(largeManual).toBe(true);

    const adminOpening = evaluateAdjustmentRequiresApproval({
      adjustmentKind: 'OPENING_STOCK',
      totalAbsPcs: 500,
      totalShortageUsd: 5000,
      fxRateUsdToKhr: 4100,
      requesterRoleKey: 'admin',
      productCategoryIds: ['cat-1'],
      rules: [],
    });
    expect(adminOpening).toBe(false);
  });

  it('computes Stock Count Concurrency Mode A, B, and C reconciliation variances', () => {
    const modeA = computeStockCountLineVariance({
      snapshotSystemPcs: 20,
      subsequentMovementPcs: -3,
      concurrencyMode: 'BLOCK_OPERATIONS',
      physicalCountedPcs: 19,
      unitWacUsd: 12.5,
    });
    expect(modeA.reconciledSystemPcs).toBe(20);
    expect(modeA.variancePcs).toBe(-1);
    expect(modeA.varianceUsd).toBe(-12.5);
    expect(modeA.financialClassification).toBe('EXPENSE_LOSS');

    const modeB = computeStockCountLineVariance({
      snapshotSystemPcs: 20,
      subsequentMovementPcs: -3,
      concurrencyMode: 'TRACK_MOVEMENTS',
      physicalCountedPcs: 19,
      unitWacUsd: 12.5,
    });
    expect(modeB.reconciledSystemPcs).toBe(17);
    expect(modeB.variancePcs).toBe(2);
    expect(modeB.varianceUsd).toBe(25);
    expect(modeB.financialClassification).toBe('INVENTORY_ADJUSTMENT');
  });

  it('maps SQLSTATE 23514 self-approval CHECK constraint violations cleanly instead of INTERNAL_ERROR', () => {
    const stockAdjCheckErr = mapPostgresError({
      code: '23514',
      message: 'new row for relation "stock_adjustments" violates check constraint "stock_adjustments_check"',
    });
    expect(stockAdjCheckErr).toBeInstanceOf(AppError);
    expect(stockAdjCheckErr.code).toBe('SELF_APPROVAL_FORBIDDEN');
    expect(stockAdjCheckErr.messages.en).toContain('0014_admin_approval_bypass.sql');

    const poCheckErr = mapPostgresError({
      code: '23514',
      message: 'new row for relation "purchase_orders" violates check constraint "po_no_self_approve"',
    });
    expect(poCheckErr.code).toBe('SELF_APPROVAL_FORBIDDEN');

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deleteFkErr = mapPostgresError({
      code: '23503',
      message: 'update or delete on table "categories" violates foreign key constraint "products_category_id_fkey" on table "products"',
    });
    expect(deleteFkErr.code).toBe('REFERENCED_RECORD_PROTECTED');

    const insertFkErr = mapPostgresError({
      code: '23503',
      message: 'insert or update on table "stock_adjustments" violates foreign key constraint "stock_adjustments_reason_id_fkey"',
      details: 'Key (reason_id)=(11111111-1111-4111-8111-111111111111) is not present in table "variance_reasons".',
    });
    expect(insertFkErr.code).toBe('VALIDATION_FAILED');
    expect(insertFkErr.messages.km).toContain('table: stock_adjustments');
    expect(insertFkErr.messages.km).toContain('field: reason_id');
    expect(insertFkErr.messages.km).toContain('missing_in: variance_reasons');
    expect(insertFkErr.messages.km).not.toContain('11111111');

    const insertLocFkErr = mapPostgresError({
      code: '23503',
      message: 'insert or update on table "inventory_balances" violates foreign key constraint "inventory_balances_location_id_fkey"',
      details: 'Key (location_id)=(22222222-2222-4222-8222-222222222222) is not present in table "warehouse_locations".',
    });
    expect(insertLocFkErr.code).toBe('VALIDATION_FAILED');
    expect(insertLocFkErr.messages.en).toContain('0015_fix_pos_checkout_location_lookup.sql');
    expect(insertLocFkErr.messages.km).toContain('constraint: inventory_balances_location_id_fkey');

    const overloadErr = mapPostgresError({
      code: 'PGRST203',
      message: 'Could not choose the best candidate function between: public.confirm_pos_checkout(...)',
    });
    expect(overloadErr.code).toBe('CONFIG_MISSING');
    expect(overloadErr.messages.en).toContain('0015_fix_pos_checkout_location_lookup.sql');

    const otherCheckErr = mapPostgresError({
      code: '23514',
      message: 'new row violates check constraint "stock_adjustments_quantity_positive"',
    });
    expect(otherCheckErr.code).toBe('INTERNAL_ERROR');
    expect(consoleSpy).toHaveBeenCalledTimes(3);
    consoleSpy.mockRestore();
  });

  it('validates product and variant imageFileId and imageUrl fields for upload and removal flows', () => {
    const sampleUuid = '11111111-1111-4111-8111-111111111111';
    const createdProduct = productCreateSchema.parse({
      nameEn: 'Canvas Tote',
      nameKm: 'កាបូបក្រណាត់',
      categoryId: sampleUuid,
      retailPriceUsd: 18,
      retailPriceKhr: 73800,
      wholesalePriceUsd: 14,
      wholesalePriceKhr: 57400,
      imageFileId: sampleUuid,
      imageUrl: '',
    });
    expect(createdProduct.imageFileId).toBe(sampleUuid);
    expect(createdProduct.imageUrl).toBe('');

    const clearedProduct = productUpdateSchema.parse({
      imageFileId: null,
      imageUrl: null,
    });
    expect(clearedProduct.imageFileId).toBeNull();
    expect(clearedProduct.imageUrl).toBeNull();

    const createdVariant = variantCreateSchema.parse({
      colorId: sampleUuid,
      sizeId: sampleUuid,
      imageFileId: sampleUuid,
      imageUrl: 'https://example.com/variant.webp',
    });
    expect(createdVariant.imageFileId).toBe(sampleUuid);
    expect(createdVariant.imageUrl).toBe('https://example.com/variant.webp');

    const updatedVariant = variantUpdateSchema.parse({
      imageFileId: null,
      imageUrl: null,
      isActive: true,
    });
    expect(updatedVariant.imageFileId).toBeNull();
    expect(updatedVariant.imageUrl).toBeNull();
  });

  it('summarizes negative, low, out-of-stock, and damaged/lost inventory anomalies', () => {
    const counts = summarizeInventoryAnomalies([
      { stockCondition: 'AVAILABLE', quantityPcs: -3, minStockPcs: 5 },
      { stockCondition: 'AVAILABLE', quantityPcs: 0, minStockPcs: 4 },
      { stockCondition: 'AVAILABLE', quantityPcs: 2, minStockPcs: 5 },
      { stockCondition: 'AVAILABLE', quantityPcs: 20, minStockPcs: 5 },
      { stockCondition: 'DAMAGED', quantityPcs: 3, minStockPcs: 0 },
      { stockCondition: 'LOST', quantityPcs: 0, minStockPcs: 0 },
    ]);

    expect(counts).toEqual({
      negativeCount: 1,
      outOfStockCount: 1,
      lowStockCount: 1,
      damagedOrLostCount: 1,
    });
  });

  it('matches Stock Count items by SKU or barcode and disambiguates multi-bin lines', () => {
    const items = [
      { id: '1', variantSku: 'BAG-BLK-M', productBarcode: '2000000000014', locationCode: 'R1-S1-B1' },
      { id: '2', variantSku: 'BAG-BLK-M', productBarcode: '2000000000014', locationCode: 'R2-S1-B2' },
      { id: '3', variantSku: 'BELT-TAN-L', productBarcode: '2000000000021', locationCode: 'R1-S2-B1' },
    ];

    const byBarcode = resolveStockCountScanMatch(items, '2000000000021');
    expect(byBarcode.kind).toBe('MATCHED');
    if (byBarcode.kind === 'MATCHED') expect(byBarcode.item.id).toBe('3');

    const ambiguous = resolveStockCountScanMatch(items, 'bag-blk-m');
    expect(ambiguous.kind).toBe('AMBIGUOUS');
    if (ambiguous.kind === 'AMBIGUOUS') expect(ambiguous.items).toHaveLength(2);

    const byLoc = resolveStockCountScanMatch(items, '2000000000014', 'R2-S1-B2');
    expect(byLoc.kind).toBe('MATCHED');
    if (byLoc.kind === 'MATCHED') expect(byLoc.item.id).toBe('2');

    expect(resolveStockCountScanMatch(items, 'UNKNOWN-999').kind).toBe('NOT_FOUND');
  });

  it('matches Warehouse Receiving lines by SKU/barcode and respects remaining capacity', () => {
    const lines = [
      {
        purchaseOrderItemId: 'po-1',
        sku: 'TOTE-RED-S',
        barcode: '2000000000106',
        remainingQty: 5,
        receivedQtyPcs: 5,
      },
      {
        purchaseOrderItemId: 'po-2',
        sku: 'TOTE-RED-S',
        barcode: '2000000000106',
        remainingQty: 4,
        receivedQtyPcs: 2,
      },
      {
        purchaseOrderItemId: 'po-3',
        sku: 'WALLET-BRN',
        barcode: '2000000000205',
        remainingQty: 3,
        receivedQtyPcs: 3,
      },
    ];

    const pendingMatch = resolveReceivingScanMatch(lines, '2000000000106');
    expect(pendingMatch.kind).toBe('MATCHED');
    if (pendingMatch.kind === 'MATCHED') {
      expect(pendingMatch.line.purchaseOrderItemId).toBe('po-2');
      expect(pendingMatch.atCapacity).toBe(false);
    }

    const fullMatch = resolveReceivingScanMatch(lines, 'wallet-brn');
    expect(fullMatch.kind).toBe('MATCHED');
    if (fullMatch.kind === 'MATCHED') {
      expect(fullMatch.atCapacity).toBe(true);
    }

    expect(resolveReceivingScanMatch(lines, 'NO-SUCH-CODE').kind).toBe('NOT_FOUND');
  });
});
