import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SUPABASE_URL = process.env.SUPABASE_URL?.trim();
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
const ALLOW_DB_TESTS = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);

/**
 * Real PostgreSQL RPC integration suite (run via `npm run test:db` against `supabase start`
 * or an isolated test Supabase project with migrations 0001..0019 + seed.sql applied).
 */
describe.skipIf(!ALLOW_DB_TESTS)('RetailPro Real PostgreSQL RPC & Constraint Suite', () => {
  let admin: SupabaseClient;
  const createdAuthUsers: string[] = [];

  let adminUserId = '';
  let managerUserId = '';
  let cashierUserId = '';
  let stockKeeperUserId = '';

  let warehouseId = '';
  let locationId = '';
  let variantId = '';
  let supplierId = '';
  let customerId = '';
  let registerId = '';
  let cashSessionId = '';
  let cashMethodId = '';

  // Captured before creating adminUserId when DB starts with zero active admins
  let bootstrapRaceRanWithZeroAdmins = false;
  let bootstrapRaceSuccessCount = 0;
  let bootstrapRaceForbiddenCount = 0;

  const getStockBalance = async (condition: 'AVAILABLE' | 'DAMAGED' | 'RETURN_PENDING'): Promise<number> => {
    const { data } = await admin
      .from('inventory_balances')
      .select('quantity_pcs')
      .eq('variant_id', variantId)
      .eq('warehouse_id', warehouseId)
      .eq('stock_condition', condition);
    return (data ?? []).reduce((sum, row) => sum + Number(row.quantity_pcs ?? 0), 0);
  };

  beforeAll(async () => {
    admin = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Run bootstrap concurrency race while 0 active admins exist (if DB is fresh)
    const { data: existingAdmins } = await admin
      .from('user_profiles')
      .select('id, roles!inner(role_key)')
      .eq('roles.role_key', 'admin')
      .eq('is_active', true)
      .is('deleted_at', null);

    if ((existingAdmins ?? []).length === 0) {
      bootstrapRaceRanWithZeroAdmins = true;
      const [b1, b2] = await Promise.all([
        admin.rpc('claim_admin_bootstrap_guard', { p_action: 'ACQUIRE', p_user_id: null }),
        admin.rpc('claim_admin_bootstrap_guard', { p_action: 'ACQUIRE', p_user_id: null }),
      ]);
      const results = [b1, b2];
      bootstrapRaceSuccessCount = results.filter((r) => !r.error && r.data === true).length;
      bootstrapRaceForbiddenCount = results.filter((r) => r.error?.message?.includes('AUTH_FORBIDDEN')).length;
      await admin.rpc('claim_admin_bootstrap_guard', { p_action: 'RELEASE', p_user_id: null });
    }

    const { data: roles, error: roleErr } = await admin
      .from('roles')
      .select('id, role_key');
    if (roleErr || !roles) throw new Error(`Failed to load roles: ${roleErr?.message}`);
    const roleMap = new Map(roles.map((r) => [r.role_key as string, r.id as string]));

    const createTestUser = async (roleKey: string, label: string): Promise<string> => {
      const email = `dbtest-${label}-${crypto.randomUUID().slice(0, 8)}@retailpro.local`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: 'DbTestPassword!123',
        email_confirm: true,
      });
      if (error || !data.user) throw new Error(`Failed creating test user ${label}: ${error?.message}`);
      createdAuthUsers.push(data.user.id);

      const { error: profErr } = await admin.from('user_profiles').insert({
        id: data.user.id,
        username: `db_${label}_${crypto.randomUUID().slice(0, 6)}`,
        email,
        full_name_en: `DB Test ${label}`,
        role_id: roleMap.get(roleKey),
        is_active: true,
      });
      if (profErr) throw new Error(`Failed inserting profile ${label}: ${profErr.message}`);
      return data.user.id;
    };

    adminUserId = await createTestUser('admin', 'admin');
    managerUserId = await createTestUser('manager', 'mgr');
    cashierUserId = await createTestUser('cashier', 'cashier');
    stockKeeperUserId = await createTestUser('stock_keeper', 'keeper');

    const { data: wh } = await admin
      .from('warehouses')
      .select('id')
      .limit(1)
      .single();
    warehouseId = wh!.id as string;

    const { data: loc } = await admin
      .from('warehouse_locations')
      .select('id')
      .eq('warehouse_id', warehouseId)
      .limit(1)
      .single();
    locationId = loc!.id as string;

    const { data: sup } = await admin
      .from('suppliers')
      .insert({
        code: `SUP-DBT-${crypto.randomUUID().slice(0, 6)}`,
        name_en: 'DB Test Supplier',
        name_km: 'អ្នកផ្គត់ផ្គង់សាកល្បង',
        created_by: adminUserId,
      })
      .select('id')
      .single();
    supplierId = sup!.id as string;

    let { data: cat } = await admin
      .from('categories')
      .select('id')
      .limit(1)
      .maybeSingle();
    if (!cat) {
      const catCode = `CAT-DBT-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      const { data: newCat, error: catErr } = await admin
        .from('categories')
        .insert({
          code: catCode,
          sku_prefix: 'DBT',
          name_en: 'DB Test Category',
          name_km: 'ប្រភេទសាកល្បង',
        })
        .select('id')
        .single();
      if (catErr || !newCat) throw new Error(`Failed creating test category: ${catErr?.message}`);
      cat = newCat;
    }

    let { data: col } = await admin.from('colors').select('id').limit(1).maybeSingle();
    if (!col) {
      const { data: newCol, error: colErr } = await admin
        .from('colors')
        .insert({
          code: `C${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
          name_en: 'Black',
          name_km: 'ខ្មៅ',
          hex_code: '#111827',
        })
        .select('id')
        .single();
      if (colErr || !newCol) throw new Error(`Failed creating test color: ${colErr?.message}`);
      col = newCol;
    }

    let { data: sz } = await admin.from('sizes').select('id').limit(1).maybeSingle();
    if (!sz) {
      const { data: newSz, error: szErr } = await admin
        .from('sizes')
        .insert({
          code: `S${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
          name_en: 'Medium',
          name_km: 'កណ្តាល',
        })
        .select('id')
        .single();
      if (szErr || !newSz) throw new Error(`Failed creating test size: ${szErr?.message}`);
      sz = newSz;
    }

    const { data: prod, error: prodErr } = await admin
      .from('products')
      .insert({
        sku: `DBT-${crypto.randomUUID().slice(0, 6)}`,
        name_en: 'DB Test Product',
        name_km: 'ទំនិញសាកល្បង',
        category_id: cat.id,
        retail_price_usd: 25,
        retail_price_khr: 102500,
        wholesale_price_usd: 20,
        wholesale_price_khr: 82000,
        created_by: adminUserId,
      })
      .select('id')
      .single();
    if (prodErr || !prod) throw new Error(`Failed creating test product: ${prodErr?.message}`);

    const { data: v, error: varErr } = await admin
      .from('product_variants')
      .insert({
        product_id: prod.id,
        color_id: col.id,
        size_id: sz.id,
        sku: `DBT-V-${crypto.randomUUID().slice(0, 6)}`,
        current_wac_usd: 10,
      })
      .select('id')
      .single();
    if (varErr || !v) throw new Error(`Failed creating test variant: ${varErr?.message}`);
    variantId = v.id as string;

    // Seed 10 AVAILABLE units via atomic stock movement
    const { error: stockErr } = await admin.rpc('apply_stock_movement', {
      p_variant_id: variantId,
      p_warehouse_id: warehouseId,
      p_location_id: locationId,
      p_stock_condition: 'AVAILABLE',
      p_movement_type: 'ADJUSTMENT_IN',
      p_quantity_delta_pcs: 10,
      p_unit_cost_usd_snapshot: 10,
      p_fx_rate_snapshot: 4100,
      p_reference_type: 'DB_TEST_SEED',
      p_reference_id: crypto.randomUUID(),
      p_reference_number: `SEED-${Date.now()}`,
      p_reason_id: null,
      p_reason_snapshot: {},
      p_notes: 'Real DB test initial stock',
      p_actor_user_id: adminUserId,
    });
    if (stockErr) throw new Error(`Failed seeding stock: ${stockErr.message}`);

    const { data: cust } = await admin
      .from('customers')
      .insert({
        customer_code: `CUST-DBT-${crypto.randomUUID().slice(0, 6)}`,
        name_en: 'DB Test Customer',
        name_km: 'អតិថិជនសាកល្បង',
        credit_limit_usd: 500,
        created_by: adminUserId,
      })
      .select('id')
      .single();
    customerId = cust!.id as string;

    const { data: pm } = await admin
      .from('payment_methods')
      .select('id')
      .eq('code', 'CASH')
      .single();
    cashMethodId = pm!.id as string;

    const { data: reg, error: regErr } = await admin
      .from('cash_registers')
      .insert({
        code: `REG-DBT-${crypto.randomUUID().slice(0, 5)}`,
        name_en: 'DB Test Register',
        name_km: 'ម៉ាស៊ីនគិតលុយសាកល្បង',
        warehouse_id: warehouseId,
      })
      .select('id')
      .single();
    if (regErr || !reg) throw new Error(`Failed creating cash register: ${regErr?.message}`);
    registerId = reg.id as string;

    const { data: sessId, error: sessErr } = await admin.rpc('open_cash_session', {
      p_session_number: `CS-DBT-${Date.now()}`,
      p_register_id: registerId,
      p_opening_usd: 100,
      p_opening_khr: 400000,
      p_actor_user_id: cashierUserId,
    });
    if (sessErr || !sessId) throw new Error(`Failed opening cash session: ${sessErr?.message}`);
    cashSessionId = sessId as string;
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from('system_settings').update({ self_approval_threshold_usd: null }).eq('id', 1);
    for (const uid of createdAuthUsers) {
      await admin.from('user_sessions').delete().eq('user_id', uid);
      await admin.auth.admin.deleteUser(uid).catch(() => undefined);
    }
  });

  it('confirm_pos_checkout, create_unified_payment_atomic, reverse_unified_payment_atomic, and create_sales_return_atomic preserve financial and stock invariants', async () => {
    const idempKey = `dbtest-pos-${crypto.randomUUID()}`;

    // 1. Cash session owned by cashierUserId must reject managerUserId checkout
    const wrongOwner = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: `INV-ERR-${Date.now()}`,
      p_idempotency_key: `err-owner-${crypto.randomUUID()}`,
      p_warehouse_id: warehouseId,
      p_cash_session_id: cashSessionId,
      p_customer_id: null,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 25,
      p_total_usd: 25,
      p_total_khr: 102500,
      p_notes: '',
      p_seller_id: managerUserId,
      p_seller_name: 'Wrong Owner',
      p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 25, amountUsd: 25 }],
    });
    expect(wrongOwner.error?.message).toMatch(/AUTH_FORBIDDEN|session/i);

    // 2. Quantity > 10 must reject with STOCK_INSUFFICIENT
    const overStock = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: `INV-STK-${Date.now()}`,
      p_idempotency_key: `err-stock-${crypto.randomUUID()}`,
      p_warehouse_id: warehouseId,
      p_cash_session_id: cashSessionId,
      p_customer_id: null,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 2475,
      p_total_usd: 2475,
      p_total_khr: 10147500,
      p_notes: '',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 99, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 2475, amountUsd: 2475 }],
    });
    expect(overStock.error?.message).toContain('STOCK_INSUFFICIENT');

    // 3. Valid checkout deducts 2 pcs -> balance 8, and replay with same idempotencyKey returns same saleId
    const first = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: `INV-OK-${Date.now()}`,
      p_idempotency_key: idempKey,
      p_warehouse_id: warehouseId,
      p_cash_session_id: cashSessionId,
      p_customer_id: customerId,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 50,
      p_total_usd: 50,
      p_total_khr: 205000,
      p_notes: 'DB test checkout',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 2, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 20, amountUsd: 20 }],
    });
    expect(first.error).toBeNull();
    const saleId = first.data as string;

    const replay = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: `INV-REPLAY-${Date.now()}`,
      p_idempotency_key: idempKey,
      p_warehouse_id: warehouseId,
      p_cash_session_id: cashSessionId,
      p_customer_id: customerId,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 50,
      p_total_usd: 50,
      p_total_khr: 205000,
      p_notes: 'Replay',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 2, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 20, amountUsd: 20 }],
    });
    expect(replay.data).toBe(saleId);
    expect(await getStockBalance('AVAILABLE')).toBe(8);

    // 4. Return 1 AVAILABLE unit with $25 debt reduction -> AVAILABLE=9, remaining sale outstanding=$5
    const { data: saleItems } = await admin
      .from('sale_items')
      .select('id')
      .eq('sale_id', saleId);
    const saleItemId = saleItems![0]!.id as string;

    const retRes = await admin.rpc('create_sales_return_atomic', {
      p_return_number: `RET-DBT-${Date.now()}`,
      p_sale_id: saleId,
      p_cash_session_id: cashSessionId,
      p_reason: 'Customer returned 1 unit',
      p_fx_rate_snapshot: 4100,
      p_items: [
        {
          saleItemId,
          stockCondition: 'AVAILABLE',
          quantityPcs: 1,
          refundUsd: 0,
          debtReductionUsd: 25,
        },
      ],
      p_actor_user_id: cashierUserId,
    });
    expect(retRes.error).toBeNull();
    expect(await getStockBalance('AVAILABLE')).toBe(9);

    // 5. create_unified_payment_atomic & reverse_unified_payment_atomic
    // Note: Supplier disbursement RBAC (`payments.supplier.create` / `canDisburseSupplierPayment`)
    // is enforced in the Express route (`src/modules/finance/routes.ts` POST /payments) rather than inside SQL.
    const todayIso = new Date().toISOString().slice(0, 10);

    // 5a. Overpayment ($100 vs $5 outstanding) is rejected
    const overPay = await admin.rpc('create_unified_payment_atomic', {
      p_payment_number: `PAY-ERR-${Date.now()}`,
      p_idempotency_key: `pay-over-${crypto.randomUUID()}`,
      p_payment_direction: 'INBOUND',
      p_payment_scope: 'CUSTOMER_RECEIPT',
      p_customer_id: customerId,
      p_supplier_id: null,
      p_cash_session_id: cashSessionId,
      p_payment_date: todayIso,
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_notes: 'Overpayment test',
      p_tenders: [{ paymentMethodId: cashMethodId, currencyCode: 'USD', amountOriginal: 100, amountUsd: 100, referenceNo: '', notes: '' }],
      p_allocations: [{ saleId, allocatedUsd: 100 }],
      p_actor_user_id: cashierUserId,
    });
    expect(overPay.error?.message).toContain('OVERPAYMENT_FORBIDDEN');

    // 5b. Partial payment ($2 on $5 outstanding) reduces outstanding to $3
    const partialPay = await admin.rpc('create_unified_payment_atomic', {
      p_payment_number: `PAY-PART-${Date.now()}`,
      p_idempotency_key: `pay-part-${crypto.randomUUID()}`,
      p_payment_direction: 'INBOUND',
      p_payment_scope: 'CUSTOMER_RECEIPT',
      p_customer_id: customerId,
      p_supplier_id: null,
      p_cash_session_id: cashSessionId,
      p_payment_date: todayIso,
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_notes: 'Partial settlement',
      p_tenders: [{ paymentMethodId: cashMethodId, currencyCode: 'USD', amountOriginal: 2, amountUsd: 2, referenceNo: '', notes: '' }],
      p_allocations: [{ saleId, allocatedUsd: 2 }],
      p_actor_user_id: cashierUserId,
    });
    expect(partialPay.error).toBeNull();
    const partialPayId = partialPay.data as string;

    const { data: saleAfterPartial } = await admin
      .from('sales')
      .select('outstanding_usd, paid_usd, status')
      .eq('id', saleId)
      .single();
    expect(Number(saleAfterPartial?.outstanding_usd)).toBe(3);
    expect(Number(saleAfterPartial?.paid_usd)).toBe(22);
    expect(saleAfterPartial?.status).toBe('PARTIAL_PAID');

    // 5c. Reversing partial payment restores outstanding ($5) and customer balance
    const { data: custBeforeRev } = await admin
      .from('customers')
      .select('outstanding_balance_usd')
      .eq('id', customerId)
      .single();
    const revRes = await admin.rpc('reverse_unified_payment_atomic', {
      p_payment_id: partialPayId,
      p_reason: 'DB test payment reversal',
      p_actor_user_id: managerUserId,
    });
    expect(revRes.error).toBeNull();

    const { data: saleAfterRev } = await admin
      .from('sales')
      .select('outstanding_usd, paid_usd')
      .eq('id', saleId)
      .single();
    expect(Number(saleAfterRev?.outstanding_usd)).toBe(5);
    expect(Number(saleAfterRev?.paid_usd)).toBe(20);

    const { data: custAfterRev } = await admin
      .from('customers')
      .select('outstanding_balance_usd')
      .eq('id', customerId)
      .single();
    expect(Number(custAfterRev?.outstanding_balance_usd)).toBe(
      Number(custBeforeRev?.outstanding_balance_usd) + 2,
    );

    // 5d. Settle full remaining $5 -> COMPLETED, paid_usd = 25, outstanding_usd = 0
    const exactPay = await admin.rpc('create_unified_payment_atomic', {
      p_payment_number: `PAY-OK-${Date.now()}`,
      p_idempotency_key: `pay-ok-${crypto.randomUUID()}`,
      p_payment_direction: 'INBOUND',
      p_payment_scope: 'CUSTOMER_RECEIPT',
      p_customer_id: customerId,
      p_supplier_id: null,
      p_cash_session_id: cashSessionId,
      p_payment_date: todayIso,
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_notes: 'Settle remaining balance',
      p_tenders: [{ paymentMethodId: cashMethodId, currencyCode: 'USD', amountOriginal: 5, amountUsd: 5, referenceNo: '', notes: '' }],
      p_allocations: [{ saleId, allocatedUsd: 5 }],
      p_actor_user_id: cashierUserId,
    });
    expect(exactPay.error).toBeNull();

    const { data: settledSale } = await admin
      .from('sales')
      .select('outstanding_usd, paid_usd, status')
      .eq('id', saleId)
      .single();
    expect(Number(settledSale?.outstanding_usd)).toBe(0);
    expect(Number(settledSale?.paid_usd)).toBe(25);
    expect(settledSale?.status).toBe('COMPLETED');

    // 6. create_sales_return_atomic invariants on remaining 1 unit ($25 paid)
    // 6a. returned_qty_pcs cannot exceed sold qty (1 of 2 already returned)
    const overQtyRet = await admin.rpc('create_sales_return_atomic', {
      p_return_number: `RET-QTY-${Date.now()}`,
      p_sale_id: saleId,
      p_cash_session_id: cashSessionId,
      p_reason: 'Over-return qty test',
      p_fx_rate_snapshot: 4100,
      p_items: [{ saleItemId, stockCondition: 'AVAILABLE', quantityPcs: 2, refundUsd: 0, debtReductionUsd: 0 }],
      p_actor_user_id: cashierUserId,
    });
    expect(overQtyRet.error?.message).toContain('OVER_RETURN_FORBIDDEN');

    // 6b. Refund cannot exceed cumulative paid_usd ($100 > $25 paid)
    const overRefundRet = await admin.rpc('create_sales_return_atomic', {
      p_return_number: `RET-REF-${Date.now()}`,
      p_sale_id: saleId,
      p_cash_session_id: cashSessionId,
      p_reason: 'Over-refund test',
      p_fx_rate_snapshot: 4100,
      p_items: [{ saleItemId, stockCondition: 'AVAILABLE', quantityPcs: 1, refundUsd: 100, debtReductionUsd: 0 }],
      p_actor_user_id: cashierUserId,
    });
    expect(overRefundRet.error?.message).toContain('OVERPAYMENT_FORBIDDEN');

    // 6c. Cash refund requires an OPEN cash session owned by p_actor_user_id
    const nullSessionRet = await admin.rpc('create_sales_return_atomic', {
      p_return_number: `RET-NUL-${Date.now()}`,
      p_sale_id: saleId,
      p_cash_session_id: null,
      p_reason: 'Missing cash session test',
      p_fx_rate_snapshot: 4100,
      p_items: [{ saleItemId, stockCondition: 'DAMAGED', quantityPcs: 1, refundUsd: 10, debtReductionUsd: 0 }],
      p_actor_user_id: cashierUserId,
    });
    expect(nullSessionRet.error?.message).toContain('VALIDATION_FAILED');

    const wrongOwnerSessionRet = await admin.rpc('create_sales_return_atomic', {
      p_return_number: `RET-OWN-${Date.now()}`,
      p_sale_id: saleId,
      p_cash_session_id: cashSessionId,
      p_reason: 'Wrong cash session owner test',
      p_fx_rate_snapshot: 4100,
      p_items: [{ saleItemId, stockCondition: 'DAMAGED', quantityPcs: 1, refundUsd: 10, debtReductionUsd: 0 }],
      p_actor_user_id: managerUserId,
    });
    expect(wrongOwnerSessionRet.error?.message).toContain('AUTH_FORBIDDEN');

    // 6d. Valid DAMAGED return with cash refund routes stock ONLY to DAMAGED, leaving AVAILABLE at 9
    const damagedRet = await admin.rpc('create_sales_return_atomic', {
      p_return_number: `RET-DMG-${Date.now()}`,
      p_sale_id: saleId,
      p_cash_session_id: cashSessionId,
      p_reason: 'Defective unit returned',
      p_fx_rate_snapshot: 4100,
      p_items: [{ saleItemId, stockCondition: 'DAMAGED', quantityPcs: 1, refundUsd: 10, debtReductionUsd: 0 }],
      p_actor_user_id: cashierUserId,
    });
    expect(damagedRet.error).toBeNull();
    expect(await getStockBalance('DAMAGED')).toBe(1);
    expect(await getStockBalance('AVAILABLE')).toBe(9);
  });

  it('enforces P0 COD pending inspection isolation, non-owner confirmation, DAMAGED target, and strict idempotency', async () => {
    // 1. First COD invoice -> RETURN_PENDING -> seller rejected -> keeper confirms AVAILABLE -> replay idempotent
    const codSaleRes = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: `COD-DBT1-${Date.now()}`,
      p_idempotency_key: `cod1-${crypto.randomUUID()}`,
      p_warehouse_id: warehouseId,
      p_cash_session_id: null,
      p_customer_id: customerId,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 25,
      p_total_usd: 25,
      p_total_khr: 102500,
      p_notes: 'COD test 1',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [],
      p_is_cod: true,
      p_courier_name: 'J&T',
      p_shipping_provider_id: null,
      p_recipient_name: 'COD Recipient 1',
      p_recipient_phone: '012999888',
      p_recipient_address: 'Phnom Penh',
    });
    expect(codSaleRes.error).toBeNull();
    const codSaleId = codSaleRes.data as string;
    expect(await getStockBalance('AVAILABLE')).toBe(8);

    const { data: codItems } = await admin
      .from('sale_items')
      .select('id')
      .eq('sale_id', codSaleId);

    const pendingRes = await admin.rpc('create_cod_pending_return_atomic', {
      p_return_number: `CODRET1-${Date.now()}`,
      p_sale_id: codSaleId,
      p_reason: 'Customer unreachable',
      p_fx_rate_snapshot: 4100,
      p_items: [{ saleItemId: codItems![0]!.id, quantityPcs: 1, debtReductionUsd: 25 }],
      p_actor_user_id: cashierUserId,
    });
    expect(pendingRes.error).toBeNull();
    expect(await getStockBalance('AVAILABLE')).toBe(8);
    expect(await getStockBalance('RETURN_PENDING')).toBe(1);

    // Invoice seller cannot confirm own COD return without admin role
    const selfConfirm = await admin.rpc('confirm_cod_return_atomic', {
      p_sale_id: codSaleId,
      p_target_condition: 'AVAILABLE',
      p_notes: 'Cashier self confirm attempt',
      p_actor_user_id: cashierUserId,
    });
    expect(selfConfirm.error?.message).toContain('SELF_APPROVAL_FORBIDDEN');

    // Non-owner stock_keeper confirms AVAILABLE -> RETURN_PENDING (0), AVAILABLE (9), debt cleared
    const keeperConfirm = await admin.rpc('confirm_cod_return_atomic', {
      p_sale_id: codSaleId,
      p_target_condition: 'AVAILABLE',
      p_notes: 'Checked good condition in warehouse',
      p_actor_user_id: stockKeeperUserId,
    });
    expect(keeperConfirm.error).toBeNull();
    const firstRow = Array.isArray(keeperConfirm.data) ? keeperConfirm.data[0] : keeperConfirm.data;
    expect(firstRow?.idempotent_replay).toBe(false);
    expect(await getStockBalance('AVAILABLE')).toBe(9);
    expect(await getStockBalance('RETURN_PENDING')).toBe(0);

    // Repeat confirm_cod_return_atomic must be idempotent (no double stock move, no double debt clear)
    const { data: custBeforeReplay } = await admin
      .from('customers')
      .select('outstanding_balance_usd')
      .eq('id', customerId)
      .single();

    const replayConfirm = await admin.rpc('confirm_cod_return_atomic', {
      p_sale_id: codSaleId,
      p_target_condition: 'AVAILABLE',
      p_notes: 'Duplicate confirm click',
      p_actor_user_id: stockKeeperUserId,
    });
    expect(replayConfirm.error).toBeNull();
    const replayRow = Array.isArray(replayConfirm.data) ? replayConfirm.data[0] : replayConfirm.data;
    expect(replayRow?.idempotent_replay).toBe(true);
    expect(await getStockBalance('AVAILABLE')).toBe(9);
    expect(await getStockBalance('RETURN_PENDING')).toBe(0);

    const { data: custAfterReplay } = await admin
      .from('customers')
      .select('outstanding_balance_usd')
      .eq('id', customerId)
      .single();
    expect(Number(custAfterReplay?.outstanding_balance_usd)).toBe(
      Number(custBeforeReplay?.outstanding_balance_usd),
    );

    // 2. Second COD invoice -> RETURN_PENDING -> keeper confirms DAMAGED -> DAMAGED=2, AVAILABLE=8
    const codSaleRes2 = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: `COD-DBT2-${Date.now()}`,
      p_idempotency_key: `cod2-${crypto.randomUUID()}`,
      p_warehouse_id: warehouseId,
      p_cash_session_id: null,
      p_customer_id: customerId,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 25,
      p_total_usd: 25,
      p_total_khr: 102500,
      p_notes: 'COD test 2 (damaged)',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [],
      p_is_cod: true,
      p_courier_name: 'J&T',
      p_shipping_provider_id: null,
      p_recipient_name: 'COD Recipient 2',
      p_recipient_phone: '012777666',
      p_recipient_address: 'Phnom Penh',
    });
    expect(codSaleRes2.error).toBeNull();
    const codSaleId2 = codSaleRes2.data as string;
    expect(await getStockBalance('AVAILABLE')).toBe(8);

    const { data: codItems2 } = await admin
      .from('sale_items')
      .select('id')
      .eq('sale_id', codSaleId2);

    const pendingRes2 = await admin.rpc('create_cod_pending_return_atomic', {
      p_return_number: `CODRET2-${Date.now()}`,
      p_sale_id: codSaleId2,
      p_reason: 'Damaged in transit',
      p_fx_rate_snapshot: 4100,
      p_items: [{ saleItemId: codItems2![0]!.id, quantityPcs: 1, debtReductionUsd: 25 }],
      p_actor_user_id: cashierUserId,
    });
    expect(pendingRes2.error).toBeNull();

    const damagedConfirm = await admin.rpc('confirm_cod_return_atomic', {
      p_sale_id: codSaleId2,
      p_target_condition: 'DAMAGED',
      p_notes: 'Box crushed on return',
      p_actor_user_id: stockKeeperUserId,
    });
    expect(damagedConfirm.error).toBeNull();
    expect(await getStockBalance('RETURN_PENDING')).toBe(0);
    expect(await getStockBalance('DAMAGED')).toBe(2);
    expect(await getStockBalance('AVAILABLE')).toBe(8);
  });

  it('serializes concurrent confirm_pos_checkout calls, prevents overselling under race, and locks bootstrap guard', async () => {
    // 1. Two parallel confirm_pos_checkout calls with SAME idempotency key -> same saleId, single deduction (8 -> 7)
    const sharedKey = `race-idemp-${crypto.randomUUID()}`;
    const makeCheckoutPayload = (invoiceNo: string, idempKey: string, qty: number) => ({
      p_invoice_number: invoiceNo,
      p_idempotency_key: idempKey,
      p_warehouse_id: warehouseId,
      p_cash_session_id: cashSessionId,
      p_customer_id: null,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: qty * 25,
      p_total_usd: qty * 25,
      p_total_khr: qty * 102500,
      p_notes: 'Concurrency test',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: qty, unitPriceUsd: 25, unitPriceKhr: 102500 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: qty * 25, amountUsd: qty * 25 }],
    });

    const [same1, same2] = await Promise.all([
      admin.rpc('confirm_pos_checkout', makeCheckoutPayload(`INV-RACE-A-${Date.now()}`, sharedKey, 1)),
      admin.rpc('confirm_pos_checkout', makeCheckoutPayload(`INV-RACE-B-${Date.now()}`, sharedKey, 1)),
    ]);
    expect(same1.error).toBeNull();
    expect(same2.error).toBeNull();
    expect(same1.data).toBeTruthy();
    expect(same1.data).toBe(same2.data);
    expect(await getStockBalance('AVAILABLE')).toBe(7);

    // 2. Two parallel checkouts each requesting 5 pcs when only 7 remain -> exactly 1 succeeds, 1 fails STOCK_INSUFFICIENT
    const [ov1, ov2] = await Promise.all([
      admin.rpc('confirm_pos_checkout', makeCheckoutPayload(`INV-OV1-${Date.now()}`, `race-ov1-${crypto.randomUUID()}`, 5)),
      admin.rpc('confirm_pos_checkout', makeCheckoutPayload(`INV-OV2-${Date.now()}`, `race-ov2-${crypto.randomUUID()}`, 5)),
    ]);
    const ovResults = [ov1, ov2];
    expect(ovResults.filter((r) => !r.error && Boolean(r.data))).toHaveLength(1);
    expect(ovResults.filter((r) => r.error?.message?.includes('STOCK_INSUFFICIENT'))).toHaveLength(1);
    expect(await getStockBalance('AVAILABLE')).toBe(2);

    // 3. Concurrent claim_admin_bootstrap_guard('ACQUIRE') allows at most 1 acquisition when 0 admins exist,
    //    and rejects all acquisitions with AUTH_FORBIDDEN once an active admin exists
    if (bootstrapRaceRanWithZeroAdmins) {
      expect(bootstrapRaceSuccessCount).toBe(1);
      expect(bootstrapRaceForbiddenCount).toBe(1);
    }

    const [boot1, boot2] = await Promise.all([
      admin.rpc('claim_admin_bootstrap_guard', { p_action: 'ACQUIRE', p_user_id: null }),
      admin.rpc('claim_admin_bootstrap_guard', { p_action: 'ACQUIRE', p_user_id: null }),
    ]);
    const bootSuccesses = [boot1, boot2].filter((r) => !r.error && r.data === true).length;
    expect(bootSuccesses).toBeLessThanOrEqual(1);
    expect(boot1.error?.message).toContain('AUTH_FORBIDDEN');
    expect(boot2.error?.message).toContain('AUTH_FORBIDDEN');
  });

  it('enforces approve_purchase_order admin vs non-admin self-approval, threshold cap, and user_sessions unique index', async () => {
    const createPo = async (actorId: string, totalUsd: number): Promise<string> => {
      const { data, error } = await admin
        .from('purchase_orders')
        .insert({
          po_number: `PO-DBT-${crypto.randomUUID().slice(0, 8)}`,
          supplier_id: supplierId,
          currency_code: 'USD',
          fx_rate_snapshot: 4100,
          subtotal_usd: totalUsd,
          status: 'SUBMITTED',
          created_by: actorId,
        })
        .select('id')
        .single();
      if (error || !data) throw new Error(`Failed creating PO: ${error?.message}`);
      return data.id as string;
    };

    // 1. Non-admin self-approval fails
    const mgrPoId = await createPo(managerUserId, 100);
    const mgrSelf = await admin.rpc('approve_purchase_order', {
      p_po_id: mgrPoId,
      p_actor_user_id: managerUserId,
    });
    expect(mgrSelf.error?.message).toContain('SELF_APPROVAL_FORBIDDEN');

    // 2. Admin self-approval succeeds when threshold is NULL (disabled)
    await admin.from('system_settings').update({ self_approval_threshold_usd: null }).eq('id', 1);
    const adminPoNull = await createPo(adminUserId, 100);
    const adminSelfOk = await admin.rpc('approve_purchase_order', {
      p_po_id: adminPoNull,
      p_actor_user_id: adminUserId,
    });
    expect(adminSelfOk.error).toBeNull();

    // 3. When threshold = $50: $100 PO fails with SELF_APPROVAL_THRESHOLD_EXCEEDED, $50 PO succeeds
    await admin.from('system_settings').update({ self_approval_threshold_usd: 50 }).eq('id', 1);
    const adminPoOver = await createPo(adminUserId, 100);
    const adminSelfOver = await admin.rpc('approve_purchase_order', {
      p_po_id: adminPoOver,
      p_actor_user_id: adminUserId,
    });
    expect(adminSelfOver.error?.message).toContain('SELF_APPROVAL_THRESHOLD_EXCEEDED');

    const adminPoAtCap = await createPo(adminUserId, 50);
    const adminSelfAtCap = await admin.rpc('approve_purchase_order', {
      p_po_id: adminPoAtCap,
      p_actor_user_id: adminUserId,
    });
    expect(adminSelfAtCap.error).toBeNull();

    // 4. user_sessions active unique index prevents duplicate unrevoked (user_id, auth_session_id)
    const authSessId = `sess-unique-${crypto.randomUUID()}`;
    const firstSess = await admin.from('user_sessions').insert({
      user_id: adminUserId,
      auth_session_id: authSessId,
      revoked_at: null,
    });
    expect(firstSess.error).toBeNull();

    const dupSess = await admin.from('user_sessions').insert({
      user_id: adminUserId,
      auth_session_id: authSessId,
      revoked_at: null,
    });
    expect(dupSess.error?.code).toBe('23505');
  });
});
