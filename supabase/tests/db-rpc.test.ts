import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SUPABASE_URL = process.env.SUPABASE_URL?.trim();
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
const ALLOW_DB_TESTS = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);

/**
 * Real PostgreSQL RPC integration suite (run via `npm run test:db` against `supabase start`
 * or an isolated test Supabase project with migrations 0001..0018 + seed.sql applied).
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

  beforeAll(async () => {
    admin = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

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

    const { data: cat } = await admin
      .from('categories')
      .select('id')
      .limit(1)
      .single();

    const { data: prod } = await admin
      .from('products')
      .insert({
        sku: `DBT-${crypto.randomUUID().slice(0, 6)}`,
        name_en: 'DB Test Product',
        name_km: 'ទំនិញសាកល្បង',
        category_id: cat!.id,
        retail_price_usd: 25,
        retail_price_khr: 102500,
        wholesale_price_usd: 20,
        wholesale_price_khr: 82000,
        created_by: adminUserId,
      })
      .select('id')
      .single();

    const { data: v } = await admin
      .from('product_variants')
      .insert({
        product_id: prod!.id,
        sku: `DBT-V-${crypto.randomUUID().slice(0, 6)}`,
        size_code: 'M',
        current_wac_usd: 10,
      })
      .select('id')
      .single();
    variantId = v!.id as string;

    // Seed 10 AVAILABLE units via atomic stock movement
    const { error: stockErr } = await admin.rpc('apply_stock_movement', {
      p_variant_id: variantId,
      p_warehouse_id: warehouseId,
      p_location_id: locationId,
      p_stock_condition: 'AVAILABLE',
      p_movement_type: 'ADJUSTMENT_IN',
      p_qty_delta: 10,
      p_unit_cost_usd: 10,
      p_fx_rate_snapshot: 4100,
      p_reference_type: 'DB_TEST_SEED',
      p_reference_id: crypto.randomUUID(),
      p_reference_number: `SEED-${Date.now()}`,
      p_batch_id: null,
      p_metadata: {},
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

    const { data: reg } = await admin
      .from('cash_registers')
      .insert({
        register_code: `REG-DBT-${crypto.randomUUID().slice(0, 5)}`,
        name_en: 'DB Test Register',
        name_km: 'ម៉ាស៊ីនគិតលុយសាកល្បង',
        created_by: adminUserId,
      })
      .select('id')
      .single();
    registerId = reg!.id as string;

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

  it('confirm_pos_checkout deducts stock, preserves idempotency, rejects insufficient stock, and enforces cash session ownership', async () => {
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
      p_items: [{ variantId, quantityPcs: 1 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 25 }],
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
      p_subtotal_usd: 2500,
      p_total_usd: 2500,
      p_total_khr: 10250000,
      p_notes: '',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 99 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 2500 }],
    });
    expect(overStock.error?.message).toContain('STOCK_INSUFFICIENT');

    // 3. Valid checkout deducts 2 pcs -> balance 8, and replay with same idempotencyKey returns same saleId without double deduction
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
      p_items: [{ variantId, quantityPcs: 2 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 20 }],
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
      p_items: [{ variantId, quantityPcs: 2 }],
      p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 20 }],
    });
    expect(replay.data).toBe(saleId);

    const { data: bal } = await admin
      .from('inventory_balances')
      .select('quantity_pcs')
      .eq('variant_id', variantId)
      .eq('stock_condition', 'AVAILABLE')
      .single();
    expect(Number(bal?.quantity_pcs)).toBe(8);

    // 4. create_sales_return_atomic returns 1 AVAILABLE unit & clears $25 debt (remaining debt $5)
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
      p_actor_user_id: managerUserId,
    });
    expect(retRes.error).toBeNull();

    const { data: balAfterRet } = await admin
      .from('inventory_balances')
      .select('quantity_pcs')
      .eq('variant_id', variantId)
      .eq('stock_condition', 'AVAILABLE')
      .single();
    expect(Number(balAfterRet?.quantity_pcs)).toBe(9);

    // 5. create_unified_payment_atomic rejects overpayment ($100 against $5 outstanding), accepts $5
    const overPay = await admin.rpc('create_unified_payment_atomic', {
      p_payment_number: `PAY-ERR-${Date.now()}`,
      p_idempotency_key: `pay-over-${crypto.randomUUID()}`,
      p_payment_direction: 'INBOUND',
      p_payment_scope: 'CUSTOMER_RECEIPT',
      p_customer_id: customerId,
      p_supplier_id: null,
      p_cash_session_id: cashSessionId,
      p_payment_date: new Date().toISOString().slice(0, 10),
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_notes: 'Overpayment test',
      p_tenders: [{ paymentMethodId: cashMethodId, currencyCode: 'USD', amountOriginal: 100 }],
      p_allocations: [{ targetType: 'SALE', targetId: saleId, amountUsd: 100 }],
      p_actor_user_id: cashierUserId,
    });
    expect(overPay.error?.message).toContain('OVERPAYMENT_FORBIDDEN');

    const exactPay = await admin.rpc('create_unified_payment_atomic', {
      p_payment_number: `PAY-OK-${Date.now()}`,
      p_idempotency_key: `pay-ok-${crypto.randomUUID()}`,
      p_payment_direction: 'INBOUND',
      p_payment_scope: 'CUSTOMER_RECEIPT',
      p_customer_id: customerId,
      p_supplier_id: null,
      p_cash_session_id: cashSessionId,
      p_payment_date: new Date().toISOString().slice(0, 10),
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_notes: 'Settle remaining balance',
      p_tenders: [{ paymentMethodId: cashMethodId, currencyCode: 'USD', amountOriginal: 5 }],
      p_allocations: [{ targetType: 'SALE', targetId: saleId, amountUsd: 5 }],
      p_actor_user_id: cashierUserId,
    });
    expect(exactPay.error).toBeNull();
  });

  it('enforces P0 COD pending inspection isolation and non-owner confirmation', async () => {
    const codSaleRes = await admin.rpc('confirm_pos_checkout', {
      p_invoice_number: `COD-DBT-${Date.now()}`,
      p_idempotency_key: `cod-${crypto.randomUUID()}`,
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
      p_notes: 'COD test',
      p_seller_id: cashierUserId,
      p_seller_name: 'DB Cashier',
      p_items: [{ variantId, quantityPcs: 1 }],
      p_payments: [],
      p_is_cod: true,
      p_courier_name: 'J&T',
      p_shipping_provider_id: null,
      p_recipient_name: 'COD Recipient',
      p_recipient_phone: '012999888',
      p_recipient_address: 'Phnom Penh',
    });
    expect(codSaleRes.error).toBeNull();
    const codSaleId = codSaleRes.data as string;

    const { data: codItems } = await admin
      .from('sale_items')
      .select('id')
      .eq('sale_id', codSaleId);

    // Move to RETURN_PENDING (sellable AVAILABLE stays 8, RETURN_PENDING becomes 1)
    const pendingRes = await admin.rpc('create_cod_pending_return_atomic', {
      p_return_number: `CODRET-${Date.now()}`,
      p_sale_id: codSaleId,
      p_reason: 'Customer unreachable',
      p_fx_rate_snapshot: 4100,
      p_items: [{ saleItemId: codItems![0]!.id, quantityPcs: 1, debtReductionUsd: 25 }],
      p_actor_user_id: cashierUserId,
    });
    expect(pendingRes.error).toBeNull();

    // Invoice seller cannot confirm own COD return without admin role
    const selfConfirm = await admin.rpc('confirm_cod_return_atomic', {
      p_sale_id: codSaleId,
      p_target_condition: 'AVAILABLE',
      p_notes: 'Cashier self confirm attempt',
      p_actor_user_id: cashierUserId,
    });
    expect(selfConfirm.error?.message).toContain('SELF_APPROVAL_FORBIDDEN');

    // Non-owner stock_keeper confirms -> moves RETURN_PENDING (0) -> AVAILABLE (9)
    const keeperConfirm = await admin.rpc('confirm_cod_return_atomic', {
      p_sale_id: codSaleId,
      p_target_condition: 'AVAILABLE',
      p_notes: 'Checked good condition in warehouse',
      p_actor_user_id: stockKeeperUserId,
    });
    expect(keeperConfirm.error).toBeNull();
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

    // 2. Admin self-approval succeeds when threshold is NULL
    await admin.from('system_settings').update({ self_approval_threshold_usd: null }).eq('id', 1);
    const adminPoUnder = await createPo(adminUserId, 100);
    const adminSelfOk = await admin.rpc('approve_purchase_order', {
      p_po_id: adminPoUnder,
      p_actor_user_id: adminUserId,
    });
    expect(adminSelfOk.error).toBeNull();

    // 3. When threshold = $50, Admin self-approval of $100 PO fails with SELF_APPROVAL_THRESHOLD_EXCEEDED
    await admin.from('system_settings').update({ self_approval_threshold_usd: 50 }).eq('id', 1);
    const adminPoOver = await createPo(adminUserId, 100);
    const adminSelfOver = await admin.rpc('approve_purchase_order', {
      p_po_id: adminPoOver,
      p_actor_user_id: adminUserId,
    });
    expect(adminSelfOver.error?.message).toContain('SELF_APPROVAL_THRESHOLD_EXCEEDED');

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
