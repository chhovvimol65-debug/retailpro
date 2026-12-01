import { describe, expect, it } from 'vitest';
import { AppError } from '@/src/lib/errors/app-error';
import {
  assertCanReadPaymentScope,
  assertOwnedOpenCashSession,
  canDisburseSupplierPayment,
  getAllowedPaymentScopes,
} from '@/src/lib/permissions/cash-session-guard';

function makeMockAdminClient(row: { id: string; status: string; opened_by: string } | null) {
  let queried = false;
  return {
    get wasQueried() {
      return queried;
    },
    from(_table: string) {
      queried = true;
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: row, error: null }),
      };
      return chain;
    },
  };
}

describe('Point 4 & 6 Guards — Segregation of Duties & Cash Session Ownership', () => {
  it('blocks stock_keeper and cashier from supplier/shipping disbursements while allowing payments.supplier.create and approvers', () => {
    expect(canDisburseSupplierPayment(['purchases.create', 'purchases.view'])).toBe(false);
    expect(canDisburseSupplierPayment(['pos.access', 'pos.discount'])).toBe(false);
    expect(canDisburseSupplierPayment(['payments.supplier.create'])).toBe(true);
    expect(canDisburseSupplierPayment(['purchases.approve'])).toBe(true);
    expect(canDisburseSupplierPayment(['expenses.approve'])).toBe(true);
  });

  it('computes readable payment scopes strictly per module role', () => {
    expect(getAllowedPaymentScopes(['pos.access'])).toEqual(['CUSTOMER_RECEIPT']);
    expect(getAllowedPaymentScopes(['purchases.view'])).toEqual([
      'SUPPLIER_PAYABLE',
      'SHIPPING_PAYMENT',
    ]);
    expect(getAllowedPaymentScopes(['expenses.create'])).toEqual(['EXPENSE_PAYMENT']);
    expect(getAllowedPaymentScopes(['reports.view'])).toEqual([
      'CUSTOMER_RECEIPT',
      'SUPPLIER_PAYABLE',
      'SHIPPING_PAYMENT',
      'EXPENSE_PAYMENT',
    ]);
    expect(getAllowedPaymentScopes([])).toEqual([]);
  });

  it('rejects unauthorized payment scope reads with AUTH_FORBIDDEN', () => {
    expect(assertCanReadPaymentScope(['pos.access'])).toEqual(['CUSTOMER_RECEIPT']);
    expect(assertCanReadPaymentScope(['purchases.view'], 'SHIPPING_PAYMENT')).toEqual([
      'SHIPPING_PAYMENT',
    ]);

    expect(() => assertCanReadPaymentScope(['pos.access'], 'SUPPLIER_PAYABLE')).toThrowError(
      AppError,
    );
    expect(() => assertCanReadPaymentScope(['purchases.view'], 'CUSTOMER_RECEIPT')).toThrowError(
      AppError,
    );
    expect(() => assertCanReadPaymentScope([])).toThrowError(AppError);
  });

  it('enforces required cash session and actor ownership cleanly', async () => {
    const noQueryClient = makeMockAdminClient(null);
    await expect(
      assertOwnedOpenCashSession({
        adminClient: noQueryClient as never,
        cashSessionId: null,
        actorUserId: 'user-1',
        requireCashSession: false,
      }),
    ).resolves.toBeUndefined();
    expect(noQueryClient.wasQueried).toBe(false);

    await expect(
      assertOwnedOpenCashSession({
        adminClient: noQueryClient as never,
        cashSessionId: null,
        actorUserId: 'user-1',
        requireCashSession: true,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    const closedClient = makeMockAdminClient({
      id: 'sess-1',
      status: 'CLOSED',
      opened_by: 'user-1',
    });
    await expect(
      assertOwnedOpenCashSession({
        adminClient: closedClient as never,
        cashSessionId: 'sess-1',
        actorUserId: 'user-1',
        requireCashSession: true,
      }),
    ).rejects.toMatchObject({ code: 'CASH_SESSION_CLOSED' });

    const otherOwnerClient = makeMockAdminClient({
      id: 'sess-1',
      status: 'OPEN',
      opened_by: 'user-2',
    });
    await expect(
      assertOwnedOpenCashSession({
        adminClient: otherOwnerClient as never,
        cashSessionId: 'sess-1',
        actorUserId: 'user-1',
        requireCashSession: false,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN' });

    const ownedOpenClient = makeMockAdminClient({
      id: 'sess-1',
      status: 'OPEN',
      opened_by: 'user-1',
    });
    await expect(
      assertOwnedOpenCashSession({
        adminClient: ownedOpenClient as never,
        cashSessionId: 'sess-1',
        actorUserId: 'user-1',
        requireCashSession: true,
      }),
    ).resolves.toBeUndefined();
  });
});
