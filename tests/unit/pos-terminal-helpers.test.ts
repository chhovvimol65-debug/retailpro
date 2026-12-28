import { describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiFetch } from '@/src/lib/api/client';
import {
  buildCodReturnItemsAllocation,
  derivePosCategories,
  extractScannableCodeFromQrPayload,
  getPrimaryProductImage,
  getProductInitials,
  getProductStockSummary,
  hasNoWaybillYetBadge,
  hasProductStockAnomaly,
  isAllowedCodStatusTransition,
  isCodOrderStuck,
  looksLikeBarcodeInput,
  normalizePosCheckoutPayments,
  resolvePosScanMatch,
  sortCameraDevicesForScanner,
} from '@/src/lib/utils/posTerminal';
import type { ProductRecord } from '@/src/types/domain';

function makeProduct(overrides: Partial<ProductRecord> = {}): ProductRecord {
  return {
    id: 'p1',
    sku: 'TEE-001',
    barcode: null,
    nameEn: 'Classic Cotton Tee',
    nameKm: 'អាវយឺតកប្បាស',
    descriptionEn: null,
    descriptionKm: null,
    categoryId: 'cat-1',
    categoryNameEn: 'Apparel',
    categoryNameKm: 'សម្លៀកបំពាក់',
    brandId: null,
    retailPriceUsd: 15,
    retailPriceKhr: 61500,
    wholesalePriceUsd: 12,
    wholesalePriceKhr: 49200,
    weightKg: null,
    lengthCm: null,
    widthCm: null,
    heightCm: null,
    volumeCm3: null,
    defaultLocationId: null,
    isActive: true,
    variants: [],
    ...overrides,
  };
}

describe('POS Terminal UI & Payment Helpers', () => {
  it('derives unique sorted categories with counts from loaded active products', () => {
    const products: ProductRecord[] = [
      makeProduct({ id: 'p1', categoryId: 'c2', categoryNameEn: 'Shoes', categoryNameKm: 'ស្បែកជើង' }),
      makeProduct({ id: 'p2', categoryId: 'c1', categoryNameEn: 'Apparel', categoryNameKm: 'សម្លៀកបំពាក់' }),
      makeProduct({ id: 'p3', categoryId: 'c1', categoryNameEn: 'Apparel', categoryNameKm: 'សម្លៀកបំពាក់' }),
    ];

    expect(derivePosCategories(products, 'en')).toEqual([
      { id: 'c1', name: 'Apparel', count: 2 },
      { id: 'c2', name: 'Shoes', count: 1 },
    ]);

    expect(derivePosCategories(products, 'km')).toHaveLength(2);
  });

  it('computes explicit IN_STOCK, LOW_STOCK, and OUT_OF_STOCK summaries', () => {
    const inStock = makeProduct({
      variants: [
        {
          id: 'v1',
          productId: 'p1',
          colorId: 'col1',
          sizeId: 's1',
          sku: 'TEE-001-BLK-M',
          imageUrl: 'https://example.com/a.jpg',
          minStockPcs: 5,
          weightKgOverride: null,
          lengthCmOverride: null,
          widthCmOverride: null,
          heightCmOverride: null,
          volumeCm3Override: null,
          locationOverrideId: null,
          currentWacUsd: 8,
          isActive: true,
          totalAvailablePcs: 18,
        },
      ],
    });
    expect(getProductStockSummary(inStock)).toEqual({
      totalAvailablePcs: 18,
      minThresholdPcs: 5,
      status: 'IN_STOCK',
    });
    expect(getPrimaryProductImage(inStock)).toBe('https://example.com/a.jpg');

    const lowStock = makeProduct({
      variants: [{ ...inStock.variants![0]!, totalAvailablePcs: 3 }],
    });
    expect(getProductStockSummary(lowStock).status).toBe('LOW_STOCK');

    const outOfStock = makeProduct({
      variants: [{ ...inStock.variants![0]!, totalAvailablePcs: 0 }],
    });
    expect(getProductStockSummary(outOfStock).status).toBe('OUT_OF_STOCK');
    expect(hasProductStockAnomaly(inStock)).toBe(false);
    expect(hasProductStockAnomaly(outOfStock)).toBe(false);

    const negativeAnomaly = makeProduct({
      variants: [{ ...inStock.variants![0]!, totalAvailablePcs: -2 }],
    });
    expect(hasProductStockAnomaly(negativeAnomaly)).toBe(true);
    expect(getProductInitials('Classic Cotton Tee', 'អាវយឺត')).toBe('CC');

    const masterOnly = makeProduct({
      imageUrl: 'https://example.com/master.jpg',
      variants: [{ ...inStock.variants![0]!, imageUrl: null }],
    });
    expect(getPrimaryProductImage(masterOnly)).toBe('https://example.com/master.jpg');

    const masterAndVariant = makeProduct({
      imageUrl: 'https://example.com/master.jpg',
      variants: [{ ...inStock.variants![0]!, imageUrl: 'https://example.com/variant.jpg' }],
    });
    expect(getPrimaryProductImage(masterAndVariant)).toBe('https://example.com/master.jpg');
  });

  it('normalizes cash overpayment into change due so checkout payload never exceeds invoice total', () => {
    const res = normalizePosCheckoutPayments({
      totalDueUsd: 14,
      fxRateUsdToKhr: 4100,
      payments: [
        {
          id: 'pay-1',
          paymentMethod: 'CASH',
          currencyCode: 'USD',
          amountOriginal: '20',
          referenceNo: '',
        },
      ],
    });

    expect(res.ok).toBe(true);
    expect(res.rawPaidUsd).toBe(20);
    expect(res.appliedPaidUsd).toBe(14);
    expect(res.changeUsd).toBe(6);
    expect(res.changeKhr).toBe(24600);
    expect(res.appliedPayments).toEqual([
      {
        paymentMethod: 'CASH',
        currencyCode: 'USD',
        amountOriginal: 14,
        referenceNo: '',
      },
    ]);
  });

  it('handles split ABA + KHR cash with change due cleanly and rejects pure non-cash overpayment', () => {
    const split = normalizePosCheckoutPayments({
      totalDueUsd: 25,
      fxRateUsdToKhr: 4000,
      payments: [
        {
          id: 'p1',
          paymentMethod: 'ABA',
          currencyCode: 'USD',
          amountOriginal: '15',
          referenceNo: 'ABA-991',
        },
        {
          id: 'p2',
          paymentMethod: 'CASH',
          currencyCode: 'KHR',
          amountOriginal: '50000',
          referenceNo: '',
        },
      ],
    });

    expect(split.ok).toBe(true);
    expect(split.rawPaidUsd).toBe(27.5);
    expect(split.changeUsd).toBe(2.5);
    expect(split.changeKhr).toBe(10000);
    expect(split.appliedPaidUsd).toBe(25);
    expect(split.appliedPayments[1]).toEqual({
      paymentMethod: 'CASH',
      currencyCode: 'KHR',
      amountOriginal: 40000,
      referenceNo: '',
    });

    const invalid = normalizePosCheckoutPayments({
      totalDueUsd: 20,
      fxRateUsdToKhr: 4100,
      payments: [
        {
          id: 'p3',
          paymentMethod: 'ABA',
          currencyCode: 'USD',
          amountOriginal: '25',
          referenceNo: '',
        },
      ],
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.reason).toBe('NON_CASH_EXCEEDS_TOTAL');
  });

  it('omits cash split lines whose net amount rounds to zero so checkout schema never receives 0', () => {
    const res = normalizePosCheckoutPayments({
      totalDueUsd: 10,
      fxRateUsdToKhr: 4100,
      payments: [
        {
          id: 'p-aba',
          paymentMethod: 'ABA',
          currencyCode: 'KHR',
          amountOriginal: '40990',
          referenceNo: 'ABA-001',
        },
        {
          id: 'p-cash',
          paymentMethod: 'CASH',
          currencyCode: 'USD',
          amountOriginal: '5.002',
          referenceNo: '',
        },
      ],
    });

    expect(res.ok).toBe(true);
    expect(res.appliedPayments).toHaveLength(1);
    expect(res.appliedPayments.every((p) => p.amountOriginal > 0)).toBe(true);
  });

  it('enforces the complete COD delivery status transition matrix and evaluates stuck COD aging', () => {
    const nonTerminalStatuses = [
      null,
      undefined,
      'PENDING_DISPATCH',
      'IN_TRANSIT',
      'DELIVERED',
      'FAILED',
    ] as const;
    const targetStatuses = [
      'PENDING_DISPATCH',
      'IN_TRANSIT',
      'DELIVERED',
      'FAILED',
      'RETURNED',
    ] as const;

    for (const fromStatus of nonTerminalStatuses) {
      for (const toStatus of targetStatuses) {
        expect(isAllowedCodStatusTransition('COD', fromStatus, toStatus)).toBe(true);
      }
    }

    for (const terminal of ['COLLECTED', 'RETURNED'] as const) {
      for (const toStatus of targetStatuses) {
        expect(isAllowedCodStatusTransition('COD', terminal, toStatus)).toBe(false);
      }
    }

    for (const nonCodSale of ['COMPLETED', 'PARTIAL_PAID', 'UNPAID', 'VOID_PENDING', 'VOIDED']) {
      for (const toStatus of targetStatuses) {
        expect(isAllowedCodStatusTransition(nonCodSale, 'PENDING_DISPATCH', toStatus)).toBe(false);
      }
    }

    const nowMs = Date.parse('2026-12-10T00:00:00.000Z');
    const stuckFailed = isCodOrderStuck(
      {
        status: 'COD',
        delivery_status: 'FAILED',
        failed_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-09T00:00:00.000Z',
      },
      7,
      nowMs,
    );
    expect(stuckFailed).toMatchObject({ stuck: true, ageDays: 9 });

    const freshFailed = isCodOrderStuck(
      {
        status: 'COD',
        delivery_status: 'FAILED',
        failed_at: '2026-12-06T00:00:00.000Z',
      },
      7,
      nowMs,
    );
    expect(freshFailed).toMatchObject({ stuck: false, ageDays: 4 });

    const stuckInTransit = isCodOrderStuck(
      {
        status: 'COD',
        delivery_status: 'IN_TRANSIT',
        updated_at: '2026-12-02T00:00:00.000Z',
      },
      7,
      nowMs,
    );
    expect(stuckInTransit).toMatchObject({ stuck: true, ageDays: 8 });

    const deliveredNotStuck = isCodOrderStuck(
      {
        status: 'COD',
        delivery_status: 'DELIVERED',
        updated_at: '2026-11-01T00:00:00.000Z',
      },
      7,
      nowMs,
    );
    expect(deliveredNotStuck.stuck).toBe(false);

    const allocation = buildCodReturnItemsAllocation(
      [
        {
          id: 'item-1',
          quantity_pcs: 2,
          returned_qty_pcs: 0,
          unit_price_usd_snapshot: 10,
        },
        {
          id: 'item-2',
          quantity_pcs: 1,
          returned_qty_pcs: 0,
          unit_price_usd_snapshot: 10,
        },
      ],
      27.5, // e.g. $30 subtotal minus $2.50 invoice discount
    );

    expect(allocation).toHaveLength(2);
    expect(allocation[0]?.quantityPcs).toBe(2);
    expect(allocation[1]?.quantityPcs).toBe(1);
    const totalDebtReduction = Number(
      allocation.reduce((sum, item) => sum + item.debtReductionUsd, 0).toFixed(4),
    );
    expect(totalDebtReduction).toBe(27.5);
    expect(allocation.every((item) => item.refundUsd === 0 && item.stockCondition === 'AVAILABLE')).toBe(
      true,
    );

    expect(
      hasNoWaybillYetBadge({
        status: 'COD',
        delivery_status: 'PENDING_DISPATCH',
        active_waybill: null,
      }),
    ).toBe(true);
    expect(
      hasNoWaybillYetBadge({
        status: 'COD',
        delivery_status: 'IN_TRANSIT',
        active_waybill: null,
      }),
    ).toBe(true);
    expect(
      hasNoWaybillYetBadge({
        status: 'COD',
        delivery_status: 'IN_TRANSIT',
        active_waybill: { id: 'ship-1', awb_number: 'J01438165915', review_status: 'LINKED' },
      }),
    ).toBe(false);
    expect(
      hasNoWaybillYetBadge({
        status: 'COD',
        delivery_status: 'FAILED',
        active_waybill: null,
      }),
    ).toBe(false);
    expect(
      hasNoWaybillYetBadge({
        status: 'COD',
        delivery_status: 'RETURNED',
        active_waybill: null,
      }),
    ).toBe(false);
    expect(
      hasNoWaybillYetBadge({
        status: 'COMPLETED',
        delivery_status: 'COLLECTED',
        active_waybill: null,
      }),
    ).toBe(false);
  });

  it('aborts hung requests with ApiClientError REQUEST_TIMEOUT (408) when timeoutMs expires', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        }),
    );

    try {
      await expect(
        apiFetch('/api/health', { timeoutMs: 20, locale: 'en' }),
      ).rejects.toMatchObject({
        name: 'Error',
        code: 'REQUEST_TIMEOUT',
        status: 408,
      } satisfies Partial<ApiClientError>);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('resolves exact barcode and variant SKU matches and rejects unknown or inactive items', () => {
    const singleVarProd = makeProduct({
      id: 'p-single',
      sku: 'BAG-002',
      barcode: '2001234567895',
      variants: [
        {
          id: 'v-single',
          productId: 'p-single',
          colorId: 'c1',
          sizeId: 's1',
          sku: 'BAG-002-PNK-M',
          imageUrl: null,
          minStockPcs: 2,
          weightKgOverride: null,
          lengthCmOverride: null,
          widthCmOverride: null,
          heightCmOverride: null,
          volumeCm3Override: null,
          locationOverrideId: null,
          isActive: true,
          totalAvailablePcs: 8,
        },
      ],
    });

    const multiVarProd = makeProduct({
      id: 'p-multi',
      sku: 'BAG-001',
      barcode: '8850001112223',
      variants: [
        {
          id: 'v-m1',
          productId: 'p-multi',
          colorId: 'c1',
          sizeId: 's1',
          sku: 'BAG-001-BLK-S',
          imageUrl: null,
          minStockPcs: 2,
          weightKgOverride: null,
          lengthCmOverride: null,
          widthCmOverride: null,
          heightCmOverride: null,
          volumeCm3Override: null,
          locationOverrideId: null,
          isActive: true,
          totalAvailablePcs: 10,
        },
        {
          id: 'v-m2',
          productId: 'p-multi',
          colorId: 'c2',
          sizeId: 's2',
          sku: 'BAG-001-RED-L',
          imageUrl: null,
          minStockPcs: 2,
          weightKgOverride: null,
          lengthCmOverride: null,
          widthCmOverride: null,
          heightCmOverride: null,
          volumeCm3Override: null,
          locationOverrideId: null,
          isActive: true,
          totalAvailablePcs: 4,
        },
      ],
    });

    const catalog = [singleVarProd, multiVarProd];

    expect(resolvePosScanMatch(catalog, ' 2001234567895 ')).toEqual({
      kind: 'VARIANT_MATCH',
      product: singleVarProd,
      variant: singleVarProd.variants![0],
    });
    expect(resolvePosScanMatch(catalog, 'bag-001-red-l')).toEqual({
      kind: 'VARIANT_MATCH',
      product: multiVarProd,
      variant: multiVarProd.variants![1],
    });
    expect(resolvePosScanMatch(catalog, '8850001112223')).toEqual({
      kind: 'PICK_VARIANT',
      product: multiVarProd,
    });
    expect(resolvePosScanMatch(catalog, '9999999999999')).toEqual({ kind: 'NO_MATCH' });
    expect(resolvePosScanMatch(catalog, '')).toEqual({ kind: 'NO_MATCH' });

    expect(looksLikeBarcodeInput('2001234567895')).toBe(true);
    expect(looksLikeBarcodeInput('BAG-001')).toBe(true);
    expect(looksLikeBarcodeInput('កាបូប')).toBe(false);
    expect(looksLikeBarcodeInput('leather tote')).toBe(false);
  });

  it('extracts barcode/SKU codes from QR payloads and prioritizes rear cameras', () => {
    expect(extractScannableCodeFromQrPayload(' 8850001112223 \n')).toBe('8850001112223');
    expect(extractScannableCodeFromQrPayload('SKU: BAG-001-BLK-S')).toBe('BAG-001-BLK-S');
    expect(extractScannableCodeFromQrPayload('{"sku":"BAG-002-PNK-M","qty":1}')).toBe(
      'BAG-002-PNK-M',
    );
    expect(
      extractScannableCodeFromQrPayload('https://retailpro.app/scan?barcode=2001234567895'),
    ).toBe('2001234567895');
    expect(extractScannableCodeFromQrPayload('https://retailpro.app/p/BAG-009')).toBe('BAG-009');
    expect(extractScannableCodeFromQrPayload('   ')).toBe('');

    const sorted = sortCameraDevicesForScanner([
      { id: 'cam-front', label: 'Front Camera' },
      { id: 'cam-usb', label: 'USB Webcam' },
      { id: 'cam-back', label: 'Back Dual Wide Camera (environment)' },
    ]);
    expect(sorted.map((c) => c.id)).toEqual(['cam-back', 'cam-usb', 'cam-front']);
  });
});
