import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALLOW_DB_TESTS,
  cleanupDbTestUsers,
  createDbTestUser,
  createRegisterAndOpenSession,
  createSeededVariant,
  createServiceRoleClient,
  type DbBaseContext,
  ensureBaseCatalogAndSeedData,
  getVariantStock,
} from './helpers';

describe.skipIf(!ALLOW_DB_TESTS)('Real Postgres DB: POS Checkout, Last-Unit Concurrency & Balanced Ledger', () => {
  let admin: SupabaseClient;
  const createdUserIds: string[] = [];
  let base: DbBaseContext;
  let adminUserId = '';
  let cashierUserId = '';
  let cashSessionId = '';

  beforeAll(async () => {
    admin = createServiceRoleClient();
    base = await ensureBaseCatalogAndSeedData(admin);

    const adminUser = await createDbTestUser(admin, 'admin', 'pos_adm', createdUserIds);
    const cashierUser = await createDbTestUser(admin, 'cashier', 'pos_csh', createdUserIds);
    adminUserId = adminUser.userId;
    cashierUserId = cashierUser.userId;

    const sess = await createRegisterAndOpenSession(admin, base.warehouseId, cashierUserId);
    cashSessionId = sess.cashSessionId;
  });

  afterAll(async () => {
    await cleanupDbTestUsers(admin, createdUserIds);
  });

  it('confirm_pos_checkout deducts stock, preserves invoice sequence on idempotency replay, and rejects insufficient stock', async () => {
    const { variantId } = await createSeededVariant(admin, base, adminUserId, 10, 25);
    const idempKey = `pos-seq-${crypto.randomUUID()}`;

    // 1. First checkout (p_invoice_number: null -> DB generates sequential invoice number)
    const firstRes = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: null,
      p_idempotency_key: idempKey,
      p_warehouse_id: base.warehouseId,
      p_cash_session_id: cashSessionId,
      p_customer_id: null,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 50,
      p_total_usd: 50,
      p_total_khr: 205000,
      p_notes: 'First checkout',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 2, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 50, amountUsd: 50 }],
    });
    expect(firstRes.error).toBeNull();
    const saleId = firstRes.data as string;
    expect(saleId).toBeTruthy();
    expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(8);

    const { data: firstSale, error: saleFetchErr } = await admin
      .from('sales')
      .select('invoice_number')
      .eq('id', saleId)
      .single();
    expect(saleFetchErr).toBeNull();
    expect(firstSale?.invoice_number).toBeTruthy();

    const parsedYear = Number(String(firstSale!.invoice_number).split('-')[1]) || new Date().getUTCFullYear();
    const { data: seqBeforeReplay } = await admin
      .from('document_sequences')
      .select('current_number')
      .eq('document_type', 'SALES_INVOICE')
      .eq('sequence_year', parsedYear)
      .single();
    const numberAfterFirstCheckout = Number(seqBeforeReplay!.current_number);
    expect(numberAfterFirstCheckout).toBeGreaterThanOrEqual(1);

    // 2. Idempotency replay with p_invoice_number: null -> same saleId, stock stays 8, sequence NOT burned
    const replayRes = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: null,
      p_idempotency_key: idempKey,
      p_warehouse_id: base.warehouseId,
      p_cash_session_id: cashSessionId,
      p_customer_id: null,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 50,
      p_total_usd: 50,
      p_total_khr: 205000,
      p_notes: 'Idempotent replay',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 2, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 50, amountUsd: 50 }],
    });
    expect(replayRes.error).toBeNull();
    expect(replayRes.data).toBe(saleId);
    expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(8);

    const { data: seqAfterReplay } = await admin
      .from('document_sequences')
      .select('current_number')
      .eq('document_type', 'SALES_INVOICE')
      .eq('sequence_year', parsedYear)
      .single();
    expect(Number(seqAfterReplay!.current_number)).toBe(numberAfterFirstCheckout);

    // 3. Requesting 9 units when only 8 remain -> STOCK_INSUFFICIENT & sequence rolls back
    const overRes = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: null,
      p_idempotency_key: `pos-over-${crypto.randomUUID()}`,
      p_warehouse_id: base.warehouseId,
      p_cash_session_id: cashSessionId,
      p_customer_id: null,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 225,
      p_total_usd: 225,
      p_total_khr: 922500,
      p_notes: 'Insufficient stock check',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 9, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 225, amountUsd: 225 }],
    });
    expect(overRes.error?.message).toContain('STOCK_INSUFFICIENT');
    expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(8);

    const { data: seqAfterFail } = await admin
      .from('document_sequences')
      .select('current_number')
      .eq('document_type', 'SALES_INVOICE')
      .eq('sequence_year', parsedYear)
      .single();
    expect(Number(seqAfterFail!.current_number)).toBe(numberAfterFirstCheckout);
  });

  it('prevents oversell when two simultaneous checkouts race for the last 1 unit', async () => {
    const { variantId } = await createSeededVariant(admin, base, adminUserId, 1, 30);
    expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(1);

    const keyA = `last-unit-a-${crypto.randomUUID()}`;
    const keyB = `last-unit-b-${crypto.randomUUID()}`;

    const buildLastUnitPayload = (idempotencyKey: string) => ({
      p_invoice_number: null,
      p_idempotency_key: idempotencyKey,
      p_warehouse_id: base.warehouseId,
      p_cash_session_id: cashSessionId,
      p_customer_id: null,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 30,
      p_total_usd: 30,
      p_total_khr: 123000,
      p_notes: 'Last unit race test',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 30, unitPriceKhr: 123000 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 30, amountUsd: 30 }],
    });

    const [resA, resB] = await Promise.all([
      admin.rpc('confirm_pos_checkout', buildLastUnitPayload(keyA)),
      admin.rpc('confirm_pos_checkout', buildLastUnitPayload(keyB)),
    ]);

    const outcomes = [resA, resB];
    const successes = outcomes.filter((r) => !r.error && Boolean(r.data));
    const stockErrors = outcomes.filter((r) => r.error?.message?.includes('STOCK_INSUFFICIENT'));

    expect(successes).toHaveLength(1);
    expect(stockErrors).toHaveLength(1);
    expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(0);

    const { data: createdSales } = await admin
      .from('sales')
      .select('id')
      .in('idempotency_key', [keyA, keyB]);
    expect(createdSales ?? []).toHaveLength(1);
  });

  it('post_balanced_journal_entry enforces debits == credits, idempotent dedupe_key, and balanced journal_lines', async () => {
    const todayIso = new Date().toISOString().slice(0, 10);

    // 1. Reject mismatched debits vs credits
    const unbalanced = await admin.rpc('post_balanced_journal_entry', {
      p_source_type: 'MANUAL_ADJUSTMENT',
      p_dedupe_key: `unbal-${crypto.randomUUID()}`,
      p_entry_date: todayIso,
      p_reference_number: 'JE-UNBAL-1',
      p_description: 'Unbalanced entry should fail',
      p_original_currency: 'USD',
      p_fx_rate_snapshot: 4100,
      p_lines: [
        { accountCode: '1010', debitUsd: 50, creditUsd: 0, memo: 'Cash in' },
        { accountCode: '4010', debitUsd: 0, creditUsd: 49.9, memo: 'Short credit' },
      ],
      p_actor_user_id: adminUserId,
      p_refs: {},
    });
    expect(unbalanced.error?.message).toContain('UNBALANCED_JOURNAL_ENTRY');

    // 2. Reject single-line entry
    const singleLine = await admin.rpc('post_balanced_journal_entry', {
      p_source_type: 'MANUAL_ADJUSTMENT',
      p_dedupe_key: `single-${crypto.randomUUID()}`,
      p_entry_date: todayIso,
      p_reference_number: 'JE-SINGLE-1',
      p_description: 'Single-sided entry should fail',
      p_original_currency: 'USD',
      p_fx_rate_snapshot: 4100,
      p_lines: [{ accountCode: '1010', debitUsd: 50, creditUsd: 0, memo: 'Single' }],
      p_actor_user_id: adminUserId,
      p_refs: {},
    });
    expect(singleLine.error?.message).toContain('UNBALANCED_JOURNAL_ENTRY');

    // 3. Accept balanced multi-line entry & dedupe replay
    const dedupeKey = `bal-${crypto.randomUUID()}`;
    const balancedPayload = {
      p_source_type: 'MANUAL_ADJUSTMENT',
      p_dedupe_key: dedupeKey,
      p_entry_date: todayIso,
      p_reference_number: `JE-BAL-${Date.now()}`,
      p_description: 'Balanced real DB test entry',
      p_original_currency: 'USD',
      p_fx_rate_snapshot: 4100,
      p_lines: [
        { accountCode: '1010', debitUsd: 25.5, creditUsd: 0, memo: 'Cash leg' },
        { accountCode: '1020', debitUsd: 17.0, creditUsd: 0, memo: 'Bank leg' },
        { accountCode: '4010', debitUsd: 0, creditUsd: 42.5, memo: 'Revenue leg' },
      ],
      p_actor_user_id: adminUserId,
      p_refs: {},
    };

    const posted = await admin.rpc('post_balanced_journal_entry', balancedPayload);
    expect(posted.error).toBeNull();
    const journalId = posted.data as string;
    expect(journalId).toBeTruthy();

    const replay = await admin.rpc('post_balanced_journal_entry', balancedPayload);
    expect(replay.error).toBeNull();
    expect(replay.data).toBe(journalId);

    const { data: entry } = await admin
      .from('journal_entries')
      .select('id, total_debit_usd, total_credit_usd')
      .eq('id', journalId)
      .single();
    expect(Number(entry?.total_debit_usd)).toBeCloseTo(42.5, 4);
    expect(Number(entry?.total_credit_usd)).toBeCloseTo(42.5, 4);

    const { data: lines } = await admin
      .from('journal_lines')
      .select('debit_usd, credit_usd')
      .eq('journal_entry_id', journalId);
    expect(lines ?? []).toHaveLength(3);

    const sumDebits = (lines ?? []).reduce((s, l) => s + Number(l.debit_usd ?? 0), 0);
    const sumCredits = (lines ?? []).reduce((s, l) => s + Number(l.credit_usd ?? 0), 0);
    expect(sumDebits).toBeCloseTo(42.5, 4);
    expect(sumCredits).toBeCloseTo(42.5, 4);
    expect(sumDebits).toBeCloseTo(sumCredits, 4);

    // 4. Verify all journal_entries currently in DB obey debits == credits
    const { data: allEntries } = await admin
      .from('journal_entries')
      .select('id, total_debit_usd, total_credit_usd')
      .limit(100);
    for (const row of allEntries ?? []) {
      expect(Number(row.total_debit_usd)).toBeGreaterThan(0);
      expect(Math.abs(Number(row.total_debit_usd) - Number(row.total_credit_usd))).toBeLessThan(0.0001);
    }
  });
});
