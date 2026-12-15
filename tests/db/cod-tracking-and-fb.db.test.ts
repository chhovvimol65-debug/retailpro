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
  'Real Postgres DB (0037-0040): COD Facebook Sync, Mandatory Waybill Linkage, Private Photo & Receipt Audit',
  () => {
    let admin: SupabaseClient;
    const createdUserIds: string[] = [];
    let base: DbBaseContext;
    let adminUserId = '';
    let adminCashSessionId = '';

    beforeAll(async () => {
      admin = createServiceRoleClient();
      base = await ensureBaseCatalogAndSeedData(admin);
      const adminUser = await createDbTestUser(admin, 'admin', 'cod0040_adm', createdUserIds);
      adminUserId = adminUser.userId;
      const sess = await createRegisterAndOpenSession(admin, base.warehouseId, adminUserId);
      adminCashSessionId = sess.cashSessionId;
    });

    afterAll(async () => {
      await cleanupDbTestUsers(admin, createdUserIds);
    });

    it('persists recipient_fb_name_snapshot on sales and syncs customers.facebook_name on COD checkout (0039)', async () => {
      const fxRate = 4100;
      const priceUsd = 30;
      const totalKhr = priceUsd * fxRate;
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
      const { data: saleId, error: saleErr } = await admin.rpc('confirm_pos_checkout', {
        p_invoice_number: null,
        p_idempotency_key: `db-0039-fb-${crypto.randomUUID()}`,
        p_warehouse_id: base.warehouseId,
        p_cash_session_id: adminCashSessionId,
        p_customer_id: customer.id,
        p_price_type: 'RETAIL',
        p_currency_code: 'USD',
        p_fx_rate_snapshot: fxRate,
        p_discount_type: 'NONE',
        p_discount_value: 0,
        p_discount_usd: 0,
        p_subtotal_usd: priceUsd,
        p_total_usd: priceUsd,
        p_total_khr: totalKhr,
        p_notes: 'DB test 0039 FB sync',
        p_seller_id: adminUserId,
        p_seller_name: 'DB Admin',
        p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: priceUsd, unitPriceKhr: totalKhr }],
        p_payments: [],
        p_is_cod: true,
        p_courier_name: 'J&T Express',
        p_shipping_provider_id: base.shippingProviderId,
        p_recipient_name: `FB Customer ${suffix}`,
        p_recipient_phone: '012333444',
        p_recipient_address: 'Phnom Penh',
        p_recipient_fb_name: fbPage,
      });
      expect(saleErr).toBeNull();
      expect(typeof saleId).toBe('string');

      const [{ data: saleRow }, { data: custRow }] = await Promise.all([
        admin
          .from('sales')
          .select('id, status, recipient_fb_name_snapshot')
          .eq('id', saleId as string)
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

    it('enforces mandatory sale_id on attach_courier_waybill_atomic, blocks unlinking, persists waybill_image_file_id & receipt columns (0040)', async () => {
      const fxRate = 4100;
      const priceUsd = 40;
      const totalKhr = priceUsd * fxRate;
      const { variantId } = await createSeededVariant(admin, base, adminUserId, 5, priceUsd);

      // 1. Unlinked CREATE via attach_courier_waybill_atomic (p_sale_id = null) must FAIL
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

      // 2. Create valid COD sale + private file_metadata record + linked waybill with waybill_image_file_id
      const { data: saleId, error: saleErr } = await admin.rpc('confirm_pos_checkout', {
        p_invoice_number: null,
        p_idempotency_key: `db-0040-wb-${crypto.randomUUID()}`,
        p_warehouse_id: base.warehouseId,
        p_cash_session_id: adminCashSessionId,
        p_customer_id: null,
        p_price_type: 'RETAIL',
        p_currency_code: 'USD',
        p_fx_rate_snapshot: fxRate,
        p_discount_type: 'NONE',
        p_discount_value: 0,
        p_discount_usd: 0,
        p_subtotal_usd: priceUsd,
        p_total_usd: priceUsd,
        p_total_khr: totalKhr,
        p_notes: 'DB test 0040 waybill linkage',
        p_seller_id: adminUserId,
        p_seller_name: 'DB Admin',
        p_items: [{ variantId, quantityPcs: 1, unitPriceUsd: priceUsd, unitPriceKhr: totalKhr }],
        p_payments: [],
        p_is_cod: true,
        p_courier_name: 'J&T Express',
        p_shipping_provider_id: base.shippingProviderId,
        p_recipient_name: 'Sophea',
        p_recipient_phone: '088444555',
        p_recipient_address: 'Siem Reap',
        p_recipient_fb_name: 'Sophea Shop',
      });
      if (saleErr || !saleId) {
        throw new Error(`confirm_pos_checkout failed: ${saleErr?.message}`);
      }

      const { data: fileMeta, error: fileErr } = await admin
        .from('file_metadata')
        .insert({
          bucket_name: 'retailpro-private',
          storage_path: `courier_waybill/2026-12-15/${crypto.randomUUID()}-wb.png`,
          original_filename: 'wb.png',
          mime_type: 'image/png',
          size_bytes: 1024,
          entity_type: 'COURIER_WAYBILL',
          is_private: true,
          uploaded_by: adminUserId,
        })
        .select('id')
        .single();
      if (fileErr || !fileMeta) {
        throw new Error(`file_metadata insert failed: ${fileErr?.message}`);
      }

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
          waybill_image_file_id: fileMeta.id,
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

      // 3. Attempting to unlink existing waybill (p_update_sale_id: true, p_sale_id: null) must FAIL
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

      // 4. Stamp receipt audit columns (received_at, received_by, received_note) and verify persistence
      const receivedIso = new Date().toISOString();
      const { error: recvUpdateErr } = await admin
        .from('courier_shipments')
        .update({
          received_at: receivedIso,
          received_by: adminUserId,
          received_note: 'Courier confirmed customer received parcel',
        })
        .eq('id', shipmentId);
      expect(recvUpdateErr).toBeNull();

      const { data: fetched, error: fetchErr } = await admin
        .from('courier_shipments')
        .select('id, sale_id, waybill_image_file_id, recipient_fb_name, received_at, received_by, received_note')
        .eq('id', shipmentId)
        .single();
      expect(fetchErr).toBeNull();
      expect(fetched?.sale_id).toBe(saleId);
      expect(fetched?.waybill_image_file_id).toBe(fileMeta.id);
      expect(fetched?.recipient_fb_name).toBe('Sophea Shop');
      expect(fetched?.received_at).toBeTruthy();
      expect(fetched?.received_by).toBe(adminUserId);
      expect(fetched?.received_note).toBe('Courier confirmed customer received parcel');
    });
  },
);
