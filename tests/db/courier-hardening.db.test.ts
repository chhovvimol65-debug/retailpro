import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '@/server';
import {
  ALLOW_ANON_DB_TESTS,
  cleanupDbTestUsers,
  createAnonClient,
  createAuthedUserClient,
  createDbTestUser,
  createRegisterAndOpenSession,
  createSeededVariant,
  createServiceRoleClient,
  type DbBaseContext,
  ensureBaseCatalogAndSeedData,
  SUPABASE_ANON_KEY,
  SUPABASE_URL,
} from './helpers';

function randomJteAwb(prefix = 'J01'): string {
  const digits = Math.floor(100_000_000 + Math.random() * 900_000_000);
  return `${prefix}${digits}`;
}

describe.skipIf(!ALLOW_ANON_DB_TESTS)(
  'Real Postgres DB (Task 6): Waybill Hardening, SETTLED Trigger Guard, Settle Atomicity, Concurrency & Role Lock-Down',
  () => {
    let admin: SupabaseClient;
    let anonClient: SupabaseClient;
    let adminAuthedClient: SupabaseClient;
    let cashierAuthedClient: SupabaseClient;

    const createdUserIds: string[] = [];
    let base: DbBaseContext;
    let adminUserId = '';
    let cashierUserId = '';
    let adminAccessToken = '';
    let cashierAccessToken = '';
    let adminCashSessionId = '';
    let cashierCashSessionId = '';

    let server: Server | undefined;
    let baseUrl = '';

    beforeAll(async () => {
      process.env.VITE_SUPABASE_URL = SUPABASE_URL;
      process.env.VITE_SUPABASE_ANON_KEY = SUPABASE_ANON_KEY;

      admin = createServiceRoleClient();
      anonClient = createAnonClient();
      base = await ensureBaseCatalogAndSeedData(admin);

      const [adminUser, cashierUser] = await Promise.all([
        createDbTestUser(admin, 'admin', 't6_adm', createdUserIds),
        createDbTestUser(admin, 'cashier', 't6_csh', createdUserIds),
      ]);
      adminUserId = adminUser.userId;
      cashierUserId = cashierUser.userId;

      const [adminSess, cashierSess] = await Promise.all([
        createRegisterAndOpenSession(admin, base.warehouseId, adminUserId),
        createRegisterAndOpenSession(admin, base.warehouseId, cashierUserId),
      ]);
      adminCashSessionId = adminSess.cashSessionId;
      cashierCashSessionId = cashierSess.cashSessionId;

      const app = createApp();
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const address = server!.address() as AddressInfo;
          baseUrl = `http://127.0.0.1:${address.port}`;
          resolve();
        });
      });

      const [adminSignIn, cashierSignIn] = await Promise.all([
        anonClient.auth.signInWithPassword({ email: adminUser.email, password: adminUser.password }),
        anonClient.auth.signInWithPassword({ email: cashierUser.email, password: cashierUser.password }),
      ]);
      if (adminSignIn.error || !adminSignIn.data.session?.access_token) {
        throw new Error(`Admin sign-in failed: ${adminSignIn.error?.message}`);
      }
      if (cashierSignIn.error || !cashierSignIn.data.session?.access_token) {
        throw new Error(`Cashier sign-in failed: ${cashierSignIn.error?.message}`);
      }

      adminAccessToken = adminSignIn.data.session.access_token;
      cashierAccessToken = cashierSignIn.data.session.access_token;
      adminAuthedClient = createAuthedUserClient(adminAccessToken);
      cashierAuthedClient = createAuthedUserClient(cashierAccessToken);

      for (const token of [adminAccessToken, cashierAccessToken]) {
        const regRes = await fetch(`${baseUrl}/api/auth/sessions/register`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ deviceLabel: 'Task 6 DB', browserLabel: 'Vitest' }),
        });
        if (!regRes.ok) {
          throw new Error(`Session registration failed: ${regRes.status} ${await regRes.text()}`);
        }
      }
    });

    afterAll(async () => {
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server!.close((err) => (err ? reject(err) : resolve()));
        });
      }
      await cleanupDbTestUsers(admin, createdUserIds);
    });

    async function createCodSaleWithWaybill(opts: {
      sellerId: string;
      cashSessionId: string;
      unitPriceUsd?: number;
      customerId?: string | null;
      attachWaybill?: boolean;
    }): Promise<{ saleId: string; shipmentId: string | null; awbNumber: string | null }> {
      const priceUsd = opts.unitPriceUsd ?? 25;
      const fxRate = 4100;
      const totalKhr = Math.round(priceUsd * fxRate);
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 5, priceUsd);

      const saleRes = await admin.rpc('confirm_pos_checkout', {
        p_invoice_number: null,
        p_idempotency_key: `t6-sale-${crypto.randomUUID()}`,
        p_warehouse_id: base.warehouseId,
        p_cash_session_id: opts.cashSessionId,
        p_customer_id: opts.customerId ?? null,
        p_price_type: 'RETAIL',
        p_currency_code: 'USD',
        p_fx_rate_snapshot: fxRate,
        p_discount_type: 'NONE',
        p_discount_value: 0,
        p_discount_usd: 0,
        p_subtotal_usd: priceUsd,
        p_total_usd: priceUsd,
        p_total_khr: totalKhr,
        p_notes: 'Task 6 COD test sale',
        p_seller_id: opts.sellerId,
        p_seller_name: 'Task 6 User',
        p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: priceUsd, unitPriceKhr: totalKhr }],
        p_payments: [],
        p_is_cod: true,
        p_courier_name: 'J&T Test Express',
        p_shipping_provider_id: base.shippingProviderId,
        p_recipient_name: 'Task 6 Recipient',
        p_recipient_phone: '012666555',
        p_recipient_address: 'Phnom Penh',
      });
      if (saleRes.error || !saleRes.data) {
        throw new Error(`confirm_pos_checkout failed: ${saleRes.error?.message}`);
      }
      const saleId = saleRes.data as string;

      if (opts.attachWaybill === false) {
        return { saleId, shipmentId: null, awbNumber: null };
      }

      const awbNumber = randomJteAwb('J01');
      const attachRes = await admin.rpc('attach_courier_waybill_atomic', {
        p_shipment_id: null,
        p_shipping_provider_id: base.shippingProviderId,
        p_sale_id: saleId,
        p_update_sale_id: true,
        p_awb_number: awbNumber,
        p_payload: {
          ship_date: '2026-12-01',
          delivery_fee_khr: 6000,
          source: 'MANUAL',
        },
        p_actor_user_id: opts.sellerId,
        p_can_manage_all: opts.sellerId === adminUserId,
        p_default_fx_rate: fxRate,
        p_override_cod_reason: null,
        p_can_approve_review: opts.sellerId === adminUserId,
        p_extraction_id: null,
      });
      if (attachRes.error || !attachRes.data) {
        throw new Error(`attach_courier_waybill_atomic failed: ${attachRes.error?.message}`);
      }
      const parsed = attachRes.data as { shipmentId: string };
      return { saleId, shipmentId: parsed.shipmentId, awbNumber };
    }

    it('1. Enforces SETTLED trigger guard: blocks direct INSERT/UPDATE to SETTLED, blocks leaving SETTLED, and freezes settled fields', async () => {
      const { saleId, shipmentId } = await createCodSaleWithWaybill({
        sellerId: adminUserId,
        cashSessionId: adminCashSessionId,
      });
      expect(shipmentId).toBeTruthy();

      // 1a. Direct INSERT with SETTLED outside RPC fails (service_role)
      const directInsert = await admin.from('courier_shipments').insert({
        shipping_provider_id: base.shippingProviderId,
        awb_number: randomJteAwb('J02'),
        ship_date: '2026-12-01',
        cod_amount_khr: 102500,
        expected_courier_fee_khr: 1100,
        net_payout_khr: 101400,
        reconciliation_status: 'SETTLED',
      });
      expect(directInsert.error?.message).toContain('VALIDATION_FAILED');

      // 1b. Direct UPDATE to SETTLED outside RPC fails
      const directUpdate = await admin
        .from('courier_shipments')
        .update({ reconciliation_status: 'SETTLED' })
        .eq('id', shipmentId!);
      expect(directUpdate.error?.message).toContain('VALIDATION_FAILED');

      // 1c. Settle legitimately via RPC
      const settleRes = await admin.rpc('settle_courier_payout_batch_atomic', {
        p_idempotency_key: `t6-guard-settle-${crypto.randomUUID()}`,
        p_shipping_provider_id: base.shippingProviderId,
        p_payout_date: '2026-12-01',
        p_payment_method_id: base.bankMethodId,
        p_cash_session_id: null,
        p_courier_fx_rate: null,
        p_default_fx_rate: 4100,
        p_source_filename: 'guard-test.xlsx',
        p_notes: null,
        p_items: [
          {
            shipmentId,
            reportedCodKhr: 102500,
            reportedCourierFeeKhr: 1100,
            reportedNetPaidKhr: 101400,
          },
        ],
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_acknowledge_variance: false,
        p_can_approve_variance: true,
      });
      expect(settleRes.error).toBeNull();

      // 1d. After RPC finishes, transaction-local GUC app.courier_settle is off -> cannot leave SETTLED or mutate settled fields
      const leaveSettled = await admin
        .from('courier_shipments')
        .update({ reconciliation_status: 'UNRECONCILED' })
        .eq('id', shipmentId!);
      expect(leaveSettled.error?.message).toContain('VALIDATION_FAILED');

      const mutateCod = await admin
        .from('courier_shipments')
        .update({ cod_amount_khr: 50000 })
        .eq('id', shipmentId!);
      expect(mutateCod.error?.message).toContain('VALIDATION_FAILED');

      const mutateFee = await admin
        .from('courier_shipments')
        .update({ actual_courier_fee_khr: 9999 })
        .eq('id', shipmentId!);
      expect(mutateFee.error?.message).toContain('VALIDATION_FAILED');

      const mutateSale = await admin
        .from('courier_shipments')
        .update({ sale_id: null })
        .eq('id', shipmentId!);
      expect(mutateSale.error?.message).toContain('VALIDATION_FAILED');

      const mutateAwb = await admin
        .from('courier_shipments')
        .update({ awb_number: randomJteAwb('J09') })
        .eq('id', shipmentId!);
      expect(mutateAwb.error?.message).toContain('VALIDATION_FAILED');

      const rejectSettled = await admin
        .from('courier_shipments')
        .update({ review_status: 'REJECTED' })
        .eq('id', shipmentId!);
      expect(rejectSettled.error?.message).toContain('VALIDATION_FAILED');

      // Confirm row remains intact and SETTLED
      const { data: verifyShip } = await admin
        .from('courier_shipments')
        .select('reconciliation_status, sale_id, cod_amount_khr')
        .eq('id', shipmentId!)
        .single();
      expect(verifyShip?.reconciliation_status).toBe('SETTLED');
      expect(verifyShip?.sale_id).toBe(saleId);
      expect(Number(verifyShip?.cod_amount_khr)).toBe(102500);
    });

    it('2. Verifies settle_courier_payout_batch_atomic atomicity/rollback on journal failure and strict idempotency replay', async () => {
      const { saleId, shipmentId } = await createCodSaleWithWaybill({
        sellerId: adminUserId,
        cashSessionId: adminCashSessionId,
      });

      const items = [
        {
          shipmentId,
          reportedCodKhr: 102500,
          reportedCourierFeeKhr: 1100,
          reportedNetPaidKhr: 101400,
        },
      ];

      // 2a. Inactive ledger account (6030) rolls back payments, batches, sale status, and shipment status
      const failKey = `t6-rollback-6030-${crypto.randomUUID()}`;
      await admin.from('ledger_accounts').update({ is_active: false }).eq('code', '6030');
      try {
        const failRes = await admin.rpc('settle_courier_payout_batch_atomic', {
          p_idempotency_key: failKey,
          p_shipping_provider_id: base.shippingProviderId,
          p_payout_date: '2026-12-01',
          p_payment_method_id: base.bankMethodId,
          p_cash_session_id: null,
          p_courier_fx_rate: null,
          p_default_fx_rate: 4100,
          p_source_filename: 'rollback.xlsx',
          p_notes: null,
          p_items: items,
          p_actor_user_id: adminUserId,
          p_can_manage_all: true,
          p_acknowledge_variance: false,
          p_can_approve_variance: true,
        });
        expect(failRes.error?.message).toContain('CONFIG_MISSING');
      } finally {
        await admin.from('ledger_accounts').update({ is_active: true }).eq('code', '6030');
      }

      const [{ data: rbSale }, { data: rbShip }, { data: rbBatch }, { data: rbPay }, { data: rbAllocs }] =
        await Promise.all([
          admin.from('sales').select('status, outstanding_usd').eq('id', saleId).single(),
          admin
            .from('courier_shipments')
            .select('reconciliation_status, payout_batch_id')
            .eq('id', shipmentId!)
            .single(),
          admin.from('courier_payout_batches').select('id').eq('idempotency_key', failKey),
          admin.from('payments').select('id').eq('idempotency_key', `${failKey}:cust:walkin`),
          admin.from('payment_allocations').select('id').eq('sale_id', saleId),
        ]);
      expect(rbSale?.status).toBe('COD');
      expect(Number(rbSale?.outstanding_usd)).toBeCloseTo(25, 4);
      expect(rbShip?.reconciliation_status).toBe('UNRECONCILED');
      expect(rbShip?.payout_batch_id).toBeNull();
      expect(rbBatch ?? []).toHaveLength(0);
      expect(rbPay ?? []).toHaveLength(0);
      expect(rbAllocs ?? []).toHaveLength(0);

      // 2b. Successful settle + direct RPC idempotent replay returns identical batch, paymentIds & totals
      const okKey = `t6-idemp-ok-${crypto.randomUUID()}`;
      const okParams = {
        p_idempotency_key: okKey,
        p_shipping_provider_id: base.shippingProviderId,
        p_payout_date: '2026-12-01',
        p_payment_method_id: base.bankMethodId,
        p_cash_session_id: null,
        p_courier_fx_rate: null,
        p_default_fx_rate: 4100,
        p_source_filename: 'idemp.xlsx',
        p_notes: null,
        p_items: items,
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_acknowledge_variance: false,
        p_can_approve_variance: true,
      };

      const firstRes = await admin.rpc('settle_courier_payout_batch_atomic', okParams);
      expect(firstRes.error).toBeNull();
      const firstBody = firstRes.data as {
        idempotentReplay: boolean;
        batch: { id: string; total_settled_usd: number };
        paymentIds: string[];
      };
      expect(firstBody.idempotentReplay).toBe(false);
      expect(firstBody.paymentIds).toHaveLength(1);
      expect(Number(firstBody.batch.total_settled_usd)).toBeCloseTo(25, 4);

      const replayRes = await admin.rpc('settle_courier_payout_batch_atomic', okParams);
      expect(replayRes.error).toBeNull();
      const replayBody = replayRes.data as {
        idempotentReplay: boolean;
        batch: { id: string; total_settled_usd: number };
        paymentIds: string[];
      };
      expect(replayBody.idempotentReplay).toBe(true);
      expect(replayBody.batch.id).toBe(firstBody.batch.id);
      expect(replayBody.paymentIds).toEqual(firstBody.paymentIds);
      expect(Number(replayBody.batch.total_settled_usd)).toBeCloseTo(25, 4);

      const [{ data: finalAllocs }, { data: finalJournals }] = await Promise.all([
        admin.from('payment_allocations').select('id').eq('sale_id', saleId),
        admin
          .from('journal_entries')
          .select('id')
          .eq('dedupe_key', `COURIER_PAYOUT_FEE:${firstBody.batch.id}`),
      ]);
      expect(finalAllocs ?? []).toHaveLength(1);
      expect(finalJournals ?? []).toHaveLength(1);
    });

    it('3. Rejects second concurrent settlement on the same invoice with OVERPAYMENT_FORBIDDEN or already-settled', async () => {
      // 3a. Concurrent create_unified_payment_atomic calls on the same COD invoice -> 1 succeeds, 1 fails OVERPAYMENT_FORBIDDEN
      const { saleId: directSaleId } = await createCodSaleWithWaybill({
        sellerId: adminUserId,
        cashSessionId: adminCashSessionId,
        attachWaybill: false,
      });

      const makeDirectPayParams = (key: string) => ({
        p_payment_number: `CPAY-CONC-${crypto.randomUUID().slice(0, 8)}`,
        p_idempotency_key: key,
        p_payment_direction: 'INBOUND',
        p_payment_scope: 'CUSTOMER_RECEIPT',
        p_customer_id: null,
        p_supplier_id: null,
        p_cash_session_id: null,
        p_payment_date: '2026-12-01',
        p_currency_code: 'USD',
        p_fx_rate_snapshot: 4100,
        p_notes: 'Concurrent invoice settlement test',
        p_tenders: [
          {
            paymentMethodId: base.bankMethodId,
            currencyCode: 'USD',
            amountOriginal: 25,
            amountUsd: 25,
          },
        ],
        p_allocations: [{ saleId: directSaleId, allocatedUsd: 25 }],
        p_actor_user_id: adminUserId,
      });

      const [payA, payB] = await Promise.all([
        admin.rpc('create_unified_payment_atomic', makeDirectPayParams(`t6-pay-a-${crypto.randomUUID()}`)),
        admin.rpc('create_unified_payment_atomic', makeDirectPayParams(`t6-pay-b-${crypto.randomUUID()}`)),
      ]);
      const payOutcomes = [payA, payB];
      expect(payOutcomes.filter((r) => !r.error && Boolean(r.data))).toHaveLength(1);
      expect(
        payOutcomes.filter((r) => r.error?.message?.includes('OVERPAYMENT_FORBIDDEN')),
      ).toHaveLength(1);

      const { data: directAllocs } = await admin
        .from('payment_allocations')
        .select('id')
        .eq('sale_id', directSaleId);
      expect(directAllocs ?? []).toHaveLength(1);

      // 3b. Concurrent settle_courier_payout_batch_atomic calls (different keys) on the same shipment/invoice -> 1 succeeds, 1 fails CONFLICT_DUPLICATE (already settled)
      const { saleId: batchSaleId, shipmentId: batchShipId } = await createCodSaleWithWaybill({
        sellerId: adminUserId,
        cashSessionId: adminCashSessionId,
      });

      const makeBatchRpcParams = (key: string) => ({
        p_idempotency_key: key,
        p_shipping_provider_id: base.shippingProviderId,
        p_payout_date: '2026-12-01',
        p_payment_method_id: base.bankMethodId,
        p_cash_session_id: null,
        p_courier_fx_rate: null,
        p_default_fx_rate: 4100,
        p_source_filename: 'concurrent.xlsx',
        p_notes: null,
        p_items: [
          {
            shipmentId: batchShipId,
            reportedCodKhr: 102500,
            reportedCourierFeeKhr: 1100,
            reportedNetPaidKhr: 101400,
          },
        ],
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_acknowledge_variance: false,
        p_can_approve_variance: true,
      });

      const [b1, b2] = await Promise.all([
        admin.rpc('settle_courier_payout_batch_atomic', makeBatchRpcParams(`t6-conc-b1-${crypto.randomUUID()}`)),
        admin.rpc('settle_courier_payout_batch_atomic', makeBatchRpcParams(`t6-conc-b2-${crypto.randomUUID()}`)),
      ]);
      const batchOutcomes = [b1, b2];
      expect(batchOutcomes.filter((r) => !r.error && Boolean(r.data))).toHaveLength(1);
      expect(
        batchOutcomes.filter(
          (r) =>
            r.error?.message?.includes('CONFLICT_DUPLICATE') &&
            /already settled/i.test(r.error.message),
        ),
      ).toHaveLength(1);

      const { data: batchAllocs } = await admin
        .from('payment_allocations')
        .select('id')
        .eq('sale_id', batchSaleId);
      expect(batchAllocs ?? []).toHaveLength(1);

      // 3c. Concurrent POST /api/sales/:id/cod-collect vs POST /api/shipments/reconcile-batch on the SAME COD invoice -> at most 1 settles, zero double-allocation
      const { saleId: raceSaleId, shipmentId: raceShipId } = await createCodSaleWithWaybill({
        sellerId: adminUserId,
        cashSessionId: adminCashSessionId,
      });

      const [collectRes, reconcileRes] = await Promise.all([
        fetch(`${baseUrl}/api/sales/${raceSaleId}/cod-collect`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            idempotencyKey: `t6-race-collect-${crypto.randomUUID()}`,
            paymentMethodId: base.bankMethodId,
            currencyCode: 'USD',
            amountOriginal: 25,
          }),
        }),
        fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            idempotencyKey: `t6-race-batch-${crypto.randomUUID()}`,
            shippingProviderId: base.shippingProviderId,
            payoutDate: '2026-12-01',
            paymentMethodId: base.bankMethodId,
            items: [
              {
                shipmentId: raceShipId,
                reportedCodKhr: 102500,
                reportedCourierFeeKhr: 1100,
                reportedNetPaidKhr: 101400,
              },
            ],
          }),
        }),
      ]);

      const successStatuses = [collectRes.status, reconcileRes.status].filter(
        (s) => s === 200 || s === 201,
      );
      expect(successStatuses).toHaveLength(1);

      const { data: raceSale } = await admin
        .from('sales')
        .select('status, outstanding_usd')
        .eq('id', raceSaleId)
        .single();
      expect(raceSale?.status).toBe('COMPLETED');
      expect(Number(raceSale?.outstanding_usd)).toBe(0);

      const { data: raceAllocs } = await admin
        .from('payment_allocations')
        .select('id')
        .eq('sale_id', raceSaleId);
      expect(raceAllocs ?? []).toHaveLength(1);
    });

    it('4. Ensures cashier role cannot reach SETTLED via API, direct PostgREST table mutations, or direct RPC', async () => {
      const { saleId } = await createCodSaleWithWaybill({
        sellerId: cashierUserId,
        cashSessionId: cashierCashSessionId,
        attachWaybill: false,
      });

      // 4a. POST /api/shipments as cashier sending reconciliationStatus: 'SETTLED' ignores it -> UNRECONCILED
      const postRes = await fetch(`${baseUrl}/api/shipments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cashierAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          shippingProviderId: base.shippingProviderId,
          saleId,
          awbNumber: randomJteAwb('J03'),
          shipDate: '2026-12-01',
          deliveryFeeKhr: 6000,
          source: 'MANUAL',
          reconciliationStatus: 'SETTLED',
        }),
      });
      expect(postRes.status).toBe(201);
      const postJson = (await postRes.json()) as {
        shipment: { id: string; reconciliationStatus: string };
      };
      expect(postJson.shipment.reconciliationStatus).toBe('UNRECONCILED');
      const cashierShipmentId = postJson.shipment.id;

      // 4b. PATCH /api/shipments/:id as cashier trying SETTLED -> 400 VALIDATION_FAILED
      const patchSettled = await fetch(`${baseUrl}/api/shipments/${cashierShipmentId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${cashierAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reconciliationStatus: 'SETTLED' }),
      });
      expect(patchSettled.status).toBe(400);

      // 4c. PATCH /api/shipments/:id as cashier trying MATCHED or DISPUTED -> 403 AUTH_FORBIDDEN
      for (const elevatedStatus of ['MATCHED', 'DISPUTED']) {
        const patchElev = await fetch(`${baseUrl}/api/shipments/${cashierShipmentId}`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${cashierAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ reconciliationStatus: elevatedStatus }),
        });
        expect(patchElev.status).toBe(403);
      }

      // 4d. Direct Supabase PostgREST INSERT / UPDATE with SETTLED as cashier fails via DB trigger
      const cashierDirectInsert = await cashierAuthedClient.from('courier_shipments').insert({
        shipping_provider_id: base.shippingProviderId,
        awb_number: randomJteAwb('J04'),
        ship_date: '2026-12-01',
        cod_amount_khr: 102500,
        expected_courier_fee_khr: 1100,
        net_payout_khr: 101400,
        reconciliation_status: 'SETTLED',
      });
      expect(cashierDirectInsert.error).not.toBeNull();
      expect(cashierDirectInsert.error?.message).toMatch(/VALIDATION_FAILED|permission|row-level security/i);

      const cashierDirectUpdate = await cashierAuthedClient
        .from('courier_shipments')
        .update({ reconciliation_status: 'SETTLED' })
        .eq('id', cashierShipmentId);
      expect(cashierDirectUpdate.error).not.toBeNull();
      expect(cashierDirectUpdate.error?.message).toMatch(/VALIDATION_FAILED|permission|row-level security/i);

      // Confirm DB row remained UNRECONCILED with NULL payout_batch_id
      const { data: persistedShip } = await admin
        .from('courier_shipments')
        .select('reconciliation_status, payout_batch_id')
        .eq('id', cashierShipmentId)
        .single();
      expect(persistedShip?.reconciliation_status).toBe('UNRECONCILED');
      expect(persistedShip?.payout_batch_id).toBeNull();
    });

    it('5. Blocks anon and authenticated roles (both admin and cashier JWTs) from calling the new RPCs directly', async () => {
      const zeroUuid = '00000000-0000-4000-8000-000000000000';
      const settleArgs = {
        p_idempotency_key: 't6-direct-rpc-block',
        p_shipping_provider_id: base.shippingProviderId,
        p_payout_date: '2026-12-01',
        p_payment_method_id: base.bankMethodId,
        p_cash_session_id: null,
        p_courier_fx_rate: null,
        p_default_fx_rate: 4100,
        p_source_filename: null,
        p_notes: null,
        p_items: [],
        p_actor_user_id: zeroUuid,
        p_can_manage_all: true,
        p_acknowledge_variance: false,
        p_can_approve_variance: true,
      };
      const attachArgs = {
        p_shipment_id: null,
        p_shipping_provider_id: base.shippingProviderId,
        p_sale_id: null,
        p_update_sale_id: false,
        p_awb_number: 'J01438160099',
        p_payload: {},
        p_actor_user_id: zeroUuid,
        p_can_manage_all: true,
        p_default_fx_rate: 4100,
        p_override_cod_reason: null,
        p_can_approve_review: true,
        p_extraction_id: null,
      };

      const checks = await Promise.all([
        anonClient.rpc('settle_courier_payout_batch_atomic', settleArgs),
        adminAuthedClient.rpc('settle_courier_payout_batch_atomic', settleArgs),
        cashierAuthedClient.rpc('settle_courier_payout_batch_atomic', settleArgs),
        anonClient.rpc('attach_courier_waybill_atomic', attachArgs),
        adminAuthedClient.rpc('attach_courier_waybill_atomic', attachArgs),
        cashierAuthedClient.rpc('attach_courier_waybill_atomic', attachArgs),
      ]);

      for (const res of checks) {
        expect(res.error).not.toBeNull();
        expect(res.error?.code).not.toBe('PGRST202');
        expect(
          res.error?.code === '42501' || /permission denied/i.test(res.error?.message ?? ''),
        ).toBe(true);
      }
    });
  },
);
