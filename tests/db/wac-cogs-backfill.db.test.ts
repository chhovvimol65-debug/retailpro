import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALLOW_ANON_DB_TESTS,
  ALLOW_DB_TESTS,
  cleanupDbTestUsers,
  createAnonClient,
  createAuthedUserClient,
  createDbTestUser,
  createRegisterAndOpenSession,
  createSeededVariant,
  createServiceRoleClient,
  type DbBaseContext,
  ensureBaseCatalogAndSeedData,
  getVariantStock,
} from './helpers';

describe.skipIf(!ALLOW_DB_TESTS)(
  'Real Postgres DB: Migrations 0041 & 0042 (WAC Sync, COGS Fallback, Concurrent Movements & Backfill Safety)',
  () => {
    let admin: SupabaseClient;
    let anonClient: SupabaseClient;
    let authedAdminClient: SupabaseClient;
    const createdUserIds: string[] = [];
    let base: DbBaseContext;
    let adminUserId = '';
    let cashierUserId = '';
    let cashSessionId = '';

    beforeAll(async () => {
      admin = createServiceRoleClient();
      base = await ensureBaseCatalogAndSeedData(admin);
      const adminUser = await createDbTestUser(admin, 'admin', 'wac41_adm', createdUserIds);
      const cashierUser = await createDbTestUser(admin, 'cashier', 'wac41_csh', createdUserIds);
      adminUserId = adminUser.userId;
      cashierUserId = cashierUser.userId;

      const sess = await createRegisterAndOpenSession(admin, base.warehouseId, cashierUserId);
      cashSessionId = sess.cashSessionId;

      if (ALLOW_ANON_DB_TESTS) {
        anonClient = createAnonClient();
        const signInRes = await anonClient.auth.signInWithPassword({
          email: adminUser.email,
          password: adminUser.password,
        });
        if (signInRes.error || !signInRes.data.session?.access_token) {
          throw new Error(`Failed signing in admin test user: ${signInRes.error?.message}`);
        }
        authedAdminClient = createAuthedUserClient(signInRes.data.session.access_token);
      }
    });

    afterAll(async () => {
      await cleanupDbTestUsers(admin, createdUserIds);
    });

    async function createEmptyVariant(initialWacUsd = 0): Promise<string> {
      const unique = crypto.randomUUID().slice(0, 8).toUpperCase();
      const { data: prod, error: prodErr } = await admin
        .from('products')
        .insert({
          sku: `P41-${unique}`,
          name_en: `WAC 0041 Product ${unique}`,
          name_km: `ផលិតផល ${unique}`,
          category_id: base.categoryId,
          default_warehouse_id: base.warehouseId,
          default_location_id: base.locationId,
          retail_price_usd: 40,
          wholesale_price_usd: 30,
          is_active: true,
        })
        .select('id')
        .single();
      if (prodErr || !prod) throw new Error(`Failed creating product: ${prodErr?.message}`);

      const { data: variant, error: varErr } = await admin
        .from('product_variants')
        .insert({
          product_id: prod.id,
          sku: `P41-${unique}-BLK-M`,
          color_id: base.colorId,
          size_id: base.sizeId,
          current_wac_usd: initialWacUsd,
          is_active: true,
        })
        .select('id')
        .single();
      if (varErr || !variant) throw new Error(`Failed creating variant: ${varErr?.message}`);
      return String(variant.id);
    }

    it('updates product_variants.current_wac_usd and inventory_balances.wac_usd_snapshot on OPENING_STOCK, ADJUSTMENT_IN, and COUNT_SURPLUS with positive cost', async () => {
      // 1. OPENING_STOCK sets initial WAC
      const varOpening = await createEmptyVariant(0);
      const openRes = await admin.rpc('apply_stock_movement', {
        p_variant_id: varOpening,
        p_warehouse_id: base.warehouseId,
        p_location_id: base.locationId,
        p_stock_condition: 'AVAILABLE',
        p_movement_type: 'OPENING_STOCK',
        p_quantity_delta_pcs: 10,
        p_unit_cost_usd_snapshot: 12.5,
        p_fx_rate_snapshot: 4100,
        p_reference_type: 'OPENING_STOCK',
        p_reference_id: crypto.randomUUID(),
        p_reference_number: 'OPEN-41-1',
        p_reason_id: null,
        p_reason_snapshot: {},
        p_notes: 'Opening stock with cost',
        p_actor_user_id: adminUserId,
      });
      expect(openRes.error).toBeNull();

      const { data: pv1 } = await admin
        .from('product_variants')
        .select('current_wac_usd')
        .eq('id', varOpening)
        .single();
      const { data: ib1 } = await admin
        .from('inventory_balances')
        .select('wac_usd_snapshot, quantity_pcs')
        .eq('variant_id', varOpening)
        .eq('warehouse_id', base.warehouseId)
        .eq('location_id', base.locationId)
        .single();
      expect(Number(pv1?.current_wac_usd)).toBeCloseTo(12.5, 4);
      expect(Number(ib1?.wac_usd_snapshot)).toBeCloseTo(12.5, 4);
      expect(Number(ib1?.quantity_pcs)).toBe(10);

      // 2. ADJUSTMENT_IN recomputes weighted average: (10*12.5 + 10*15.5)/20 = 14.0
      const adjRes = await admin.rpc('apply_stock_movement', {
        p_variant_id: varOpening,
        p_warehouse_id: base.warehouseId,
        p_location_id: base.locationId,
        p_stock_condition: 'AVAILABLE',
        p_movement_type: 'ADJUSTMENT_IN',
        p_quantity_delta_pcs: 10,
        p_unit_cost_usd_snapshot: 15.5,
        p_fx_rate_snapshot: 4100,
        p_reference_type: 'STOCK_ADJUSTMENT',
        p_reference_id: crypto.randomUUID(),
        p_reference_number: 'ADJ-41-1',
        p_reason_id: null,
        p_reason_snapshot: {},
        p_notes: 'Positive cost adjustment',
        p_actor_user_id: adminUserId,
      });
      expect(adjRes.error).toBeNull();

      const { data: pv2 } = await admin
        .from('product_variants')
        .select('current_wac_usd')
        .eq('id', varOpening)
        .single();
      expect(Number(pv2?.current_wac_usd)).toBeCloseTo(14.0, 4);

      // 3. COUNT_SURPLUS recomputes weighted average: (20*14.0 + 5*19.0)/25 = 15.0
      const surplusRes = await admin.rpc('apply_stock_movement', {
        p_variant_id: varOpening,
        p_warehouse_id: base.warehouseId,
        p_location_id: base.locationId,
        p_stock_condition: 'AVAILABLE',
        p_movement_type: 'COUNT_SURPLUS',
        p_quantity_delta_pcs: 5,
        p_unit_cost_usd_snapshot: 19.0,
        p_fx_rate_snapshot: 4100,
        p_reference_type: 'STOCK_COUNT',
        p_reference_id: crypto.randomUUID(),
        p_reference_number: 'CNT-41-1',
        p_reason_id: null,
        p_reason_snapshot: {},
        p_notes: 'Count surplus with cost',
        p_actor_user_id: adminUserId,
      });
      expect(surplusRes.error).toBeNull();

      const { data: pv3 } = await admin
        .from('product_variants')
        .select('current_wac_usd')
        .eq('id', varOpening)
        .single();
      expect(Number(pv3?.current_wac_usd)).toBeCloseTo(15.0, 4);
    });

    it('does not overwrite existing WAC when OPENING_STOCK or ADJUSTMENT_IN arrives with unit cost 0', async () => {
      const variantId = await createEmptyVariant(18.0);
      const res = await admin.rpc('apply_stock_movement', {
        p_variant_id: variantId,
        p_warehouse_id: base.warehouseId,
        p_location_id: base.locationId,
        p_stock_condition: 'AVAILABLE',
        p_movement_type: 'ADJUSTMENT_IN',
        p_quantity_delta_pcs: 4,
        p_unit_cost_usd_snapshot: 0,
        p_fx_rate_snapshot: 4100,
        p_reference_type: 'STOCK_ADJUSTMENT',
        p_reference_id: crypto.randomUUID(),
        p_reference_number: 'ADJ-ZERO-1',
        p_reason_id: null,
        p_reason_snapshot: {},
        p_notes: 'Zero cost inbound should not reset WAC',
        p_actor_user_id: adminUserId,
      });
      expect(res.error).toBeNull();

      const { data: pv } = await admin
        .from('product_variants')
        .select('current_wac_usd')
        .eq('id', variantId)
        .single();
      expect(Number(pv?.current_wac_usd)).toBeCloseTo(18.0, 4);
    });

    it('handles concurrent apply_stock_movement and confirm_pos_checkout on the same variant without deadlocks', async () => {
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 20, 10);

      const tasks = [
        admin.rpc('apply_stock_movement', {
          p_variant_id: variantId,
          p_warehouse_id: base.warehouseId,
          p_location_id: base.locationId,
          p_stock_condition: 'AVAILABLE',
          p_movement_type: 'ADJUSTMENT_IN',
          p_quantity_delta_pcs: 5,
          p_unit_cost_usd_snapshot: 12,
          p_fx_rate_snapshot: 4100,
          p_reference_type: 'STOCK_ADJUSTMENT',
          p_reference_id: crypto.randomUUID(),
          p_reference_number: `CONC-ADJ-${Date.now()}`,
          p_reason_id: null,
          p_reason_snapshot: {},
          p_notes: 'Concurrent inbound',
          p_actor_user_id: adminUserId,
        }),
        admin.rpc('confirm_pos_checkout', {
          p_invoice_number: null,
          p_idempotency_key: `conc-pos-1-${crypto.randomUUID()}`,
          p_warehouse_id: base.warehouseId,
          p_cash_session_id: cashSessionId,
          p_customer_id: null,
          p_price_type: 'RETAIL',
          p_currency_code: 'USD',
          p_fx_rate_snapshot: 4100,
          p_discount_type: 'NONE',
          p_discount_value: 0,
          p_discount_usd: 0,
          p_subtotal_usd: 40,
          p_total_usd: 40,
          p_total_khr: 164000,
          p_notes: 'Concurrent sale 1',
          p_seller_id: cashierUserId,
          p_seller_name: 'Cashier',
          p_items: [{ variantId, quantityPcs: 2, unitPriceUsd: 20, unitPriceKhr: 82000 }],
          p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 40, amountUsd: 40 }],
        }),
        admin.rpc('confirm_pos_checkout', {
          p_invoice_number: null,
          p_idempotency_key: `conc-pos-2-${crypto.randomUUID()}`,
          p_warehouse_id: base.warehouseId,
          p_cash_session_id: cashSessionId,
          p_customer_id: null,
          p_price_type: 'RETAIL',
          p_currency_code: 'USD',
          p_fx_rate_snapshot: 4100,
          p_discount_type: 'NONE',
          p_discount_value: 0,
          p_discount_usd: 0,
          p_subtotal_usd: 60,
          p_total_usd: 60,
          p_total_khr: 246000,
          p_notes: 'Concurrent sale 2',
          p_seller_id: cashierUserId,
          p_seller_name: 'Cashier',
          p_items: [{ variantId, quantityPcs: 3, unitPriceUsd: 20, unitPriceKhr: 82000 }],
          p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 60, amountUsd: 60 }],
        }),
      ];

      const results = await Promise.all(tasks);
      for (const r of results) {
        expect(r.error).toBeNull();
      }

      // 20 initial + 5 adjustment - 2 - 3 = 20 pcs
      expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(20);
    });

    it('falls back to inventory_balances.wac_usd_snapshot during confirm_pos_checkout when current_wac_usd = 0 and self-heals variant WAC', async () => {
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 6, 15.25);

      // Simulate legacy drifted product_variants.current_wac_usd = 0 while balance snapshot retains 15.25
      const { error: resetErr } = await admin
        .from('product_variants')
        .update({ current_wac_usd: 0 })
        .eq('id', variantId);
      expect(resetErr).toBeNull();

      // Test 26-arg signature WITH p_recipient_fb_name
      const saleRes = await admin.rpc('confirm_pos_checkout', {
        p_invoice_number: null,
        p_idempotency_key: `fb-wac-heal-${crypto.randomUUID()}`,
        p_warehouse_id: base.warehouseId,
        p_cash_session_id: cashSessionId,
        p_customer_id: null,
        p_price_type: 'RETAIL',
        p_currency_code: 'USD',
        p_fx_rate_snapshot: 4100,
        p_discount_type: 'NONE',
        p_discount_value: 0,
        p_discount_usd: 0,
        p_subtotal_usd: 60,
        p_total_usd: 60,
        p_total_khr: 246000,
        p_notes: 'Self-heal WAC fallback test',
        p_seller_id: cashierUserId,
        p_seller_name: 'Cashier',
        p_items: [{ variantId, quantityPcs: 2, unitPriceUsd: 30, unitPriceKhr: 123000 }],
        p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 60, amountUsd: 60 }],
        p_is_cod: false,
        p_courier_name: null,
        p_shipping_provider_id: null,
        p_recipient_name: null,
        p_recipient_phone: null,
        p_recipient_address: null,
        p_recipient_fb_name: 'FB Fallback Check',
      });
      expect(saleRes.error).toBeNull();
      const saleId = saleRes.data as string;

      const { data: item } = await admin
        .from('sale_items')
        .select('cost_wac_usd_snapshot')
        .eq('sale_id', saleId)
        .eq('variant_id', variantId)
        .single();
      expect(Number(item?.cost_wac_usd_snapshot)).toBeCloseTo(15.25, 4);

      const { data: healedVar } = await admin
        .from('product_variants')
        .select('current_wac_usd')
        .eq('id', variantId)
        .single();
      expect(Number(healedVar?.current_wac_usd)).toBeCloseTo(15.25, 4);
      expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(4);
    });

    it('keeps non-zero cost snapshots untouched, links sales_return_items to sale_items, and enforces service_role-only grants', async () => {
      // Seed sale with known cost 11.50
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 10, 11.5);
      const saleRes = await admin.rpc('confirm_pos_checkout', {
        p_invoice_number: null,
        p_idempotency_key: `sr-wac-${crypto.randomUUID()}`,
        p_warehouse_id: base.warehouseId,
        p_cash_session_id: cashSessionId,
        p_customer_id: null,
        p_price_type: 'RETAIL',
        p_currency_code: 'USD',
        p_fx_rate_snapshot: 4100,
        p_discount_type: 'NONE',
        p_discount_value: 0,
        p_discount_usd: 0,
        p_subtotal_usd: 60,
        p_total_usd: 60,
        p_total_khr: 246000,
        p_notes: 'Return cost inheritance check',
        p_seller_id: cashierUserId,
        p_seller_name: 'Cashier',
        p_items: [{ variantId, quantityPcs: 2, unitPriceUsd: 30, unitPriceKhr: 123000 }],
        p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 60, amountUsd: 60 }],
      });
      expect(saleRes.error).toBeNull();
      const saleId = saleRes.data as string;

      const { data: si } = await admin
        .from('sale_items')
        .select('id, cost_wac_usd_snapshot')
        .eq('sale_id', saleId)
        .single();
      expect(Number(si?.cost_wac_usd_snapshot)).toBeCloseTo(11.5, 4);

      const retRes = await admin.rpc('create_sales_return_atomic', {
        p_return_number: null,
        p_sale_id: saleId,
        p_cash_session_id: cashSessionId,
        p_reason: 'Customer return cost test',
        p_fx_rate_snapshot: 4100,
        p_items: [{ saleItemId: si!.id, quantityPcs: 1, stockCondition: 'AVAILABLE' }],
        p_actor_user_id: adminUserId,
      });
      expect(retRes.error).toBeNull();
      const retId = retRes.data as string;

      const { data: sri } = await admin
        .from('sales_return_items')
        .select('original_cost_wac_usd_snapshot')
        .eq('sales_return_id', retId)
        .single();
      expect(Number(sri?.original_cost_wac_usd_snapshot)).toBeCloseTo(11.5, 4);

      if (ALLOW_ANON_DB_TESTS) {
        const [anonMov, authMov, anonPos, authPos] = await Promise.all([
          anonClient.rpc('apply_stock_movement', {
            p_variant_id: variantId,
            p_warehouse_id: base.warehouseId,
            p_location_id: base.locationId,
            p_stock_condition: 'AVAILABLE',
            p_movement_type: 'ADJUSTMENT_IN',
            p_quantity_delta_pcs: 1,
            p_unit_cost_usd_snapshot: 1,
            p_fx_rate_snapshot: 4100,
            p_reference_type: 'TEST',
            p_reference_id: crypto.randomUUID(),
            p_reference_number: 'SEC-0042',
            p_reason_id: null,
            p_reason_snapshot: {},
            p_notes: null,
            p_actor_user_id: adminUserId,
          }),
          authedAdminClient.rpc('apply_stock_movement', {
            p_variant_id: variantId,
            p_warehouse_id: base.warehouseId,
            p_location_id: base.locationId,
            p_stock_condition: 'AVAILABLE',
            p_movement_type: 'ADJUSTMENT_IN',
            p_quantity_delta_pcs: 1,
            p_unit_cost_usd_snapshot: 1,
            p_fx_rate_snapshot: 4100,
            p_reference_type: 'TEST',
            p_reference_id: crypto.randomUUID(),
            p_reference_number: 'SEC-0042',
            p_reason_id: null,
            p_reason_snapshot: {},
            p_notes: null,
            p_actor_user_id: adminUserId,
          }),
          anonClient.rpc('confirm_pos_checkout', {
            p_invoice_number: null,
            p_idempotency_key: 'sec-0042-anon',
            p_warehouse_id: base.warehouseId,
            p_cash_session_id: null,
            p_customer_id: null,
            p_price_type: 'RETAIL',
            p_currency_code: 'USD',
            p_fx_rate_snapshot: 4100,
            p_discount_type: 'NONE',
            p_discount_value: 0,
            p_discount_usd: 0,
            p_subtotal_usd: 10,
            p_total_usd: 10,
            p_total_khr: 41000,
            p_notes: null,
            p_seller_id: adminUserId,
            p_seller_name: 'Sec',
            p_items: [],
            p_payments: [],
          }),
          authedAdminClient.rpc('confirm_pos_checkout', {
            p_invoice_number: null,
            p_idempotency_key: 'sec-0042-auth',
            p_warehouse_id: base.warehouseId,
            p_cash_session_id: null,
            p_customer_id: null,
            p_price_type: 'RETAIL',
            p_currency_code: 'USD',
            p_fx_rate_snapshot: 4100,
            p_discount_type: 'NONE',
            p_discount_value: 0,
            p_discount_usd: 0,
            p_subtotal_usd: 10,
            p_total_usd: 10,
            p_total_khr: 41000,
            p_notes: null,
            p_seller_id: adminUserId,
            p_seller_name: 'Sec',
            p_items: [],
            p_payments: [],
          }),
        ]);
        expect(anonMov.error?.code === '42501' || /permission denied/i.test(anonMov.error?.message ?? '')).toBe(true);
        expect(authMov.error?.code === '42501' || /permission denied/i.test(authMov.error?.message ?? '')).toBe(true);
        expect(anonPos.error?.code === '42501' || /permission denied/i.test(anonPos.error?.message ?? '')).toBe(true);
        expect(authPos.error?.code === '42501' || /permission denied/i.test(authPos.error?.message ?? '')).toBe(true);
      }
    });
  },
);
