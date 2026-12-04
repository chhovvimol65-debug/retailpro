import { describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiFetch } from '@/src/lib/api/client';
import {
  buildCodReturnItemsAllocation,
  derivePosCategories,
  getPrimaryProductImage,
  getProductInitials,
  getProductStockSummary,
  isAllowedCodStatusTransition,
  normalizePosCheckoutPayments,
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
    expect(getProductInitials('Classic Cotton Tee', 'អាវយឺត')).toBe('CC');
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

  it('allocates COD return debt reduction proportionally across items even with discounts and blocks terminal COD transitions', () => {
    expect(isAllowedCodStatusTransition('COD', 'IN_TRANSIT', 'RETURNED')).toBe(true);
    expect(isAllowedCodStatusTransition('COD', 'RETURNED', 'IN_TRANSIT')).toBe(false);
    expect(isAllowedCodStatusTransition('COD', 'COLLECTED', 'FAILED')).toBe(false);
    expect(isAllowedCodStatusTransition('COMPLETED', null, 'IN_TRANSIT')).toBe(false);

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
});
