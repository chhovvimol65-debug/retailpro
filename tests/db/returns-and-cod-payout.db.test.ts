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
  createDbTestUser,
  createRegisterAndOpenSession,
  createSeededVariant,
  createServiceRoleClient,
  type DbBaseContext,
  ensureBaseCatalogAndSeedData,
  getVariantStock,
  SUPABASE_ANON_KEY,
  SUPABASE_URL,
} from './helpers';

describe.skipIf(!ALLOW_ANON_DB_TESTS)(
  'Real Postgres DB & API: Sales Return Atomicity, Cash Session Ownership & COD Payout Batch',
  () => {
    let admin: SupabaseClient;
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
      // Ensure Express server-app reads the exact same test Supabase instance
      process.env.VITE_SUPABASE_URL = SUPABASE_URL;
      process.env.VITE_SUPABASE_ANON_KEY = SUPABASE_ANON_KEY;

      admin = createServiceRoleClient();
      base = await ensureBaseCatalogAndSeedData(admin);

      const adminUser = await createDbTestUser(admin, 'admin', 'cod_adm', createdUserIds);
      const cashierUser = await createDbTestUser(admin, 'cashier', 'cod_csh', createdUserIds);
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

      const anon = createAnonClient();
      const [adminSignIn, cashierSignIn] = await Promise.all([
        anon.auth.signInWithPassword({ email: adminUser.email, password: adminUser.password }),
        anon.auth.signInWithPassword({ email: cashierUser.email, password: cashierUser.password }),
      ]);
      if (adminSignIn.error || !adminSignIn.data.session?.access_token) {
        throw new Error(`Admin DB test sign-in failed: ${adminSignIn.error?.message}`);
      }
      if (cashierSignIn.error || !cashierSignIn.data.session?.access_token) {
        throw new Error(`Cashier DB test sign-in failed: ${cashierSignIn.error?.message}`);
      }
      adminAccessToken = adminSignIn.data.session.access_token;
      cashierAccessToken = cashierSignIn.data.session.access_token;

      for (const token of [adminAccessToken, cashierAccessToken]) {
        const regRes = await fetch(`${baseUrl}/api/auth/sessions/register`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ deviceLabel: 'DB Integration', browserLabel: 'Vitest' }),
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

    it('create_sales_return_atomic enforces cash session ownership, over-return, restock, and refund cap', async () => {
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 10, 25);

      const saleRes = await admin.rpc('confirm_pos_checkout', {
        p_invoice_number: null,
        p_idempotency_key: `ret-sale-${crypto.randomUUID()}`,
        p_warehouse_id: base.warehouseId,
        p_cash_session_id: cashierCashSessionId,
        p_customer_id: null,
        p_price_type: 'RETAIL',
        p_currency_code: 'USD',
        p_fx_rate_snapshot: 4100,
        p_discount_type: 'NONE',
        p_discount_value: 0,
        p_discount_usd: 0,
        p_subtotal_usd: 75,
        p_total_usd: 75,
        p_total_khr: 307500,
        p_notes: 'Sale for return test',
        p_seller_id: cashierUserId,
        p_seller_name: 'DB Cashier',
        p_items: [{ variantId, quantityPcs: 3, unitPriceUsd: 25, unitPriceKhr: 102500 }],
        p_payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 75, amountUsd: 75 }],
      });
      expect(saleRes.error).toBeNull();
      const saleId = saleRes.data as string;
      expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(7);

      const { data: saleItems, error: siErr } = await admin
        .from('sale_items')
        .select('id')
        .eq('sale_id', saleId);
      expect(siErr).toBeNull();
      const saleItemId = saleItems![0]!.id as string;

      // 1. Non-owner using cashier's open cash session must be blocked
      const wrongSessionOwner = await admin.rpc('create_sales_return_atomic', {
        p_return_number: null,
        p_sale_id: saleId,
        p_cash_session_id: cashierCashSessionId,
        p_reason: 'Wrong cash session owner',
        p_fx_rate_snapshot: 4100,
        p_items: [
          {
            saleItemId,
            stockCondition: 'AVAILABLE',
            quantityPcs: 1,
            refundUsd: 25,
            debtReductionUsd: 0,
          },
        ],
        p_actor_user_id: adminUserId,
      });
      expect(wrongSessionOwner.error?.message).toContain('AUTH_FORBIDDEN');

      // 2. Over-return exceeding sold qty (4 > 3) must be rejected
      const overReturn = await admin.rpc('create_sales_return_atomic', {
        p_return_number: null,
        p_sale_id: saleId,
        p_cash_session_id: cashierCashSessionId,
        p_reason: 'Over return attempt',
        p_fx_rate_snapshot: 4100,
        p_items: [
          {
            saleItemId,
            stockCondition: 'AVAILABLE',
            quantityPcs: 4,
            refundUsd: 25,
            debtReductionUsd: 0,
          },
        ],
        p_actor_user_id: cashierUserId,
      });
      expect(overReturn.error?.message).toContain('OVER_RETURN_FORBIDDEN');

      // 3. Valid return of 1 unit ($25 cash refund) updates stock and cash_out_usd
      const { data: sessionBefore } = await admin
        .from('cash_sessions')
        .select('cash_out_usd')
        .eq('id', cashierCashSessionId)
        .single();
      const cashOutBefore = Number(sessionBefore?.cash_out_usd ?? 0);

      const validReturn = await admin.rpc('create_sales_return_atomic', {
        p_return_number: null,
        p_sale_id: saleId,
        p_cash_session_id: cashierCashSessionId,
        p_reason: 'Customer returned 1 bag',
        p_fx_rate_snapshot: 4100,
        p_items: [
          {
            saleItemId,
            stockCondition: 'AVAILABLE',
            quantityPcs: 1,
            refundUsd: 25,
            debtReductionUsd: 0,
          },
        ],
        p_actor_user_id: cashierUserId,
      });
      expect(validReturn.error).toBeNull();
      expect(validReturn.data).toBeTruthy();
      expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(8);

      const { data: sessionAfter } = await admin
        .from('cash_sessions')
        .select('cash_out_usd')
        .eq('id', cashierCashSessionId)
        .single();
      expect(Number(sessionAfter?.cash_out_usd ?? 0)).toBeCloseTo(cashOutBefore + 25, 4);

      // 4. Cumulative refund exceeding paid_usd ($25 + $55 = $80 > $75) must be blocked
      const overRefund = await admin.rpc('create_sales_return_atomic', {
        p_return_number: null,
        p_sale_id: saleId,
        p_cash_session_id: cashierCashSessionId,
        p_reason: 'Over refund attempt',
        p_fx_rate_snapshot: 4100,
        p_items: [
          {
            saleItemId,
            stockCondition: 'AVAILABLE',
            quantityPcs: 2,
            refundUsd: 55,
            debtReductionUsd: 0,
          },
        ],
        p_actor_user_id: cashierUserId,
      });
      expect(overRefund.error?.message).toContain('OVERPAYMENT_FORBIDDEN');
      expect(await getVariantStock(admin, variantId, base.warehouseId, 'AVAILABLE')).toBe(8);
    });

    it('blocks FAILED COD orders, enforces cash session ownership, and prevents double payout on courier batches', async () => {
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 5, 25);

      const createCodSale = async (label: string) => {
        const res = await admin.rpc('confirm_pos_checkout', {
          p_invoice_number: null,
          p_idempotency_key: `cod-sale-${label}-${crypto.randomUUID()}`,
          p_warehouse_id: base.warehouseId,
          p_cash_session_id: adminCashSessionId,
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
          p_notes: `COD sale ${label}`,
          p_seller_id: adminUserId,
          p_seller_name: 'DB Admin',
          p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 25, unitPriceKhr: 102500 }],
          p_payments: [],
          p_is_cod: true,
          p_courier_name: 'J&T Test Express',
          p_shipping_provider_id: base.shippingProviderId,
          p_recipient_name: `Recipient ${label}`,
          p_recipient_phone: '012999888',
          p_recipient_address: 'Phnom Penh',
        });
        expect(res.error).toBeNull();
        return res.data as string;
      };

      const saleDeliveredId = await createCodSale('DELIV');
      const saleFailedId = await createCodSale('FAIL');

      // Attach courier waybills via real POST /api/shipments before dispatch/delivery status changes
      const createShipment = async (saleId: string, digitCode: string) => {
        const awb = `J01${digitCode}${Math.floor(100000000 + Math.random() * 900000000)}`;
        const res = await fetch(`${baseUrl}/api/shipments`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            shippingProviderId: base.shippingProviderId,
            saleId,
            awbNumber: awb,
            shipDate: '2026-12-01',
            codAmountKhr: 102500,
            deliveryFeeKhr: 6000,
            source: 'MANUAL',
          }),
        });
        expect(res.status).toBe(201);
        const body = (await res.json()) as { shipment: { id: string } };
        return body.shipment.id;
      };

      const shipmentDeliveredId = await createShipment(saleDeliveredId, '1');
      const shipmentFailedId = await createShipment(saleFailedId, '2');

      // Update delivery statuses through real Express endpoints
      const markDelivered = await fetch(`${baseUrl}/api/sales/${saleDeliveredId}/cod-status`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deliveryStatus: 'DELIVERED' }),
      });
      expect(markDelivered.status).toBe(200);

      const markFailed = await fetch(`${baseUrl}/api/sales/${saleFailedId}/cod-status`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deliveryStatus: 'FAILED' }),
      });
      expect(markFailed.status).toBe(200);

      // 0. DB trigger guard: direct INSERT/UPDATE to SETTLED outside settlement RPC is rejected
      const directInsertSettled = await admin.from('courier_shipments').insert({
        shipping_provider_id: base.shippingProviderId,
        awb_number: `DIRECTSET${Date.now()}`,
        ship_date: '2026-12-01',
        cod_amount_khr: 10000,
        expected_courier_fee_khr: 100,
        net_payout_khr: 9900,
        reconciliation_status: 'SETTLED',
      });
      expect(directInsertSettled.error?.message).toContain('VALIDATION_FAILED');

      const directUpdateSettled = await admin
        .from('courier_shipments')
        .update({ reconciliation_status: 'SETTLED' })
        .eq('id', shipmentDeliveredId);
      expect(directUpdateSettled.error?.message).toContain('VALIDATION_FAILED');

      // 1. FAILED COD order must be blocked in POST /api/sales/:id/cod-collect
      const codCollectFailed = await fetch(`${baseUrl}/api/sales/${saleFailedId}/cod-collect`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: `cod-collect-fail-${crypto.randomUUID()}`,
          paymentMethodId: base.bankMethodId,
          currencyCode: 'USD',
          amountOriginal: 25,
        }),
      });
      expect(codCollectFailed.status).toBe(422);

      // 2. FAILED COD order must be blocked in POST /api/shipments/reconcile-batch
      const batchFailed = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: `batch-fail-${crypto.randomUUID()}`,
          shippingProviderId: base.shippingProviderId,
          payoutDate: '2026-12-01',
          paymentMethodId: base.bankMethodId,
          items: [
            {
              shipmentId: shipmentFailedId,
              reportedCodKhr: 102500,
              reportedCourierFeeKhr: 1100,
              reportedNetPaidKhr: 101400,
            },
          ],
        }),
      });
      expect(batchFailed.status).toBe(400);

      // 3. Cash session ownership enforced in POST /api/shipments/reconcile-batch (API) and create_unified_payment_atomic (DB)
      const wrongSessionBatch = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: `batch-wrong-sess-${crypto.randomUUID()}`,
          shippingProviderId: base.shippingProviderId,
          payoutDate: '2026-12-01',
          paymentMethodId: base.cashMethodId,
          cashSessionId: cashierCashSessionId,
          items: [
            {
              shipmentId: shipmentDeliveredId,
              reportedCodKhr: 102500,
              reportedCourierFeeKhr: 1100,
              reportedNetPaidKhr: 101400,
            },
          ],
        }),
      });
      expect(wrongSessionBatch.status).toBe(403);

      const dbSessionOwnership = await admin.rpc('create_unified_payment_atomic', {
        p_payment_number: `CPAY-OWN-${Date.now()}`,
        p_idempotency_key: `pay-own-${crypto.randomUUID()}`,
        p_payment_direction: 'INBOUND',
        p_payment_scope: 'CUSTOMER_RECEIPT',
        p_customer_id: null,
        p_supplier_id: null,
        p_cash_session_id: cashierCashSessionId,
        p_payment_date: '2026-12-01',
        p_currency_code: 'USD',
        p_fx_rate_snapshot: 4100,
        p_notes: 'Wrong session owner direct DB check',
        p_tenders: [
          {
            paymentMethodId: base.cashMethodId,
            currencyCode: 'USD',
            amountOriginal: 25,
            amountUsd: 25,
          },
        ],
        p_allocations: [{ saleId: saleDeliveredId, allocatedUsd: 25 }],
        p_actor_user_id: adminUserId,
      });
      expect(dbSessionOwnership.error?.message).toContain('AUTH_FORBIDDEN');

      // 4. Valid batch settlement succeeds (201), settles sale + shipment + balanced courier fee JE
      const batchIdempKey = `batch-ok-${crypto.randomUUID()}`;
      const batchPayload = {
        idempotencyKey: batchIdempKey,
        shippingProviderId: base.shippingProviderId,
        payoutDate: '2026-12-01',
        paymentMethodId: base.bankMethodId,
        items: [
          {
            shipmentId: shipmentDeliveredId,
            reportedCodKhr: 102500,
            reportedCourierFeeKhr: 1100,
            reportedNetPaidKhr: 101400,
          },
        ],
      };

      const settleRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(batchPayload),
      });
      expect(settleRes.status).toBe(201);
      const settleJson = (await settleRes.json()) as {
        ok: boolean;
        batch: { id: string; totalShipments: number };
        paymentIds: string[];
      };
      expect(settleJson.ok).toBe(true);
      expect(settleJson.batch.totalShipments).toBe(1);
      expect(settleJson.paymentIds).toHaveLength(1);

      const [{ data: settledSale }, { data: settledShipment }, { data: feeJournal }] = await Promise.all([
        admin
          .from('sales')
          .select('status, delivery_status, outstanding_usd, amount_collected_at')
          .eq('id', saleDeliveredId)
          .single(),
        admin
          .from('courier_shipments')
          .select('reconciliation_status, payout_batch_id')
          .eq('id', shipmentDeliveredId)
          .single(),
        admin
          .from('journal_entries')
          .select('total_debit_usd, total_credit_usd')
          .eq('dedupe_key', `COURIER_PAYOUT_FEE:${settleJson.batch.id}`)
          .single(),
      ]);

      expect(settledSale?.status).toBe('COMPLETED');
      expect(settledSale?.delivery_status).toBe('COLLECTED');
      expect(Number(settledSale?.outstanding_usd ?? -1)).toBe(0);
      expect(settledSale?.amount_collected_at).toBeTruthy();

      expect(settledShipment?.reconciliation_status).toBe('SETTLED');
      expect(settledShipment?.payout_batch_id).toBe(settleJson.batch.id);

      expect(Number(feeJournal?.total_debit_usd ?? 0)).toBeGreaterThan(0);
      expect(Number(feeJournal?.total_debit_usd)).toBeCloseTo(
        Number(feeJournal?.total_credit_usd),
        4,
      );

      // 5. No double payout: same idempotencyKey replays 200 with real paymentIds without duplicate payment; new key returns 409
      const replayRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(batchPayload),
      });
      expect(replayRes.status).toBe(200);
      const replayJson = (await replayRes.json()) as {
        idempotentReplay?: boolean;
        paymentIds?: string[];
      };
      expect(replayJson.idempotentReplay).toBe(true);
      expect(replayJson.paymentIds).toEqual(settleJson.paymentIds);

      const doublePayoutRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...batchPayload,
          idempotencyKey: `batch-double-${crypto.randomUUID()}`,
        }),
      });
      expect(doublePayoutRes.status).toBe(409);

      const { data: allocRows } = await admin
        .from('payment_allocations')
        .select('id')
        .eq('sale_id', saleDeliveredId);
      expect(allocRows ?? []).toHaveLength(1);
    });

    it('settle_courier_payout_batch_atomic rolls back everything when ledger account 6030 is inactive and allows only one concurrent winner', async () => {
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 5, 25);

      const saleRes = await admin.rpc('confirm_pos_checkout', {
        p_invoice_number: null,
        p_idempotency_key: `cod-atomic-sale-${crypto.randomUUID()}`,
        p_warehouse_id: base.warehouseId,
        p_cash_session_id: adminCashSessionId,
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
        p_notes: 'COD sale for atomic rollback & concurrency test',
        p_seller_id: adminUserId,
        p_seller_name: 'DB Admin',
        p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 25, unitPriceKhr: 102500 }],
        p_payments: [],
        p_is_cod: true,
        p_courier_name: 'J&T Test Express',
        p_shipping_provider_id: base.shippingProviderId,
        p_recipient_name: 'Recipient Atomic',
        p_recipient_phone: '012888777',
        p_recipient_address: 'Phnom Penh',
      });
      expect(saleRes.error).toBeNull();
      const saleId = saleRes.data as string;

      const shipRes = await fetch(`${baseUrl}/api/shipments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          shippingProviderId: base.shippingProviderId,
          saleId,
          awbNumber: `J012${Math.floor(10000000 + Math.random() * 90000000)}`,
          shipDate: '2026-12-01',
          codAmountKhr: 102500,
          deliveryFeeKhr: 6000,
          source: 'MANUAL',
        }),
      });
      expect(shipRes.status).toBe(201);
      const { shipment } = (await shipRes.json()) as { shipment: { id: string } };

      const payloadBase = {
        shippingProviderId: base.shippingProviderId,
        payoutDate: '2026-12-01',
        paymentMethodId: base.bankMethodId,
        items: [
          {
            shipmentId: shipment.id,
            reportedCodKhr: 102500,
            reportedCourierFeeKhr: 1100,
            reportedNetPaidKhr: 101400,
          },
        ],
      };

      // 1. Deactivate ledger account 6030 -> batch must fail with 503 CONFIG_MISSING and leave ZERO partial mutations
      const failedIdempKey = `batch-acct-fail-${crypto.randomUUID()}`;
      await admin.from('ledger_accounts').update({ is_active: false }).eq('code', '6030');
      try {
        const failRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ...payloadBase, idempotencyKey: failedIdempKey }),
        });
        expect(failRes.status).toBe(503);
      } finally {
        await admin.from('ledger_accounts').update({ is_active: true }).eq('code', '6030');
      }

      const [{ data: afterFailSale }, { data: afterFailShip }, { data: afterFailBatch }, { data: afterFailPay }] =
        await Promise.all([
          admin.from('sales').select('status, outstanding_usd').eq('id', saleId).single(),
          admin.from('courier_shipments').select('reconciliation_status, payout_batch_id').eq('id', shipment.id).single(),
          admin.from('courier_payout_batches').select('id').eq('idempotency_key', failedIdempKey),
          admin.from('payments').select('id').eq('idempotency_key', `${failedIdempKey}:cust:walkin`),
        ]);
      expect(afterFailSale?.status).toBe('COD');
      expect(Number(afterFailSale?.outstanding_usd)).toBeCloseTo(25, 2);
      expect(afterFailShip?.reconciliation_status).toBe('UNRECONCILED');
      expect(afterFailShip?.payout_batch_id).toBeNull();
      expect(afterFailBatch ?? []).toHaveLength(0);
      expect(afterFailPay ?? []).toHaveLength(0);

      // 2. Two concurrent requests with DIFFERENT idempotency keys targeting the same shipment -> exactly one succeeds (201), one fails (409)
      const [c1, c2] = await Promise.all([
        fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ...payloadBase, idempotencyKey: `batch-conc-1-${crypto.randomUUID()}` }),
        }),
        fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ...payloadBase, idempotencyKey: `batch-conc-2-${crypto.randomUUID()}` }),
        }),
      ]);

      expect([c1.status, c2.status].sort((a, b) => a - b)).toEqual([201, 409]);

      const { data: allocAfterConc } = await admin
        .from('payment_allocations')
        .select('id')
        .eq('sale_id', saleId);
      expect(allocAfterConc ?? []).toHaveLength(1);
    });

    it('Task 3 DB: enforces NET_MATH_MISMATCH, tolerance boundary, variance acknowledgement/threshold, and Option 2 partial settlement + VARIANCE_FLAGGED', async () => {
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 5, 25);

      const saleRes = await admin.rpc('confirm_pos_checkout', {
        p_invoice_number: null,
        p_idempotency_key: `cod-t3-sale-${crypto.randomUUID()}`,
        p_warehouse_id: base.warehouseId,
        p_cash_session_id: adminCashSessionId,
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
        p_notes: 'COD sale for Task 3 variance DB test',
        p_seller_id: adminUserId,
        p_seller_name: 'DB Admin',
        p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 25, unitPriceKhr: 102500 }],
        p_payments: [],
        p_is_cod: true,
        p_courier_name: 'J&T Test Express',
        p_shipping_provider_id: base.shippingProviderId,
        p_recipient_name: 'Recipient Task3',
        p_recipient_phone: '012777666',
        p_recipient_address: 'Phnom Penh',
      });
      expect(saleRes.error).toBeNull();
      const saleId = saleRes.data as string;

      const shipRes = await fetch(`${baseUrl}/api/shipments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          shippingProviderId: base.shippingProviderId,
          saleId,
          awbNumber: `J019${Date.now().toString().slice(-8)}`,
          shipDate: '2026-12-01',
          codAmountKhr: 102500,
          deliveryFeeKhr: 6000,
          source: 'MANUAL',
        }),
      });
      expect(shipRes.status).toBe(201);
      const { shipment } = (await shipRes.json()) as { shipment: { id: string } };

      // 1. net != cod - fee rejected (400 VALIDATION_FAILED) even with acknowledgeVariance = true
      const netMath = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: `t3-db-netmath-${crypto.randomUUID()}`,
          shippingProviderId: base.shippingProviderId,
          payoutDate: '2026-12-01',
          paymentMethodId: base.bankMethodId,
          acknowledgeVariance: true,
          items: [
            {
              shipmentId: shipment.id,
              reportedCodKhr: 102500,
              reportedCourierFeeKhr: 1100,
              reportedNetPaidKhr: 99000,
            },
          ],
        }),
      });
      expect(netMath.status).toBe(400);

      // 2. Short payment without acknowledgement rejected (400)
      const unacked = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: `t3-db-unacked-${crypto.randomUUID()}`,
          shippingProviderId: base.shippingProviderId,
          payoutDate: '2026-12-01',
          paymentMethodId: base.bankMethodId,
          items: [
            {
              shipmentId: shipment.id,
              reportedCodKhr: 80000,
              reportedCourierFeeKhr: 800,
              reportedNetPaidKhr: 79200,
            },
          ],
        }),
      });
      expect(unacked.status).toBe(400);

      // 3. Cashier attempting acknowledgeVariance = true rejected (403)
      const cashierAck = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cashierAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: `t3-db-cashier-ack-${crypto.randomUUID()}`,
          shippingProviderId: base.shippingProviderId,
          payoutDate: '2026-12-01',
          paymentMethodId: base.bankMethodId,
          acknowledgeVariance: true,
          items: [
            {
              shipmentId: shipment.id,
              reportedCodKhr: 80000,
              reportedCourierFeeKhr: 800,
              reportedNetPaidKhr: 79200,
            },
          ],
        }),
      });
      expect(cashierAck.status).toBe(403);

      // 4. Admin self-approval threshold exceeded -> 403 SELF_APPROVAL_THRESHOLD_EXCEEDED
      const { data: settingsBefore } = await admin
        .from('system_settings')
        .select('self_approval_threshold_usd')
        .eq('id', 1)
        .single();
      const prevThreshold = settingsBefore?.self_approval_threshold_usd ?? null;

      await admin
        .from('system_settings')
        .update({ self_approval_threshold_usd: 1.0 })
        .eq('id', 1);
      try {
        const overThresh = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            idempotencyKey: `t3-db-overthresh-${crypto.randomUUID()}`,
            shippingProviderId: base.shippingProviderId,
            payoutDate: '2026-12-01',
            paymentMethodId: base.bankMethodId,
            acknowledgeVariance: true,
            items: [
              {
                shipmentId: shipment.id,
                reportedCodKhr: 80000,
                reportedCourierFeeKhr: 800,
                reportedNetPaidKhr: 79200,
              },
            ],
          }),
        });
        expect(overThresh.status).toBe(403);

        // 5. Raise threshold above shortage -> Option 2 partial settlement + VARIANCE_FLAGGED succeeds
        await admin
          .from('system_settings')
          .update({ self_approval_threshold_usd: 20.0 })
          .eq('id', 1);

        const partialOk = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            idempotencyKey: `t3-db-partial-${crypto.randomUUID()}`,
            shippingProviderId: base.shippingProviderId,
            payoutDate: '2026-12-01',
            paymentMethodId: base.bankMethodId,
            acknowledgeVariance: true,
            items: [
              {
                shipmentId: shipment.id,
                reportedCodKhr: 80000,
                reportedCourierFeeKhr: 800,
                reportedNetPaidKhr: 79200,
                varianceReasons: ['IGNORED_CLIENT_REASON'],
              },
            ],
          }),
        });
        expect(partialOk.status).toBe(201);

        const [{ data: updatedSale }, { data: updatedShip }] = await Promise.all([
          admin
            .from('sales')
            .select('status, delivery_status, paid_usd, outstanding_usd')
            .eq('id', saleId)
            .single(),
          admin
            .from('courier_shipments')
            .select('reconciliation_status, variance_reason, shortage_amount_khr')
            .eq('id', shipment.id)
            .single(),
        ]);

        // Only 80,000 / 4100 = 19.5122 USD paid; ~5.4878 USD remains open under COD!
        expect(updatedSale?.status).toBe('COD');
        expect(updatedSale?.delivery_status).not.toBe('COLLECTED');
        expect(Number(updatedSale?.paid_usd)).toBeCloseTo(19.5122, 3);
        expect(Number(updatedSale?.outstanding_usd)).toBeCloseTo(5.4878, 3);

        expect(updatedShip?.reconciliation_status).toBe('VARIANCE_FLAGGED');
        expect(Number(updatedShip?.shortage_amount_khr)).toBe(22200); // (102500 - 1100) - 79200
        expect(String(updatedShip?.variance_reason)).toContain('COD_AMOUNT_MISMATCH');
        expect(String(updatedShip?.variance_reason)).toContain('SHORT_PAYMENT');
        expect(String(updatedShip?.variance_reason)).not.toContain('IGNORED_CLIENT_REASON');
      } finally {
        await admin
          .from('system_settings')
          .update({ self_approval_threshold_usd: prevThreshold })
          .eq('id', 1);
      }
    });

    it('Task 4: attach_courier_waybill_atomic validates COD sale eligibility, defaults COD to outstanding_usd * fx, honors auto_transit_on_waybill_attach, and blocks duplicate AWB/sale (23505)', async () => {
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 10, 25);

      const [{ data: codSaleId, error: codErr }, { data: completedSaleId, error: compErr }] =
        await Promise.all([
          admin.rpc('confirm_pos_checkout', {
            p_invoice_number: null,
            p_idempotency_key: `t4-cod-${crypto.randomUUID()}`,
            p_warehouse_id: base.warehouseId,
            p_cash_session_id: adminCashSessionId,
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
            p_notes: 'Task 4 DB test COD sale',
            p_seller_id: adminUserId,
            p_seller_name: 'DB Admin',
            p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 25, unitPriceKhr: 102500 }],
            p_payments: [],
            p_is_cod: true,
            p_courier_name: null,
            p_shipping_provider_id: null,
            p_recipient_name: 'T4 COD',
            p_recipient_phone: '012333444',
            p_recipient_address: 'Phnom Penh',
          }),
          admin.rpc('confirm_pos_checkout', {
            p_invoice_number: null,
            p_idempotency_key: `t4-comp-${crypto.randomUUID()}`,
            p_warehouse_id: base.warehouseId,
            p_cash_session_id: adminCashSessionId,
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
            p_notes: 'Task 4 DB test COMPLETED sale',
            p_seller_id: adminUserId,
            p_seller_name: 'DB Admin',
            p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 25, unitPriceKhr: 102500 }],
            p_payments: [
              {
                paymentMethodId: base.cashMethodId,
                currencyCode: 'USD',
                amountOriginal: 25,
                amountUsd: 25,
                referenceNo: null,
              },
            ],
            p_is_cod: false,
            p_courier_name: null,
            p_shipping_provider_id: null,
            p_recipient_name: null,
            p_recipient_phone: null,
            p_recipient_address: null,
          }),
        ]);
      expect(codErr).toBeNull();
      expect(compErr).toBeNull();

      // 1. COMPLETED sale rejected via POST /api/shipments
      const rejectComp = await fetch(`${baseUrl}/api/shipments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          shippingProviderId: base.shippingProviderId,
          saleId: completedSaleId,
          awbNumber: `J018${Date.now().toString().slice(-8)}`,
          shipDate: '2026-12-01',
        }),
      });
      expect(rejectComp.status).toBe(400);

      // 2. Omitting codAmountKhr defaults to 25 * 4100 = 102500 and auto-transits PENDING_DISPATCH -> IN_TRANSIT
      const awbOk = `J017${Date.now().toString().slice(-8)}`;
      const attachOk = await fetch(`${baseUrl}/api/shipments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          shippingProviderId: base.shippingProviderId,
          saleId: codSaleId,
          awbNumber: awbOk,
          shipDate: '2026-12-01',
          deliveryFeeKhr: 6000,
        }),
      });
      expect(attachOk.status).toBe(201);
      const attachBody = (await attachOk.json()) as {
        saleAutoTransitioned: boolean;
        saleDeliveryStatus: string | null;
        shipment: { id: string; codAmountKhr: number };
      };
      expect(attachBody.shipment.codAmountKhr).toBe(102500);
      expect(attachBody.saleAutoTransitioned).toBe(true);
      expect(attachBody.saleDeliveryStatus).toBe('IN_TRANSIT');

      // 3. Direct RPC duplicate AWB triggers unique_violation mapped to CONFLICT_DUPLICATE
      const dupRpc = await admin.rpc('attach_courier_waybill_atomic', {
        p_shipment_id: null,
        p_shipping_provider_id: base.shippingProviderId,
        p_sale_id: null,
        p_update_sale_id: false,
        p_awb_number: awbOk,
        p_payload: { ship_date: '2026-12-01', delivery_fee_khr: 6000, cod_amount_khr: 0 },
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_default_fx_rate: 4100,
        p_override_cod_reason: null,
        p_can_approve_review: true,
        p_extraction_id: null,
      });
      expect(dupRpc.error?.message).toMatch(/CONFLICT_DUPLICATE/i);
    });

    it('Task 5: DB RPC rejects malformed JTE AWB, AI creation without extractionId, and DRAFT_AI/NEEDS_RESCAN payout settlement', async () => {
      // 1. Malformed JTE AWB rejected at API & RPC
      const badAwbRes = await fetch(`${baseUrl}/api/shipments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          shippingProviderId: base.shippingProviderId,
          awbNumber: 'BAD-AWB-123',
          shipDate: '2026-12-01',
        }),
      });
      expect(badAwbRes.status).toBe(400);

      // 2. source = 'AI' without p_extraction_id rejected in attach_courier_waybill_atomic
      const aiNoExtRpc = await admin.rpc('attach_courier_waybill_atomic', {
        p_shipment_id: null,
        p_shipping_provider_id: base.shippingProviderId,
        p_sale_id: null,
        p_update_sale_id: false,
        p_awb_number: `J016${Date.now().toString().slice(-8)}`,
        p_payload: { ship_date: '2026-12-01', source: 'AI', cod_amount_khr: 0 },
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_default_fx_rate: 4100,
        p_override_cod_reason: null,
        p_can_approve_review: true,
        p_extraction_id: null,
      });
      expect(aiNoExtRpc.error?.message).toMatch(/extractionId/i);

      // 3. source = 'SCAN' without barcodes forces NEEDS_RESCAN and is blocked from payout settlement
      const scanAwb = `J015${Date.now().toString().slice(-8)}`;
      const scanRes = await fetch(`${baseUrl}/api/shipments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          shippingProviderId: base.shippingProviderId,
          awbNumber: scanAwb,
          shipDate: '2026-12-01',
          source: 'SCAN',
          reviewStatus: 'APPROVED',
          codAmountKhr: 0,
        }),
      });
      expect(scanRes.status).toBe(201);
      const scanBody = (await scanRes.json()) as { shipment: { id: string; reviewStatus: string } };
      expect(scanBody.shipment.reviewStatus).toBe('NEEDS_RESCAN');

      const settleRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: `t5-rescan-block-${crypto.randomUUID()}`,
          shippingProviderId: base.shippingProviderId,
          payoutDate: '2026-12-01',
          paymentMethodId: base.bankMethodId,
          items: [
            {
              shipmentId: scanBody.shipment.id,
              reportedCodKhr: 0,
              reportedCourierFeeKhr: 0,
              reportedNetPaidKhr: 0,
            },
          ],
        }),
      });
      expect(settleRes.status).toBe(400);
    });

    it('Task 4 DB (0031): rejects duplicate (shipping_provider_id, source_file_sha256), allows corrected hash and NULL weekly-close batches', async () => {
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 10, 25);

      const createAndAttach = async (suffix: string) => {
        const saleRes = await admin.rpc('confirm_pos_checkout', {
          p_invoice_number: null,
          p_idempotency_key: `t4hash-sale-${suffix}-${crypto.randomUUID()}`,
          p_warehouse_id: base.warehouseId,
          p_cash_session_id: adminCashSessionId,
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
          p_notes: `Task 4 hash DB test ${suffix}`,
          p_seller_id: adminUserId,
          p_seller_name: 'DB Admin',
          p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: 25, unitPriceKhr: 102500 }],
          p_payments: [],
          p_is_cod: true,
          p_courier_name: 'J&T Test Express',
          p_shipping_provider_id: base.shippingProviderId,
          p_recipient_name: `Recipient ${suffix}`,
          p_recipient_phone: '012999888',
          p_recipient_address: 'Phnom Penh',
        });
        expect(saleRes.error).toBeNull();
        const saleId = saleRes.data as string;

        const shipRes = await fetch(`${baseUrl}/api/shipments`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            shippingProviderId: base.shippingProviderId,
            saleId,
            awbNumber: `J019${Math.floor(10000000 + Math.random() * 90000000)}`,
            shipDate: '2026-12-01',
            codAmountKhr: 102500,
            deliveryFeeKhr: 6000,
            source: 'MANUAL',
          }),
        });
        expect(shipRes.status).toBe(201);
        const { shipment } = (await shipRes.json()) as { shipment: { id: string } };
        return shipment.id;
      };

      const [ship1, ship2, ship3] = await Promise.all([
        createAndAttach('h1'),
        createAndAttach('h2'),
        createAndAttach('h3'),
      ]);

      const fileHash1 = '1'.repeat(64);
      const fileHash2 = '2'.repeat(64);

      // Concurrent confirm with same file hash & different keys -> only 1 succeeds (201 vs 409)
      const [r1, r2] = await Promise.all([
        fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            idempotencyKey: `t4hash-c1-${crypto.randomUUID()}`,
            shippingProviderId: base.shippingProviderId,
            payoutDate: '2026-12-01',
            paymentMethodId: base.bankMethodId,
            sourceFilename: 'jt-dup.xlsx',
            sourceFileSha256: fileHash1,
            items: [
              {
                shipmentId: ship1,
                reportedCodKhr: 102500,
                reportedCourierFeeKhr: 1100,
                reportedNetPaidKhr: 101400,
              },
            ],
          }),
        }),
        fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            idempotencyKey: `t4hash-c2-${crypto.randomUUID()}`,
            shippingProviderId: base.shippingProviderId,
            payoutDate: '2026-12-01',
            paymentMethodId: base.bankMethodId,
            sourceFilename: 'jt-dup.xlsx',
            sourceFileSha256: fileHash1,
            items: [
              {
                shipmentId: ship2,
                reportedCodKhr: 102500,
                reportedCourierFeeKhr: 1100,
                reportedNetPaidKhr: 101400,
              },
            ],
          }),
        }),
      ]);
      expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([201, 409]);

      // Corrected file with a different SHA-256 succeeds for remaining shipment
      const r3 = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: `t4hash-mod-${crypto.randomUUID()}`,
          shippingProviderId: base.shippingProviderId,
          payoutDate: '2026-12-01',
          paymentMethodId: base.bankMethodId,
          sourceFilename: 'jt-corrected.xlsx',
          sourceFileSha256: fileHash2,
          items: [
            {
              shipmentId: r1.status === 201 ? ship2 : ship1,
              reportedCodKhr: 102500,
              reportedCourierFeeKhr: 1100,
              reportedNetPaidKhr: 101400,
            },
          ],
        }),
      });
      expect(r3.status).toBe(201);

      // Weekly Close (sourceFileSha256 omitted -> NULL) also succeeds alongside existing NULL batches
      const rNull = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          idempotencyKey: `t4hash-null-${crypto.randomUUID()}`,
          shippingProviderId: base.shippingProviderId,
          payoutDate: '2026-12-01',
          paymentMethodId: base.bankMethodId,
          items: [
            {
              shipmentId: ship3,
              reportedCodKhr: 102500,
              reportedCourierFeeKhr: 1100,
              reportedNetPaidKhr: 101400,
            },
          ],
        }),
      });
      expect(rNull.status).toBe(201);
    });
  },
);

