import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { canDisburseSupplierPayment } from '@/src/lib/permissions/cash-session-guard';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { computeShippingResponsibility, round4 } from '@/src/lib/utils/purchasing';
import {
  additionalChargeCreateSchema,
  parseWithAppError,
  purchaseShipmentCreateSchema,
  shipmentStatusUpdateSchema,
  shippingPaymentCreateSchema,
  shippingProviderCreateSchema,
  shippingProviderUpdateSchema,
} from '@/src/lib/validation/schemas';
import { type AuthenticatedRequest, requireAuthAndPermission } from '@/src/modules/auth/server-guard';
import { getActiveStoreSettings, mapPostgresError, requireUuid } from '@/src/modules/inventory/shared';
import { allocateDocumentNumber, toUsdAndKhr, writePurchasingAudit } from './routes-shared';

export function registerPurchasingShippingRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // Shipping Providers, Shipments, Payments & Additional Charges
  // --------------------------------------------------------------------------
  router.get(
    '/shipping-providers',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('shipping_providers')
          .select('*')
          .order('name_en', { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          providers: (data ?? []).map((row) => ({
            id: row.id,
            code: row.code,
            nameEn: row.name_en,
            nameKm: row.name_km,
            phone: row.phone,
            email: row.email,
            notes: row.notes,
            awbPattern: row.awb_pattern,
            isActive: row.is_active,
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/shipping-providers',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(shippingProviderCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('shipping_providers')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            phone: body.phone || null,
            email: body.email || null,
            awb_pattern: body.awbPattern?.trim() || null,
            notes: body.notes || null,
            is_active: body.isActive,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);
        res.status(201).json({ ok: true, provider: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/shipping-providers/:id',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(shippingProviderUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: before } = await adminClient
          .from('shipping_providers')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (!before) throw new AppError('NOT_FOUND');

        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (body.code !== undefined) patch.code = body.code.toUpperCase();
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.phone !== undefined) patch.phone = body.phone || null;
        if (body.email !== undefined) patch.email = body.email || null;
        if (body.awbPattern !== undefined) patch.awb_pattern = body.awbPattern?.trim() || null;
        if (body.notes !== undefined) patch.notes = body.notes || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { data, error } = await adminClient
          .from('shipping_providers')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SHIPPING_PROVIDER_UPDATED',
          module: 'purchasing',
          recordId: id,
          beforeValue: before,
          afterValue: data,
        });

        res.json({ ok: true, provider: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/purchase-shipments',
    requireAuthAndPermission('purchases.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const poId = typeof req.query.purchaseOrderId === 'string' ? req.query.purchaseOrderId : null;
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient
          .from('purchase_shipments')
          .select('*, shipping_providers(code, name_en, name_km), purchase_orders(po_number), shipping_payments(*)')
          .order('created_at', { ascending: false });
        if (poId) {
          query = query.eq('purchase_order_id', requireUuid(poId));
        }
        const { data, error } = await query.limit(100);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, shipments: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-shipments',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(purchaseShipmentCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { usd: totalChargeUsd } = toUsdAndKhr(body.totalCharge, body.currencyCode, fxRateUsdToKhr);
        const split = computeShippingResponsibility({
          totalChargeUsd,
          responsibility: body.responsibility,
          shopSharePct: body.shopSharePct,
          shopShareUsd: body.shopShareUsd,
        });

        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_shipments')
          .insert({
            purchase_order_id: body.purchaseOrderId,
            shipping_provider_id: body.shippingProviderId,
            tracking_number: body.trackingNumber || null,
            expected_arrival_date: body.expectedArrivalDate || null,
            delivery_status: body.deliveryStatus,
            currency_code: body.currencyCode,
            fx_rate_snapshot: fxRateUsdToKhr,
            total_charge_original: body.totalCharge,
            total_charge_usd: totalChargeUsd,
            responsibility: body.responsibility,
            shop_share_pct: split.shopSharePct,
            shop_share_usd: split.shopShareUsd,
            supplier_share_usd: split.supplierShareUsd,
            allocation_method: body.allocationMethod,
            notes: body.notes || null,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_SHIPMENT_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, shipment: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/purchase-shipments/:id',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(shipmentStatusUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_shipments')
          .update({
            delivery_status: body.deliveryStatus,
            tracking_number: body.trackingNumber ?? undefined,
            expected_arrival_date: body.expectedArrivalDate ?? undefined,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError('NOT_FOUND');
        res.json({ ok: true, shipment: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-shipments/:id/payments',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        if (!canDisburseSupplierPayment(req.auth!.effectivePermissions)) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Shipping disbursements require payments.supplier.create or approval authority.',
              km: 'ការទូទាត់ថ្លៃដឹកជញ្ជូន តម្រូវឱ្យមានសិទ្ធិ payments.supplier.create ឬសិទ្ធិអនុម័ត។',
            },
          });
        }
        const shipmentId = requireUuid(req.params.id);
        const body = parseWithAppError(shippingPaymentCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { usd: amountUsd } = toUsdAndKhr(body.amount, body.currencyCode, fxRateUsdToKhr);

        const adminClient = createServerAdminSupabaseClient();
        const { data: shipment } = await adminClient
          .from('purchase_shipments')
          .select('*')
          .eq('id', shipmentId)
          .maybeSingle();
        if (!shipment) throw new AppError('NOT_FOUND');

        const remainingUsd = round4(Number(shipment.shop_share_usd) - Number(shipment.paid_usd));
        if (amountUsd > remainingUsd + 0.001) {
          throw new AppError('VALIDATION_FAILED', {
            details: {
              amount: [`Payment exceeds remaining shop shipping balance ($${remainingUsd.toFixed(2)}).`],
            },
          });
        }

        const payNo = await allocateDocumentNumber('SUPPLIER_PAYMENT', 'SHIPPAY');
        const { data: payment, error: payErr } = await adminClient
          .from('shipping_payments')
          .insert({
            shipment_id: shipmentId,
            payment_number: payNo,
            currency_code: body.currencyCode,
            fx_rate_snapshot: fxRateUsdToKhr,
            amount_original: body.amount,
            amount_usd: amountUsd,
            payment_method: body.paymentMethod,
            reference_no: body.referenceNo || null,
            notes: body.notes || null,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (payErr) throw mapPostgresError(payErr);

        const newPaid = round4(Number(shipment.paid_usd) + amountUsd);
        await adminClient
          .from('purchase_shipments')
          .update({ paid_usd: newPaid, updated_at: new Date().toISOString() })
          .eq('id', shipmentId);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SHIPPING_PAYMENT_RECORDED',
          module: 'purchasing',
          recordId: payment.id,
          afterValue: { payment, paidUsd: newPaid },
        });

        res.status(201).json({ ok: true, payment, paidUsd: newPaid });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/purchase-additional-charges',
    requireAuthAndPermission('purchases.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const poId = typeof req.query.purchaseOrderId === 'string' ? req.query.purchaseOrderId : null;
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient
          .from('purchase_additional_charges')
          .select('*, purchase_orders(po_number)')
          .order('created_at', { ascending: false });
        if (poId) {
          query = query.eq('purchase_order_id', requireUuid(poId));
        }
        const { data, error } = await query.limit(100);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, charges: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-additional-charges',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(additionalChargeCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { usd: amountUsd } = toUsdAndKhr(body.amount, body.currencyCode, fxRateUsdToKhr);
        const dedupeKey = `${body.chargeType}:${body.description.trim().toLowerCase()}:${amountUsd.toFixed(4)}`;

        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_additional_charges')
          .insert({
            purchase_order_id: body.purchaseOrderId,
            charge_type: body.chargeType,
            description: body.description,
            currency_code: body.currencyCode,
            fx_rate_snapshot: fxRateUsdToKhr,
            amount_original: body.amount,
            amount_usd: amountUsd,
            include_in_inventory_cost: body.includeInInventoryCost,
            allocation_method: body.allocationMethod,
            dedupe_key: dedupeKey,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'ADDITIONAL_CHARGE_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, charge: data });
      } catch (err) {
        next(err);
      }
    },
  );
}
