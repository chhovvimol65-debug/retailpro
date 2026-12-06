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

      // Attach courier waybills via real POST /api/shipments
      const createShipment = async (saleId: string, suffix: string) => {
        const awb = `AWB${suffix}${Date.now().toString().slice(-6)}`;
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

      const shipmentDeliveredId = await createShipment(saleDeliveredId, 'OK');
      const shipmentFailedId = await createShipment(saleFailedId, 'FL');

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
      expect(batchFailed.status).toBe(422);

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

      // 5. No double payout: same idempotencyKey replays 200 without duplicate payment; new key returns 409
      const replayRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(batchPayload),
      });
      expect(replayRes.status).toBe(200);
      const replayJson = (await replayRes.json()) as { idempotentReplay?: boolean };
      expect(replayJson.idempotentReplay).toBe(true);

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
  },
);
