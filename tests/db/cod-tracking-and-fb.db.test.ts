import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALLOW_ANON_DB_TESTS,
  cleanupDbTestUsers,
  createDbTestUser,
  createRegisterAndOpenSession,
  createSeededVariant,
  createServiceRoleClient,
  type DbBaseContext,
  ensureBaseCatalogAndSeedData,
} from './helpers';

function randomJteAwb(prefix = 'J01'): string {
  const digits = Math.floor(100_000_000 + Math.random() * 900_000_000);
  return `${prefix}${digits}`;
}

describe.skipIf(!ALLOW_ANON_DB_TESTS)(
  'Real Postgres DB (0037-0045): COD Facebook Sync, Quota, Atomic Received/Not-Received, Image Integrity & Provider-Aware Waybills',
  () => {
    let admin: SupabaseClient;
    const createdUserIds: string[] = [];
    let base: DbBaseContext;
    let adminUserId = '';
    let cashierUserId = '';
    let adminCashSessionId = '';

    beforeAll(async () => {
      admin = createServiceRoleClient();
      base = await ensureBaseCatalogAndSeedData(admin);
      const [adminUser, cashierUser] = await Promise.all([
        createDbTestUser(admin, 'admin', 'cod0040_adm', createdUserIds),
        createDbTestUser(admin, 'cashier', 'cod0040_csh', createdUserIds),
      ]);
      adminUserId = adminUser.userId;
      cashierUserId = cashierUser.userId;
      const sess = await createRegisterAndOpenSession(admin, base.warehouseId, adminUserId);
      adminCashSessionId = sess.cashSessionId;
    });

    afterAll(async () => {
      await cleanupDbTestUsers(admin, createdUserIds);
    });

    async function createCodSale(opts: {
      variantId: string;
      priceUsd?: number;
      fbPage?: string | null;
      customerId?: string | null;
      notes?: string;
    }): Promise<string> {
      const fxRate = 4100;
      const priceUsd = opts.priceUsd ?? 35;
      const totalKhr = priceUsd * fxRate;
      const { data: saleId, error: saleErr } = await admin.rpc('confirm_pos_checkout', {
        p_invoice_number: null,
        p_idempotency_key: `db-cod-${crypto.randomUUID()}`,
        p_warehouse_id: base.warehouseId,
        p_cash_session_id: adminCashSessionId,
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
        p_notes: opts.notes ?? 'DB test COD sale',
        p_seller_id: adminUserId,
        p_seller_name: 'DB Admin',
        p_items: [{ variantId: opts.variantId, quantityPcs: 1, unitPriceUsd: priceUsd, unitPriceKhr: totalKhr }],
        p_payments: [],
        p_is_cod: true,
        p_courier_name: 'J&T Express',
        p_shipping_provider_id: base.shippingProviderId,
        p_recipient_name: 'Sophea Test',
        p_recipient_phone: '012333444',
        p_recipient_address: 'Phnom Penh',
        p_recipient_fb_name: opts.fbPage ?? null,
      });
      if (saleErr || !saleId) {
        throw new Error(`confirm_pos_checkout failed: ${saleErr?.message}`);
      }
      return String(saleId);
    }

    async function createPrivateFile(opts: {
      entityType: string;
      uploadedBy: string;
      deletedAt?: string | null;
    }): Promise<string> {
      const { data, error } = await admin
        .from('file_metadata')
        .insert({
          bucket_name: 'retailpro-private',
          storage_path: `courier_waybill/2026-12-15/${crypto.randomUUID()}-wb.png`,
          original_filename: 'wb.png',
          mime_type: 'image/png',
          size_bytes: 1024,
          entity_type: opts.entityType,
          is_private: true,
          uploaded_by: opts.uploadedBy,
          deleted_at: opts.deletedAt ?? null,
        })
        .select('id')
        .single();
      if (error || !data) {
        throw new Error(`file_metadata insert failed: ${error?.message}`);
      }
      return String(data.id);
    }

    it('persists recipient_fb_name_snapshot on sales and syncs customers.facebook_name on COD checkout (0039)', async () => {
      const priceUsd = 30;
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 5, priceUsd);

      const suffix = crypto.randomUUID().slice(0, 6);
      const { data: customer, error: custErr } = await admin
        .from('customers')
        .insert({
          customer_code: `CUST-FB-${suffix}`,
          full_name: `FB Customer ${suffix}`,
          phone: `012${Math.floor(100000 + Math.random() * 899999)}`,
          address: 'Phnom Penh',
        })
        .select('id')
        .single();
      if (custErr || !customer) {
        throw new Error(`Failed creating test customer: ${custErr?.message}`);
      }

      const fbPage = `Sokha Boutique ${suffix}`;
      const saleId = await createCodSale({
        variantId,
        priceUsd,
        fbPage,
        customerId: customer.id,
        notes: 'DB test 0039 FB sync',
      });

      const [{ data: saleRow }, { data: custRow }] = await Promise.all([
        admin
          .from('sales')
          .select('id, status, recipient_fb_name_snapshot')
          .eq('id', saleId)
          .single(),
        admin
          .from('customers')
          .select('id, facebook_name')
          .eq('id', customer.id)
          .single(),
      ]);

      expect(saleRow?.status).toBe('COD');
      expect(saleRow?.recipient_fb_name_snapshot).toBe(fbPage);
      expect(custRow?.facebook_name).toBe(fbPage);
    });

    it('enforces consume_waybill_ai_daily_quota without 42702 ambiguity, handles concurrent caps, and releases failed slots (0038)', async () => {
      const { data: prevSettings } = await admin
        .from('system_settings')
        .select('waybill_ai_daily_user_limit, waybill_ai_daily_global_limit')
        .eq('id', 1)
        .single();

      const usageDate = '2026-12-19';
      await admin
        .from('system_settings')
        .update({ waybill_ai_daily_user_limit: 2, waybill_ai_daily_global_limit: 1000 })
        .eq('id', 1);

      try {
        // Concurrent 3 calls against cap = 2 -> exactly 2 allowed, 1 denied, zero 42702 errors
        const results = await Promise.all([
          admin.rpc('consume_waybill_ai_daily_quota', { p_user_id: cashierUserId, p_usage_date: usageDate }),
          admin.rpc('consume_waybill_ai_daily_quota', { p_user_id: cashierUserId, p_usage_date: usageDate }),
          admin.rpc('consume_waybill_ai_daily_quota', { p_user_id: cashierUserId, p_usage_date: usageDate }),
        ]);

        for (const r of results) {
          expect(r.error).toBeNull();
        }
        const rows = results.map((r) => (r.data as Array<{ allowed: boolean; limit_scope: string | null }>)[0]!);
        expect(rows.filter((x) => x.allowed)).toHaveLength(2);
        expect(rows.filter((x) => !x.allowed && x.limit_scope === 'USER')).toHaveLength(1);

        // Releasing 1 slot allows another consume call to succeed
        const relRes = await admin.rpc('release_waybill_ai_daily_quota', {
          p_user_id: cashierUserId,
          p_usage_date: usageDate,
        });
        expect(relRes.error).toBeNull();

        const retryRes = await admin.rpc('consume_waybill_ai_daily_quota', {
          p_user_id: cashierUserId,
          p_usage_date: usageDate,
        });
        expect(retryRes.error).toBeNull();
        expect((retryRes.data as Array<{ allowed: boolean }>)[0]?.allowed).toBe(true);
      } finally {
        if (prevSettings) {
          await admin
            .from('system_settings')
            .update({
              waybill_ai_daily_user_limit: prevSettings.waybill_ai_daily_user_limit,
              waybill_ai_daily_global_limit: prevSettings.waybill_ai_daily_global_limit,
            })
            .eq('id', 1);
        }
      }
    });

    it('enforces mandatory sale_id, blocks unlinking, and validates waybill_image_file_id ownership/entity/1-to-1 uniqueness (0040 & 0044)', async () => {
      const fxRate = 4100;
      const priceUsd = 40;
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 8, priceUsd);

      // 1. Unlinked CREATE (p_sale_id = null) must FAIL
      const unlinkedRes = await admin.rpc('attach_courier_waybill_atomic', {
        p_shipment_id: null,
        p_shipping_provider_id: base.shippingProviderId,
        p_sale_id: null,
        p_update_sale_id: false,
        p_awb_number: randomJteAwb('J01'),
        p_payload: { ship_date: '2026-12-15', source: 'MANUAL' },
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_default_fx_rate: fxRate,
        p_override_cod_reason: null,
        p_can_approve_review: true,
        p_extraction_id: null,
      });
      expect(unlinkedRes.error?.message).toContain('VALIDATION_FAILED');

      const [saleId, secondSaleId] = await Promise.all([
        createCodSale({ variantId, priceUsd, fbPage: 'Sophea Shop' }),
        createCodSale({ variantId, priceUsd, fbPage: 'Second Shop' }),
      ]);

      const [validFileId, deletedFileId, wrongEntityFileId, foreignFileId] = await Promise.all([
        createPrivateFile({ entityType: 'COURIER_WAYBILL', uploadedBy: adminUserId }),
        createPrivateFile({
          entityType: 'COURIER_WAYBILL',
          uploadedBy: adminUserId,
          deletedAt: new Date().toISOString(),
        }),
        createPrivateFile({ entityType: 'STORE_LOGO', uploadedBy: adminUserId }),
        createPrivateFile({ entityType: 'COURIER_WAYBILL', uploadedBy: cashierUserId }),
      ]);

      // 2. Deleted / wrong entity / missing / foreign (when !can_manage_all) files must FAIL (0044)
      for (const badFileId of [deletedFileId, wrongEntityFileId, crypto.randomUUID()]) {
        const badRes = await admin.rpc('attach_courier_waybill_atomic', {
          p_shipment_id: null,
          p_shipping_provider_id: base.shippingProviderId,
          p_sale_id: saleId,
          p_update_sale_id: true,
          p_awb_number: randomJteAwb('J01'),
          p_payload: { ship_date: '2026-12-15', waybill_image_file_id: badFileId, source: 'MANUAL' },
          p_actor_user_id: adminUserId,
          p_can_manage_all: true,
          p_default_fx_rate: fxRate,
          p_override_cod_reason: null,
          p_can_approve_review: true,
          p_extraction_id: null,
        });
        expect(badRes.error).not.toBeNull();
      }

      const foreignDenied = await admin.rpc('attach_courier_waybill_atomic', {
        p_shipment_id: null,
        p_shipping_provider_id: base.shippingProviderId,
        p_sale_id: saleId,
        p_update_sale_id: true,
        p_awb_number: randomJteAwb('J01'),
        p_payload: { ship_date: '2026-12-15', waybill_image_file_id: foreignFileId, source: 'MANUAL' },
        p_actor_user_id: adminUserId,
        p_can_manage_all: false,
        p_default_fx_rate: fxRate,
        p_override_cod_reason: null,
        p_can_approve_review: true,
        p_extraction_id: null,
      });
      expect(foreignDenied.error?.message).toContain('AUTH_FORBIDDEN');

      // 3. Valid COURIER_WAYBILL file attaches cleanly
      const awb = randomJteAwb('J01');
      const createRes = await admin.rpc('attach_courier_waybill_atomic', {
        p_shipment_id: null,
        p_shipping_provider_id: base.shippingProviderId,
        p_sale_id: saleId,
        p_update_sale_id: true,
        p_awb_number: awb,
        p_payload: {
          ship_date: '2026-12-15',
          delivery_fee_khr: 6000,
          waybill_image_file_id: validFileId,
          source: 'MANUAL',
        },
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_default_fx_rate: fxRate,
        p_override_cod_reason: null,
        p_can_approve_review: true,
        p_extraction_id: null,
      });
      expect(createRes.error).toBeNull();
      const shipmentId = (createRes.data as { shipmentId: string }).shipmentId;

      // 4. Reusing validFileId on secondSaleId must FAIL with CONFLICT_DUPLICATE (0044)
      const dupImgRes = await admin.rpc('attach_courier_waybill_atomic', {
        p_shipment_id: null,
        p_shipping_provider_id: base.shippingProviderId,
        p_sale_id: secondSaleId,
        p_update_sale_id: true,
        p_awb_number: randomJteAwb('J01'),
        p_payload: {
          ship_date: '2026-12-15',
          waybill_image_file_id: validFileId,
          source: 'MANUAL',
        },
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_default_fx_rate: fxRate,
        p_override_cod_reason: null,
        p_can_approve_review: true,
        p_extraction_id: null,
      });
      expect(dupImgRes.error?.message).toContain('CONFLICT_DUPLICATE');

      // 5. Attempting to unlink existing waybill (p_update_sale_id: true, p_sale_id: null) must FAIL
      const unlinkRes = await admin.rpc('attach_courier_waybill_atomic', {
        p_shipment_id: shipmentId,
        p_shipping_provider_id: null,
        p_sale_id: null,
        p_update_sale_id: true,
        p_awb_number: null,
        p_payload: {},
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_default_fx_rate: fxRate,
        p_override_cod_reason: null,
        p_can_approve_review: true,
        p_extraction_id: null,
      });
      expect(unlinkRes.error?.message).toContain('VALIDATION_FAILED');
    });

    it('handles mark_cod_received_atomic & mark_cod_not_received_atomic atomically under locks, idempotency & guards (0043)', async () => {
      const fxRate = 4100;
      const priceUsd = 45;
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 10, priceUsd);

      const [saleHappyId, saleConcurrentId, saleOverrideId, saleNotReceivedId] = await Promise.all([
        createCodSale({ variantId, priceUsd }),
        createCodSale({ variantId, priceUsd }),
        createCodSale({ variantId, priceUsd }),
        createCodSale({ variantId, priceUsd }),
      ]);

      // Attach approved waybills to happy & concurrent sales
      for (const sid of [saleHappyId, saleConcurrentId]) {
        const res = await admin.rpc('attach_courier_waybill_atomic', {
          p_shipment_id: null,
          p_shipping_provider_id: base.shippingProviderId,
          p_sale_id: sid,
          p_update_sale_id: true,
          p_awb_number: randomJteAwb('J01'),
          p_payload: { ship_date: '2026-12-16', source: 'MANUAL' },
          p_actor_user_id: adminUserId,
          p_can_manage_all: true,
          p_default_fx_rate: fxRate,
          p_override_cod_reason: null,
          p_can_approve_review: true,
          p_extraction_id: null,
        });
        expect(res.error).toBeNull();
      }

      // 1. Happy path + idempotency replay
      const idempKey = `db-recv-happy-${crypto.randomUUID()}`;
      const recvRes = await admin.rpc('mark_cod_received_atomic', {
        p_sale_id: saleHappyId,
        p_idempotency_key: idempKey,
        p_payment_date: '2026-12-16',
        p_notes: 'Recipient paid courier in full',
        p_actor_user_id: adminUserId,
        p_override_no_waybill_reason: null,
        p_fx_rate_snapshot: fxRate,
      });
      expect(recvRes.error).toBeNull();
      const recvRow = (recvRes.data as Array<Record<string, unknown>>)[0]!;
      expect(recvRow.idempotent_replay).toBe(false);
      expect(recvRow.received_at).toBeTruthy();
      expect(recvRow.received_by).toBe(adminUserId);
      expect(recvRow.received_note).toBe('Recipient paid courier in full');

      const { data: happySaleAfter } = await admin
        .from('sales')
        .select('status, delivery_status, outstanding_usd')
        .eq('id', saleHappyId)
        .single();
      expect(happySaleAfter?.status).toBe('COMPLETED');
      expect(happySaleAfter?.delivery_status).toBe('COLLECTED');
      expect(Number(happySaleAfter?.outstanding_usd)).toBe(0);

      const { data: happyPay } = await admin
        .from('payments')
        .select('id, cash_session_id')
        .eq('id', String(recvRow.payment_id))
        .single();
      expect(happyPay?.cash_session_id).toBeNull();

      const replayRes = await admin.rpc('mark_cod_received_atomic', {
        p_sale_id: saleHappyId,
        p_idempotency_key: idempKey,
        p_payment_date: '2026-12-16',
        p_notes: 'Recipient paid courier in full',
        p_actor_user_id: adminUserId,
        p_override_no_waybill_reason: null,
        p_fx_rate_snapshot: fxRate,
      });
      expect(replayRes.error).toBeNull();
      const replayRow = (replayRes.data as Array<Record<string, unknown>>)[0]!;
      expect(replayRow.idempotent_replay).toBe(true);
      expect(replayRow.payment_id).toBe(recvRow.payment_id);

      // 2. Concurrent race with distinct keys -> only 1 payment created
      const [c1, c2] = await Promise.all([
        admin.rpc('mark_cod_received_atomic', {
          p_sale_id: saleConcurrentId,
          p_idempotency_key: `db-recv-c1-${crypto.randomUUID()}`,
          p_payment_date: '2026-12-16',
          p_notes: null,
          p_actor_user_id: adminUserId,
          p_override_no_waybill_reason: null,
          p_fx_rate_snapshot: fxRate,
        }),
        admin.rpc('mark_cod_received_atomic', {
          p_sale_id: saleConcurrentId,
          p_idempotency_key: `db-recv-c2-${crypto.randomUUID()}`,
          p_payment_date: '2026-12-16',
          p_notes: null,
          p_actor_user_id: adminUserId,
          p_override_no_waybill_reason: null,
          p_fx_rate_snapshot: fxRate,
        }),
      ]);
      expect(c1.error).toBeNull();
      expect(c2.error).toBeNull();
      const c1Row = (c1.data as Array<{ payment_id: string; idempotent_replay: boolean }>)[0]!;
      const c2Row = (c2.data as Array<{ payment_id: string; idempotent_replay: boolean }>)[0]!;
      expect(c1Row.payment_id).toBe(c2Row.payment_id);
      expect([c1Row.idempotent_replay, c2Row.idempotent_replay].sort()).toEqual([false, true]);

      // 3. Missing waybill blocked without override, allowed + audited with override
      const blockedNoWb = await admin.rpc('mark_cod_received_atomic', {
        p_sale_id: saleOverrideId,
        p_idempotency_key: `db-recv-nowb-block-${crypto.randomUUID()}`,
        p_payment_date: '2026-12-16',
        p_notes: null,
        p_actor_user_id: adminUserId,
        p_override_no_waybill_reason: null,
        p_fx_rate_snapshot: fxRate,
      });
      expect(blockedNoWb.error?.message).toContain('VALIDATION_FAILED');

      const { count: payBeforeOverride } = await admin
        .from('payment_allocations')
        .select('id', { count: 'exact', head: true })
        .eq('sale_id', saleOverrideId);
      expect(payBeforeOverride).toBe(0);

      const overrideOk = await admin.rpc('mark_cod_received_atomic', {
        p_sale_id: saleOverrideId,
        p_idempotency_key: `db-recv-nowb-ok-${crypto.randomUUID()}`,
        p_payment_date: '2026-12-16',
        p_notes: 'Direct driver cash transfer',
        p_actor_user_id: adminUserId,
        p_override_no_waybill_reason: 'Customer picked up parcel before courier scan',
        p_fx_rate_snapshot: fxRate,
      });
      expect(overrideOk.error).toBeNull();

      const { data: overrideAudits } = await admin
        .from('audit_logs')
        .select('metadata')
        .eq('record_id', saleOverrideId);
      expect(
        (overrideAudits ?? []).some(
          (a) => (a.metadata as { event?: string } | null)?.event === 'COD_DISPATCH_NO_WAYBILL_OVERRIDE',
        ),
      ).toBe(true);

      // 4. mark_cod_not_received_atomic: FAILED -> idempotent -> BLOCKED on mark_cod_received_atomic
      const notRecvFail = await admin.rpc('mark_cod_not_received_atomic', {
        p_sale_id: saleNotReceivedId,
        p_outcome: 'FAILED',
        p_reason: 'Customer unreachable',
        p_fx_rate_snapshot: fxRate,
        p_items: null,
        p_actor_user_id: adminUserId,
      });
      expect(notRecvFail.error).toBeNull();
      expect((notRecvFail.data as Array<{ outcome: string }>)[0]?.outcome).toBe('FAILED');

      const recvBlockedAfterFail = await admin.rpc('mark_cod_received_atomic', {
        p_sale_id: saleNotReceivedId,
        p_idempotency_key: `db-recv-fail-blk-${crypto.randomUUID()}`,
        p_payment_date: '2026-12-16',
        p_notes: null,
        p_actor_user_id: adminUserId,
        p_override_no_waybill_reason: 'Trying after failure',
        p_fx_rate_snapshot: fxRate,
      });
      expect(recvBlockedAfterFail.error?.message).toContain('VALIDATION_FAILED');
    });

    it('seeds VET & OTHER with awb_pattern IS NULL and holds non-JTE AI waybills as DRAFT_AI without requiring barcodes (0045)', async () => {
      const fxRate = 4100;
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 5, 25);
      const vetSaleId = await createCodSale({ variantId, priceUsd: 25 });

      const { data: vetProvider, error: vetErr } = await admin
        .from('shipping_providers')
        .select('id, code, awb_pattern')
        .eq('code', 'VET')
        .single();
      expect(vetErr).toBeNull();
      expect(vetProvider?.awb_pattern).toBeNull();

      const { data: extRow, error: extErr } = await admin
        .from('courier_waybill_extractions')
        .insert({
          shipping_provider_id: vetProvider!.id,
          awb_number: 'SYNTHETIC-VET-DB-01',
          barcode_top_awb: null,
          barcode_bottom_awb: null,
          triple_check_passed: false,
          ai_confidence: 0.91,
          ai_raw_json: { synthetic: true },
          extracted_draft: { awbNumber: 'SYNTHETIC-VET-DB-01' },
          min_confidence_threshold: 0.7,
          created_by: adminUserId,
        })
        .select('id')
        .single();
      if (extErr || !extRow) {
        throw new Error(`Failed inserting extraction: ${extErr?.message}`);
      }

      const attachVetRes = await admin.rpc('attach_courier_waybill_atomic', {
        p_shipment_id: null,
        p_shipping_provider_id: vetProvider!.id,
        p_sale_id: vetSaleId,
        p_update_sale_id: true,
        p_awb_number: 'SYNTHETIC-VET-DB-01',
        p_payload: {
          ship_date: '2026-12-16',
          delivery_fee_khr: 8000,
          source: 'AI',
        },
        p_actor_user_id: adminUserId,
        p_can_manage_all: true,
        p_default_fx_rate: fxRate,
        p_override_cod_reason: null,
        p_can_approve_review: true,
        p_extraction_id: extRow.id,
      });
      expect(attachVetRes.error).toBeNull();
      const vetShipId = (attachVetRes.data as { shipmentId: string }).shipmentId;

      const { data: vetShip } = await admin
        .from('courier_shipments')
        .select('review_status, barcode_top_awb, barcode_bottom_awb')
        .eq('id', vetShipId)
        .single();
      expect(vetShip?.review_status).toBe('DRAFT_AI');
      expect(vetShip?.barcode_top_awb).toBeNull();
      expect(vetShip?.barcode_bottom_awb).toBeNull();
    });
  },
);
