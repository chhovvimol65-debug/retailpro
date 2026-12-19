-- ============================================================================
-- Migration 0045: Provider-Aware Waybill Scanning (J&T / VET / Other)
-- Purpose:
--   1. Add configurable per-provider auto-link enablement in `public.system_settings`:
--        `waybill_auto_link_provider_codes TEXT[] NOT NULL DEFAULT ARRAY['JTE']::TEXT[]`
--      so JTE stays enabled by default while VET and OTHER are disabled (held in
--      needs-review DRAFT_AI / NEEDS_RESCAN until confirmed by staff/manager).
--   2. Ensure `VET` and `OTHER` active courier rows exist with `awb_pattern = NULL`
--      (generic non-empty AWB; no unverified courier format assumed).
--   3. Replace public.attach_courier_waybill_atomic (12-arg, copied from 0044)
--      to apply configurable per-provider auto-link gating for AI and SCAN
--      waybills while preserving all 0040..0044 linkage and image validations.
-- ============================================================================

BEGIN;

ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS waybill_auto_link_provider_codes TEXT[] NOT NULL DEFAULT ARRAY['JTE']::TEXT[];

INSERT INTO public.shipping_providers (code, name_en, name_km, phone, notes, awb_pattern, is_active)
VALUES
  ('VET', 'Vireak Buntham Express', 'វិរៈប៊ុនថាំ អ៊ិចប្រេស', '081 911 911', 'Domestic Cambodia courier & freight', NULL, TRUE),
  ('OTHER', 'Other Courier', 'ក្រុមហ៊ុនដឹកជញ្ជូនផ្សេងទៀត', NULL, 'Generic courier provider for COD parcels outside JTE / VET', NULL, TRUE)
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION public.attach_courier_waybill_atomic(
  p_shipment_id UUID DEFAULT NULL,
  p_shipping_provider_id UUID DEFAULT NULL,
  p_sale_id UUID DEFAULT NULL,
  p_update_sale_id BOOLEAN DEFAULT FALSE,
  p_awb_number TEXT DEFAULT NULL,
  p_payload JSONB DEFAULT '{}'::jsonb,
  p_actor_user_id UUID DEFAULT NULL,
  p_can_manage_all BOOLEAN DEFAULT FALSE,
  p_default_fx_rate NUMERIC DEFAULT 4100,
  p_override_cod_reason TEXT DEFAULT NULL,
  p_can_approve_review BOOLEAN DEFAULT FALSE,
  p_extraction_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_payload JSONB := COALESCE(p_payload, '{}'::jsonb);
  v_override_reason TEXT := NULLIF(TRIM(COALESCE(p_override_cod_reason, '')), '');
  v_awb TEXT := UPPER(REGEXP_REPLACE(TRIM(COALESCE(p_awb_number, '')), '\s+', '', 'g'));
  v_provider public.shipping_providers%ROWTYPE;
  v_ship public.courier_shipments%ROWTYPE;
  v_before_ship public.courier_shipments%ROWTYPE;
  v_extraction public.courier_waybill_extractions%ROWTYPE;
  v_file RECORD;
  v_waybill_image_file_id UUID := NULL;
  v_prev_sale public.sales%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_has_prev_sale BOOLEAN := FALSE;
  v_has_target_sale BOOLEAN := FALSE;
  v_target_sale_id UUID := NULL;
  v_rule_fee_pct NUMERIC(10, 4) := 1.0000;
  v_rule_rounding_step INTEGER := 100;
  v_rule_rounding_mode TEXT := 'CEIL';
  v_rule_min_fee NUMERIC(14, 2) := 0;
  v_rule_max_fee NUMERIC(14, 2) := NULL;
  v_tolerance_khr NUMERIC(14, 2) := 100;
  v_retailpro_fx NUMERIC(14, 2);
  v_effective_fx NUMERIC(14, 2);
  v_expected_sale_cod_khr NUMERIC(14, 2) := NULL;
  v_cod_amount_khr NUMERIC(14, 2) := 0;
  v_cod_amount_usd NUMERIC(14, 4) := NULL;
  v_cod_overridden BOOLEAN := FALSE;
  v_raw_fee NUMERIC(18, 6);
  v_step NUMERIC(14, 2);
  v_expected_fee_khr NUMERIC(14, 2) := 0;
  v_actual_fee_khr NUMERIC(14, 2) := NULL;
  v_effective_fee_for_net NUMERIC(14, 2) := 0;
  v_net_payout_khr NUMERIC(14, 2) := 0;
  v_auto_transit_enabled BOOLEAN := TRUE;
  v_min_ai_confidence NUMERIC(4, 3) := 0.700;
  v_auto_link_codes TEXT[] := ARRAY['JTE']::TEXT[];
  v_auto_link_enabled BOOLEAN := FALSE;
  v_should_auto_transit BOOLEAN := FALSE;
  v_before_delivery_status TEXT := NULL;
  v_after_delivery_status TEXT := NULL;
  v_source public.shipment_extraction_source;
  v_barcode_top TEXT := NULL;
  v_barcode_bottom TEXT := NULL;
  v_triple_check_passed BOOLEAN := FALSE;
  v_ai_confidence NUMERIC(5, 4) := NULL;
  v_ai_raw_json JSONB := NULL;
  v_requested_review_text TEXT := NULL;
  v_can_approve_review BOOLEAN := COALESCE(p_can_approve_review, FALSE);
  v_next_awb TEXT := NULL;
  v_review_status public.waybill_review_status;
  v_recon_status public.shipment_reconciliation_status;
  v_is_settled BOOLEAN := FALSE;
  v_has_batch_link BOOLEAN := FALSE;
  v_audit_event TEXT;
  v_recipient_name TEXT;
  v_recipient_phone TEXT;
  v_recipient_address TEXT;
  v_recipient_fb_name TEXT;
  v_sender_phone TEXT;
BEGIN
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: actorUserId is required';
  END IF;

  -- ==========================================================================
  -- MODE 1: CREATE NEW WAYBILL (p_shipment_id IS NULL)
  -- ==========================================================================
  IF p_shipment_id IS NULL THEN
    IF p_shipping_provider_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: shippingProviderId is required';
    END IF;
    IF p_sale_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: A linked COD invoice is required for every courier waybill';
    END IF;
    IF v_awb IS NULL OR LENGTH(v_awb) < 4 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: awbNumber is required';
    END IF;

    v_waybill_image_file_id := CASE
      WHEN NULLIF(TRIM(COALESCE(v_payload->>'waybill_image_file_id', '')), '') IS NULL THEN NULL
      ELSE (v_payload->>'waybill_image_file_id')::UUID
    END;

    IF v_waybill_image_file_id IS NOT NULL THEN
      SELECT id, entity_type, uploaded_by, deleted_at
      INTO v_file
      FROM public.file_metadata
      WHERE id = v_waybill_image_file_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Waybill image file could not be found';
      END IF;
      IF v_file.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Waybill image file has been deleted';
      END IF;
      IF v_file.entity_type IS DISTINCT FROM 'COURIER_WAYBILL' THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Attached file must be uploaded as COURIER_WAYBILL';
      END IF;
      IF NOT p_can_manage_all AND v_file.uploaded_by IS DISTINCT FROM p_actor_user_id THEN
        RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only attach waybill images you uploaded';
      END IF;
      IF EXISTS (
        SELECT 1
        FROM public.courier_shipments cs
        WHERE cs.waybill_image_file_id = v_waybill_image_file_id
          AND cs.id IS DISTINCT FROM p_shipment_id
      ) THEN
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: This waybill image file is already attached to another shipment';
      END IF;
    END IF;

    SELECT * INTO v_provider
    FROM public.shipping_providers
    WHERE id = p_shipping_provider_id
      AND is_active = TRUE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Selected shipping provider is inactive or not found';
    END IF;

    IF NULLIF(TRIM(COALESCE(v_provider.awb_pattern, '')), '') IS NOT NULL
       AND NOT (v_awb ~ TRIM(v_provider.awb_pattern)) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: AWB number % does not match configured format (%) for shipping provider %',
        v_awb, v_provider.awb_pattern, v_provider.code;
    END IF;

    SELECT
      fee_pct, rounding_step_khr, rounding_mode, min_fee_khr, max_fee_khr, tolerance_khr
    INTO
      v_rule_fee_pct, v_rule_rounding_step, v_rule_rounding_mode, v_rule_min_fee, v_rule_max_fee, v_tolerance_khr
    FROM public.courier_fee_rules
    WHERE shipping_provider_id = v_provider.id
      AND is_active = TRUE
    ORDER BY effective_from DESC, created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
      v_rule_fee_pct := 1.0000;
      v_rule_rounding_step := 100;
      v_rule_rounding_mode := 'CEIL';
      v_rule_min_fee := 0;
      v_rule_max_fee := NULL;
      v_tolerance_khr := 100;
    END IF;

    SELECT * INTO v_sale
    FROM public.sales
    WHERE id = p_sale_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Target sale invoice could not be found';
    END IF;
    v_has_target_sale := TRUE;

    IF NOT ((v_sale.seller_id IS NOT NULL AND v_sale.seller_id = p_actor_user_id) OR p_can_manage_all) THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only attach courier waybills to your own sales invoices';
    END IF;

    IF v_sale.status IN ('VOIDED', 'VOID_PENDING') THEN
      RAISE EXCEPTION 'SALE_ALREADY_VOIDED: This sale invoice is voided or pending void approval';
    END IF;

    IF v_sale.status <> 'COD' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Waybills may only be attached to COD sales (current status: %)', v_sale.status;
    END IF;

    IF v_sale.delivery_status IN ('FAILED', 'RETURNED') THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Cannot attach waybill to COD sale in % delivery status', v_sale.delivery_status;
    END IF;

    v_retailpro_fx := COALESCE(NULLIF(v_sale.fx_rate_snapshot, 0), p_default_fx_rate, 4100);
    v_expected_sale_cod_khr := ROUND(GREATEST(0, COALESCE(v_sale.outstanding_usd, 0)) * v_retailpro_fx);

    IF (v_payload ? 'cod_amount_khr') AND (v_payload->>'cod_amount_khr') IS NOT NULL THEN
      v_cod_amount_khr := ROUND(GREATEST(0, (v_payload->>'cod_amount_khr')::NUMERIC));
      IF ABS(v_cod_amount_khr - v_expected_sale_cod_khr) > v_tolerance_khr THEN
        IF NOT p_can_manage_all THEN
          RAISE EXCEPTION 'AUTH_FORBIDDEN: Manage-all COD permission is required to override invoice COD amount';
        END IF;
        IF v_override_reason IS NULL THEN
          RAISE EXCEPTION 'VALIDATION_FAILED: overrideCodAmountReason is required when COD amount differs from invoice outstanding beyond tolerance';
        END IF;
        v_cod_overridden := TRUE;
      END IF;
    ELSE
      v_cod_amount_khr := v_expected_sale_cod_khr;
    END IF;

    v_effective_fx := COALESCE(NULLIF((v_payload->>'courier_fx_rate')::NUMERIC, 0), v_retailpro_fx);
    IF (v_payload ? 'cod_amount_usd') AND (v_payload->>'cod_amount_usd') IS NOT NULL THEN
      v_cod_amount_usd := ROUND(GREATEST(0, (v_payload->>'cod_amount_usd')::NUMERIC), 4);
    ELSIF v_cod_amount_khr > 0 AND v_effective_fx > 0 THEN
      v_cod_amount_usd := ROUND(v_cod_amount_khr / v_effective_fx, 4);
    ELSE
      v_cod_amount_usd := 0;
    END IF;

    IF v_cod_amount_khr <= 0 OR v_rule_fee_pct <= 0 THEN
      v_expected_fee_khr := 0;
    ELSE
      v_raw_fee := (v_cod_amount_khr * v_rule_fee_pct) / 100.0;
      v_step := GREATEST(1, COALESCE(v_rule_rounding_step, 100));
      IF v_rule_rounding_mode = 'CEIL' THEN
        v_expected_fee_khr := CEIL(v_raw_fee / v_step) * v_step;
      ELSIF v_rule_rounding_mode = 'FLOOR' THEN
        v_expected_fee_khr := FLOOR(v_raw_fee / v_step) * v_step;
      ELSE
        v_expected_fee_khr := ROUND(v_raw_fee / v_step) * v_step;
      END IF;
      IF v_expected_fee_khr < v_rule_min_fee THEN
        v_expected_fee_khr := v_rule_min_fee;
      END IF;
      IF v_rule_max_fee IS NOT NULL AND v_expected_fee_khr > v_rule_max_fee THEN
        v_expected_fee_khr := v_rule_max_fee;
      END IF;
    END IF;
    v_net_payout_khr := GREATEST(0, v_cod_amount_khr - v_expected_fee_khr);

    v_recipient_name := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'recipient_name_waybill', '')), ''),
      NULLIF(TRIM(COALESCE(v_sale.customer_name_snapshot, '')), '')
    );
    v_recipient_phone := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'recipient_phone_waybill', '')), ''),
      NULLIF(TRIM(COALESCE(v_sale.customer_phone_snapshot, '')), '')
    );
    v_recipient_address := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'recipient_address_waybill', '')), ''),
      NULLIF(TRIM(COALESCE(v_sale.customer_address_snapshot, '')), '')
    );
    v_recipient_fb_name := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'recipient_fb_name', '')), ''),
      NULLIF(TRIM(COALESCE(v_sale.recipient_fb_name_snapshot, '')), '')
    );
    v_sender_phone := NULLIF(TRIM(COALESCE(v_payload->>'sender_phone_waybill', '')), '');

    v_source := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'source', '')), '')::public.shipment_extraction_source,
      'MANUAL'::public.shipment_extraction_source
    );
    v_barcode_top := NULLIF(UPPER(REGEXP_REPLACE(TRIM(COALESCE(v_payload->>'barcode_top_awb', '')), '\s+', '', 'g')), '');
    v_barcode_bottom := NULLIF(UPPER(REGEXP_REPLACE(TRIM(COALESCE(v_payload->>'barcode_bottom_awb', '')), '\s+', '', 'g')), '');

    IF v_barcode_top IS NOT NULL AND v_barcode_top IS DISTINCT FROM v_awb THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Top barcode AWB does not match primary AWB';
    END IF;
    IF v_barcode_bottom IS NOT NULL AND v_barcode_bottom IS DISTINCT FROM v_awb THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Bottom barcode AWB does not match primary AWB';
    END IF;
    IF v_barcode_top IS NOT NULL AND v_barcode_bottom IS NOT NULL AND v_barcode_top IS DISTINCT FROM v_barcode_bottom THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Top and bottom barcode AWBs do not match';
    END IF;

    v_triple_check_passed := (
      v_awb <> ''
      AND v_barcode_top IS NOT NULL
      AND v_barcode_bottom IS NOT NULL
      AND v_awb = v_barcode_top
      AND v_barcode_top = v_barcode_bottom
    );

    SELECT
      COALESCE(waybill_ai_min_confidence, 0.700),
      COALESCE(waybill_auto_link_provider_codes, ARRAY['JTE']::TEXT[])
    INTO v_min_ai_confidence, v_auto_link_codes
    FROM public.system_settings
    WHERE id = 1;
    v_min_ai_confidence := COALESCE(v_min_ai_confidence, 0.700);
    v_auto_link_codes := COALESCE(v_auto_link_codes, ARRAY['JTE']::TEXT[]);
    v_auto_link_enabled := UPPER(COALESCE(v_provider.code, '')) = ANY (
      SELECT UPPER(c) FROM UNNEST(v_auto_link_codes) AS c
    );

    IF v_source = 'AI' THEN
      IF p_extraction_id IS NULL THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: AI waybill creation requires a valid extractionId';
      END IF;

      SELECT * INTO v_extraction
      FROM public.courier_waybill_extractions
      WHERE id = p_extraction_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: AI extraction record could not be found';
      END IF;
      IF v_extraction.consumed_shipment_id IS NOT NULL THEN
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: This AI extraction has already been used';
      END IF;
      IF v_extraction.expires_at <= NOW() THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: AI extraction record has expired';
      END IF;
      IF NOT p_can_manage_all AND v_extraction.created_by IS DISTINCT FROM p_actor_user_id THEN
        RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only use your own AI waybill extraction record';
      END IF;

      v_ai_confidence := v_extraction.ai_confidence;
      v_ai_raw_json := v_extraction.ai_raw_json;

      IF NOT v_auto_link_enabled THEN
        -- VET / OTHER / unconfigured providers always stay in a needs-review status for AI scans;
        -- missing dual barcodes never cause rejection on their own.
        IF v_ai_confidence < v_min_ai_confidence THEN
          v_review_status := 'NEEDS_RESCAN'::public.waybill_review_status;
        ELSE
          v_review_status := 'DRAFT_AI'::public.waybill_review_status;
        END IF;
      ELSIF (v_barcode_top IS NULL AND v_barcode_bottom IS NULL)
         OR NOT v_triple_check_passed
         OR v_ai_confidence < v_min_ai_confidence THEN
        v_review_status := 'NEEDS_RESCAN'::public.waybill_review_status;
      ELSE
        v_review_status := 'LINKED'::public.waybill_review_status;
      END IF;
    ELSIF v_source = 'SCAN' THEN
      v_ai_confidence := NULL;
      v_ai_raw_json := NULL;
      v_requested_review_text := NULLIF(TRIM(COALESCE(v_payload->>'review_status', '')), '');

      IF NOT v_auto_link_enabled THEN
        v_review_status := CASE
          WHEN v_requested_review_text = 'NEEDS_RESCAN'
            THEN 'NEEDS_RESCAN'::public.waybill_review_status
          ELSE 'DRAFT_AI'::public.waybill_review_status
        END;
      ELSIF (v_barcode_top IS NULL AND v_barcode_bottom IS NULL)
         OR NOT v_triple_check_passed THEN
        v_review_status := 'NEEDS_RESCAN'::public.waybill_review_status;
      ELSE
        v_review_status := CASE
          WHEN v_requested_review_text IN ('DRAFT_AI', 'NEEDS_RESCAN')
            THEN v_requested_review_text::public.waybill_review_status
          ELSE 'LINKED'::public.waybill_review_status
        END;
      END IF;
    ELSE
      v_ai_confidence := NULL;
      v_ai_raw_json := NULL;
      v_requested_review_text := NULLIF(TRIM(COALESCE(v_payload->>'review_status', '')), '');
      v_review_status := COALESCE(
        v_requested_review_text::public.waybill_review_status,
        'LINKED'::public.waybill_review_status
      );
    END IF;

    BEGIN
      INSERT INTO public.courier_shipments (
        shipping_provider_id, sale_id, awb_number, waybill_sorting_code, fb_page_name,
        ship_date, label_printed_at, hub_code, service_code, delivery_branch, branch_phone,
        recipient_name_waybill, recipient_phone_waybill, recipient_address_waybill,
        recipient_fb_name,
        sender_info_waybill, sender_phone_waybill,
        shipping_fee_payment_type, weight_kg, delivery_fee_khr,
        cod_amount_khr, cod_amount_usd, courier_fx_rate, retailpro_fx_rate_snapshot,
        expected_courier_fee_khr, net_payout_khr, payout_date,
        source, barcode_top_awb, barcode_bottom_awb, triple_check_passed,
        review_status, reconciliation_status, notes,
        ai_confidence, ai_raw_json, waybill_image_file_id, extraction_id,
        reviewed_by, reviewed_at, created_by
      ) VALUES (
        v_provider.id,
        p_sale_id,
        v_awb,
        NULLIF(TRIM(COALESCE(v_payload->>'waybill_sorting_code', '')), ''),
        NULLIF(TRIM(COALESCE(v_payload->>'fb_page_name', '')), ''),
        COALESCE(NULLIF(TRIM(COALESCE(v_payload->>'ship_date', '')), '')::DATE, CURRENT_DATE),
        NULLIF(TRIM(COALESCE(v_payload->>'label_printed_at', '')), '')::TIMESTAMPTZ,
        NULLIF(TRIM(COALESCE(v_payload->>'hub_code', '')), ''),
        NULLIF(TRIM(COALESCE(v_payload->>'service_code', '')), ''),
        NULLIF(TRIM(COALESCE(v_payload->>'delivery_branch', '')), ''),
        NULLIF(TRIM(COALESCE(v_payload->>'branch_phone', '')), ''),
        v_recipient_name,
        v_recipient_phone,
        v_recipient_address,
        v_recipient_fb_name,
        NULLIF(TRIM(COALESCE(v_payload->>'sender_info_waybill', '')), ''),
        v_sender_phone,
        COALESCE(NULLIF(TRIM(COALESCE(v_payload->>'shipping_fee_payment_type', '')), '')::public.courier_fee_payment_type, 'PP_CASH'::public.courier_fee_payment_type),
        CASE WHEN NULLIF(v_payload->>'weight_kg', '') IS NULL THEN NULL ELSE (v_payload->>'weight_kg')::NUMERIC END,
        ROUND(GREATEST(0, COALESCE((v_payload->>'delivery_fee_khr')::NUMERIC, 0))),
        v_cod_amount_khr,
        v_cod_amount_usd,
        CASE WHEN NULLIF(v_payload->>'courier_fx_rate', '') IS NULL THEN NULL ELSE (v_payload->>'courier_fx_rate')::NUMERIC END,
        v_retailpro_fx,
        v_expected_fee_khr,
        v_net_payout_khr,
        NULLIF(TRIM(COALESCE(v_payload->>'payout_date', '')), '')::DATE,
        v_source,
        v_barcode_top,
        v_barcode_bottom,
        v_triple_check_passed,
        v_review_status,
        'UNRECONCILED'::public.shipment_reconciliation_status,
        NULLIF(TRIM(COALESCE(v_payload->>'notes', '')), ''),
        v_ai_confidence,
        v_ai_raw_json,
        v_waybill_image_file_id,
        CASE WHEN v_source = 'AI' THEN p_extraction_id ELSE NULL END,
        p_actor_user_id,
        NOW(),
        p_actor_user_id
      )
      RETURNING * INTO v_ship;
    EXCEPTION
      WHEN unique_violation THEN
        IF SQLERRM ILIKE '%idx_courier_shipments_sale_active%' THEN
          RAISE EXCEPTION 'CONFLICT_DUPLICATE: This invoice already has an active courier waybill attached';
        ELSE
          RAISE EXCEPTION 'CONFLICT_DUPLICATE: An active waybill with AWB % already exists for this courier', v_awb;
        END IF;
    END;

    IF v_source = 'AI' AND p_extraction_id IS NOT NULL THEN
      UPDATE public.courier_waybill_extractions
      SET consumed_shipment_id = v_ship.id,
          consumed_at = NOW()
      WHERE id = p_extraction_id;
    END IF;

    SELECT COALESCE(auto_transit_on_waybill_attach, TRUE)
    INTO v_auto_transit_enabled
    FROM public.system_settings
    WHERE id = 1;

    v_before_delivery_status := v_sale.delivery_status::TEXT;
    v_should_auto_transit :=
      COALESCE(v_auto_transit_enabled, TRUE)
      AND v_sale.status = 'COD'
      AND v_sale.delivery_status = 'PENDING_DISPATCH';
    v_after_delivery_status := CASE
      WHEN v_should_auto_transit THEN 'IN_TRANSIT'
      ELSE v_before_delivery_status
    END;

    UPDATE public.sales
    SET shipping_provider_id = COALESCE(shipping_provider_id, v_provider.id),
        courier_name = COALESCE(NULLIF(TRIM(COALESCE(courier_name, '')), ''), v_provider.name_en),
        delivery_status = CASE
          WHEN v_should_auto_transit THEN 'IN_TRANSIT'::public.cod_delivery_status
          ELSE delivery_status
        END,
        failed_at = CASE
          WHEN v_should_auto_transit THEN NULL
          ELSE failed_at
        END,
        updated_at = NOW()
    WHERE id = v_sale.id;

    INSERT INTO public.audit_logs (
      actor_user_id, action, module, record_id, before_value, after_value, metadata
    ) VALUES (
      p_actor_user_id,
      'CREATE',
      'sales',
      v_ship.id::TEXT,
      NULL,
      jsonb_build_object(
        'awbNumber', v_ship.awb_number,
        'saleId', v_ship.sale_id,
        'shippingProviderId', v_ship.shipping_provider_id,
        'providerCode', v_provider.code,
        'autoLinkEnabled', v_auto_link_enabled,
        'shippingFeePaymentType', v_ship.shipping_fee_payment_type,
        'deliveryFeeKhr', v_ship.delivery_fee_khr,
        'codAmountKhr', v_ship.cod_amount_khr,
        'expectedCourierFeeKhr', v_ship.expected_courier_fee_khr,
        'netPayoutKhr', v_ship.net_payout_khr,
        'senderPhoneWaybill', v_ship.sender_phone_waybill,
        'recipientPhoneWaybill', v_ship.recipient_phone_waybill,
        'recipientFbName', v_ship.recipient_fb_name,
        'waybillImageFileId', v_ship.waybill_image_file_id,
        'tripleCheckPassed', v_ship.triple_check_passed,
        'source', v_ship.source,
        'reviewStatus', v_ship.review_status,
        'saleDeliveryStatus', v_after_delivery_status
      ),
      jsonb_build_object(
        'event', 'WAYBILL_ATTACHED',
        'autoTransitionedToInTransit', v_should_auto_transit,
        'saleDeliveryStatusBefore', v_before_delivery_status,
        'saleDeliveryStatusAfter', v_after_delivery_status,
        'codAmountOverridden', v_cod_overridden,
        'expectedSaleCodKhr', v_expected_sale_cod_khr,
        'overrideCodAmountReason', v_override_reason
      )
    );

    RETURN jsonb_build_object(
      'shipmentId', v_ship.id,
      'saleAutoTransitioned', v_should_auto_transit,
      'saleDeliveryStatus', v_after_delivery_status
    );
  END IF;

  -- ==========================================================================
  -- MODE 2: UPDATE / LINK EXISTING WAYBILL (p_shipment_id IS NOT NULL)
  -- ==========================================================================
  IF p_update_sale_id AND p_sale_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: A linked COD invoice cannot be unlinked from a courier waybill';
  END IF;

  SELECT * INTO v_before_ship
  FROM public.courier_shipments
  WHERE id = p_shipment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Courier shipment could not be found';
  END IF;

  IF v_payload ? 'waybill_image_file_id' THEN
    v_waybill_image_file_id := CASE
      WHEN NULLIF(TRIM(COALESCE(v_payload->>'waybill_image_file_id', '')), '') IS NULL THEN NULL
      ELSE (v_payload->>'waybill_image_file_id')::UUID
    END;

    IF v_waybill_image_file_id IS NOT NULL THEN
      SELECT id, entity_type, uploaded_by, deleted_at
      INTO v_file
      FROM public.file_metadata
      WHERE id = v_waybill_image_file_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Waybill image file could not be found';
      END IF;
      IF v_file.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Waybill image file has been deleted';
      END IF;
      IF v_file.entity_type IS DISTINCT FROM 'COURIER_WAYBILL' THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Attached file must be uploaded as COURIER_WAYBILL';
      END IF;
      IF NOT p_can_manage_all AND v_file.uploaded_by IS DISTINCT FROM p_actor_user_id THEN
        RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only attach waybill images you uploaded';
      END IF;
      IF EXISTS (
        SELECT 1
        FROM public.courier_shipments cs
        WHERE cs.waybill_image_file_id = v_waybill_image_file_id
          AND cs.id IS DISTINCT FROM p_shipment_id
      ) THEN
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: This waybill image file is already attached to another shipment';
      END IF;
    END IF;
  END IF;

  SELECT * INTO v_provider
  FROM public.shipping_providers
  WHERE id = v_before_ship.shipping_provider_id;

  SELECT
    fee_pct, rounding_step_khr, rounding_mode, min_fee_khr, max_fee_khr, tolerance_khr
  INTO
    v_rule_fee_pct, v_rule_rounding_step, v_rule_rounding_mode, v_rule_min_fee, v_rule_max_fee, v_tolerance_khr
  FROM public.courier_fee_rules
  WHERE shipping_provider_id = v_before_ship.shipping_provider_id
    AND is_active = TRUE
  ORDER BY effective_from DESC, created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    v_rule_fee_pct := 1.0000;
    v_rule_rounding_step := 100;
    v_rule_rounding_mode := 'CEIL';
    v_rule_min_fee := 0;
    v_rule_max_fee := NULL;
    v_tolerance_khr := 100;
  END IF;

  IF v_before_ship.sale_id IS NOT NULL THEN
    SELECT * INTO v_prev_sale
    FROM public.sales
    WHERE id = v_before_ship.sale_id
    FOR UPDATE;
    IF FOUND THEN
      v_has_prev_sale := TRUE;
      IF NOT ((v_prev_sale.seller_id IS NOT NULL AND v_prev_sale.seller_id = p_actor_user_id) OR p_can_manage_all) THEN
        RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only update courier waybills linked to your own sales invoices';
      END IF;
    END IF;
  END IF;

  v_is_settled := (v_before_ship.reconciliation_status = 'SETTLED');
  v_has_batch_link := (v_before_ship.payout_batch_id IS NOT NULL);

  IF v_is_settled AND (v_payload ? 'reconciliation_status') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Settled shipments cannot transition out of SETTLED reconciliation status';
  END IF;

  IF v_is_settled AND (v_payload ? 'awb_number') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Settled shipments cannot modify AWB number';
  END IF;

  IF v_is_settled AND (
    p_update_sale_id
    OR (v_payload ? 'cod_amount_khr')
    OR (v_payload ? 'cod_amount_usd')
    OR (v_payload ? 'courier_fx_rate')
    OR (v_payload ? 'delivery_fee_khr')
    OR (v_payload ? 'actual_courier_fee_khr')
    OR (v_payload ? 'payout_date')
    OR (v_payload->>'review_status' = 'REJECTED')
  ) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Settled shipments cannot modify COD, fee, payout date, linked invoice, or active review status';
  END IF;

  IF (v_payload ? 'reconciliation_status')
     AND NULLIF(TRIM(COALESCE(v_payload->>'reconciliation_status', '')), '') IS NOT NULL THEN
    IF v_before_ship.reconciliation_status IN ('VARIANCE_FLAGGED', 'DISPUTED')
       AND (v_payload->>'reconciliation_status') IS DISTINCT FROM v_before_ship.reconciliation_status::TEXT
       AND NOT v_can_approve_review THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: Permission cod.variance.approve is required to change % reconciliation status',
        v_before_ship.reconciliation_status;
    END IF;

    IF v_has_batch_link
       AND (v_payload->>'reconciliation_status') IN ('UNRECONCILED', 'MATCHED')
       AND (v_payload->>'reconciliation_status') IS DISTINCT FROM v_before_ship.reconciliation_status::TEXT THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Batch-linked % courier shipment cannot return to % outside payout settle/resolve RPCs',
        v_before_ship.reconciliation_status, (v_payload->>'reconciliation_status');
    END IF;
  END IF;

  IF v_has_batch_link AND NOT v_is_settled AND (
    p_update_sale_id
    OR (v_payload ? 'awb_number')
    OR (v_payload ? 'cod_amount_khr')
    OR (v_payload ? 'cod_amount_usd')
    OR (v_payload ? 'courier_fx_rate')
    OR (v_payload ? 'delivery_fee_khr')
    OR (v_payload ? 'actual_courier_fee_khr')
    OR (v_payload ? 'payout_date')
    OR (v_payload->>'review_status' = 'REJECTED')
  ) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Batch-linked courier shipment financial, sale, AWB, or reject status cannot be modified';
  END IF;

  IF (v_payload ? 'awb_number') THEN
    v_next_awb := UPPER(REGEXP_REPLACE(TRIM(COALESCE(v_payload->>'awb_number', '')), '\s+', '', 'g'));
    IF LENGTH(v_next_awb) < 4 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: awbNumber must be at least 4 characters';
    END IF;
    IF NULLIF(TRIM(COALESCE(v_provider.awb_pattern, '')), '') IS NOT NULL
       AND NOT (v_next_awb ~ TRIM(v_provider.awb_pattern)) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: AWB number % does not match configured format (%) for shipping provider %',
        v_next_awb, v_provider.awb_pattern, v_provider.code;
    END IF;
  END IF;

  v_target_sale_id := CASE WHEN p_update_sale_id THEN p_sale_id ELSE v_before_ship.sale_id END;

  IF p_update_sale_id AND p_sale_id IS NOT NULL THEN
    IF v_has_prev_sale AND v_prev_sale.id = p_sale_id THEN
      v_sale := v_prev_sale;
      v_has_target_sale := TRUE;
    ELSE
      SELECT * INTO v_sale
      FROM public.sales
      WHERE id = p_sale_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Target sale invoice could not be found';
      END IF;
      v_has_target_sale := TRUE;
    END IF;

    IF NOT ((v_sale.seller_id IS NOT NULL AND v_sale.seller_id = p_actor_user_id) OR p_can_manage_all) THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only link courier waybills to your own sales invoices';
    END IF;
    IF v_sale.status IN ('VOIDED', 'VOID_PENDING') THEN
      RAISE EXCEPTION 'SALE_ALREADY_VOIDED: This sale invoice is voided or pending void approval';
    END IF;
    IF v_sale.status <> 'COD' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Waybills may only be attached to COD sales (current status: %)', v_sale.status;
    END IF;
    IF v_sale.delivery_status IN ('FAILED', 'RETURNED') THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Cannot attach waybill to COD sale in % delivery status', v_sale.delivery_status;
    END IF;
  ELSIF v_target_sale_id IS NOT NULL AND v_has_prev_sale THEN
    v_sale := v_prev_sale;
    v_has_target_sale := TRUE;
  END IF;

  IF v_has_target_sale AND v_sale.status = 'COD' THEN
    v_retailpro_fx := COALESCE(NULLIF(v_sale.fx_rate_snapshot, 0), NULLIF(v_before_ship.retailpro_fx_rate_snapshot, 0), p_default_fx_rate, 4100);
    v_expected_sale_cod_khr := ROUND(GREATEST(0, COALESCE(v_sale.outstanding_usd, 0)) * v_retailpro_fx);
    IF (v_payload ? 'cod_amount_khr') AND (v_payload->>'cod_amount_khr') IS NOT NULL THEN
      v_cod_amount_khr := ROUND(GREATEST(0, (v_payload->>'cod_amount_khr')::NUMERIC));
      IF ABS(v_cod_amount_khr - v_expected_sale_cod_khr) > v_tolerance_khr THEN
        IF NOT p_can_manage_all THEN
          RAISE EXCEPTION 'AUTH_FORBIDDEN: Manage-all COD permission is required to override invoice COD amount';
        END IF;
        IF v_override_reason IS NULL THEN
          RAISE EXCEPTION 'VALIDATION_FAILED: overrideCodAmountReason is required when COD amount differs from invoice outstanding beyond tolerance';
        END IF;
        v_cod_overridden := TRUE;
      END IF;
    ELSIF p_update_sale_id AND p_sale_id IS NOT NULL AND v_before_ship.sale_id IS DISTINCT FROM p_sale_id THEN
      v_cod_amount_khr := v_expected_sale_cod_khr;
    ELSE
      v_cod_amount_khr := COALESCE(v_before_ship.cod_amount_khr, 0);
    END IF;
  ELSE
    v_retailpro_fx := COALESCE(NULLIF(v_before_ship.retailpro_fx_rate_snapshot, 0), p_default_fx_rate, 4100);
    v_cod_amount_khr := CASE
      WHEN (v_payload ? 'cod_amount_khr') AND (v_payload->>'cod_amount_khr') IS NOT NULL
        THEN ROUND(GREATEST(0, (v_payload->>'cod_amount_khr')::NUMERIC))
      ELSE COALESCE(v_before_ship.cod_amount_khr, 0)
    END;
  END IF;

  v_effective_fx := CASE
    WHEN (v_payload ? 'courier_fx_rate') AND NULLIF(v_payload->>'courier_fx_rate', '') IS NOT NULL
      THEN (v_payload->>'courier_fx_rate')::NUMERIC
    WHEN v_before_ship.courier_fx_rate IS NOT NULL AND v_before_ship.courier_fx_rate > 0
      THEN v_before_ship.courier_fx_rate
    ELSE v_retailpro_fx
  END;

  IF (v_payload ? 'cod_amount_usd') THEN
    v_cod_amount_usd := CASE
      WHEN NULLIF(v_payload->>'cod_amount_usd', '') IS NULL THEN NULL
      ELSE ROUND(GREATEST(0, (v_payload->>'cod_amount_usd')::NUMERIC), 4)
    END;
  ELSIF v_cod_amount_khr IS DISTINCT FROM v_before_ship.cod_amount_khr THEN
    IF v_cod_amount_khr > 0 AND v_effective_fx > 0 THEN
      v_cod_amount_usd := ROUND(v_cod_amount_khr / v_effective_fx, 4);
    ELSE
      v_cod_amount_usd := 0;
    END IF;
  ELSE
    v_cod_amount_usd := v_before_ship.cod_amount_usd;
  END IF;

  IF v_cod_amount_khr <= 0 OR v_rule_fee_pct <= 0 THEN
    v_expected_fee_khr := 0;
  ELSE
    v_raw_fee := (v_cod_amount_khr * v_rule_fee_pct) / 100.0;
    v_step := GREATEST(1, COALESCE(v_rule_rounding_step, 100));
    IF v_rule_rounding_mode = 'CEIL' THEN
      v_expected_fee_khr := CEIL(v_raw_fee / v_step) * v_step;
    ELSIF v_rule_rounding_mode = 'FLOOR' THEN
      v_expected_fee_khr := FLOOR(v_raw_fee / v_step) * v_step;
    ELSE
      v_expected_fee_khr := ROUND(v_raw_fee / v_step) * v_step;
    END IF;
    IF v_expected_fee_khr < v_rule_min_fee THEN
      v_expected_fee_khr := v_rule_min_fee;
    END IF;
    IF v_rule_max_fee IS NOT NULL AND v_expected_fee_khr > v_rule_max_fee THEN
      v_expected_fee_khr := v_rule_max_fee;
    END IF;
  END IF;

  IF (v_payload ? 'actual_courier_fee_khr') THEN
    v_actual_fee_khr := CASE
      WHEN NULLIF(v_payload->>'actual_courier_fee_khr', '') IS NULL THEN NULL
      ELSE ROUND(GREATEST(0, (v_payload->>'actual_courier_fee_khr')::NUMERIC))
    END;
  ELSE
    v_actual_fee_khr := v_before_ship.actual_courier_fee_khr;
  END IF;

  v_effective_fee_for_net := COALESCE(v_actual_fee_khr, v_expected_fee_khr);
  v_net_payout_khr := GREATEST(0, v_cod_amount_khr - v_effective_fee_for_net);

  v_requested_review_text := NULLIF(TRIM(COALESCE(v_payload->>'review_status', '')), '');

  IF v_before_ship.review_status IN ('DRAFT_AI', 'NEEDS_RESCAN') THEN
    IF v_requested_review_text IN ('APPROVED', 'LINKED') THEN
      IF NOT v_can_approve_review THEN
        RAISE EXCEPTION 'AUTH_FORBIDDEN: Approval permission is required to approve a DRAFT_AI or NEEDS_RESCAN waybill';
      END IF;
      v_review_status := v_requested_review_text::public.waybill_review_status;
    ELSIF v_requested_review_text IS NOT NULL THEN
      v_review_status := v_requested_review_text::public.waybill_review_status;
    ELSIF p_update_sale_id AND p_sale_id IS NOT NULL AND v_can_approve_review THEN
      v_review_status := 'LINKED'::public.waybill_review_status;
    ELSE
      v_review_status := v_before_ship.review_status;
    END IF;
  ELSIF v_requested_review_text IS NOT NULL THEN
    v_review_status := v_requested_review_text::public.waybill_review_status;
  ELSIF p_update_sale_id THEN
    IF p_sale_id IS NOT NULL THEN
      v_review_status := 'LINKED'::public.waybill_review_status;
    ELSIF v_before_ship.review_status = 'LINKED' THEN
      v_review_status := 'APPROVED'::public.waybill_review_status;
    ELSE
      v_review_status := v_before_ship.review_status;
    END IF;
  ELSE
    v_review_status := v_before_ship.review_status;
  END IF;

  v_recon_status := CASE
    WHEN (v_payload ? 'reconciliation_status') AND NULLIF(TRIM(COALESCE(v_payload->>'reconciliation_status', '')), '') IS NOT NULL
      THEN (v_payload->>'reconciliation_status')::public.shipment_reconciliation_status
    ELSE v_before_ship.reconciliation_status
  END;

  BEGIN
    UPDATE public.courier_shipments
    SET sale_id = v_target_sale_id,
        awb_number = COALESCE(v_next_awb, awb_number),
        waybill_sorting_code = CASE WHEN v_payload ? 'waybill_sorting_code' THEN NULLIF(TRIM(COALESCE(v_payload->>'waybill_sorting_code', '')), '') ELSE waybill_sorting_code END,
        fb_page_name = CASE WHEN v_payload ? 'fb_page_name' THEN NULLIF(TRIM(COALESCE(v_payload->>'fb_page_name', '')), '') ELSE fb_page_name END,
        ship_date = CASE WHEN v_payload ? 'ship_date' AND NULLIF(TRIM(COALESCE(v_payload->>'ship_date', '')), '') IS NOT NULL THEN (v_payload->>'ship_date')::DATE ELSE ship_date END,
        hub_code = CASE WHEN v_payload ? 'hub_code' THEN NULLIF(TRIM(COALESCE(v_payload->>'hub_code', '')), '') ELSE hub_code END,
        service_code = CASE WHEN v_payload ? 'service_code' THEN NULLIF(TRIM(COALESCE(v_payload->>'service_code', '')), '') ELSE service_code END,
        delivery_branch = CASE WHEN v_payload ? 'delivery_branch' THEN NULLIF(TRIM(COALESCE(v_payload->>'delivery_branch', '')), '') ELSE delivery_branch END,
        branch_phone = CASE WHEN v_payload ? 'branch_phone' THEN NULLIF(TRIM(COALESCE(v_payload->>'branch_phone', '')), '') ELSE branch_phone END,
        recipient_name_waybill = CASE WHEN v_payload ? 'recipient_name_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'recipient_name_waybill', '')), '') ELSE recipient_name_waybill END,
        recipient_phone_waybill = CASE WHEN v_payload ? 'recipient_phone_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'recipient_phone_waybill', '')), '') ELSE recipient_phone_waybill END,
        recipient_address_waybill = CASE WHEN v_payload ? 'recipient_address_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'recipient_address_waybill', '')), '') ELSE recipient_address_waybill END,
        recipient_fb_name = CASE WHEN v_payload ? 'recipient_fb_name' THEN NULLIF(TRIM(COALESCE(v_payload->>'recipient_fb_name', '')), '') ELSE recipient_fb_name END,
        sender_info_waybill = CASE WHEN v_payload ? 'sender_info_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'sender_info_waybill', '')), '') ELSE sender_info_waybill END,
        sender_phone_waybill = CASE WHEN v_payload ? 'sender_phone_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'sender_phone_waybill', '')), '') ELSE sender_phone_waybill END,
        shipping_fee_payment_type = CASE WHEN v_payload ? 'shipping_fee_payment_type' AND NULLIF(TRIM(COALESCE(v_payload->>'shipping_fee_payment_type', '')), '') IS NOT NULL THEN (v_payload->>'shipping_fee_payment_type')::public.courier_fee_payment_type ELSE shipping_fee_payment_type END,
        weight_kg = CASE WHEN v_payload ? 'weight_kg' THEN CASE WHEN NULLIF(v_payload->>'weight_kg', '') IS NULL THEN NULL ELSE (v_payload->>'weight_kg')::NUMERIC END ELSE weight_kg END,
        delivery_fee_khr = CASE WHEN v_payload ? 'delivery_fee_khr' AND NULLIF(v_payload->>'delivery_fee_khr', '') IS NOT NULL THEN ROUND(GREATEST(0, (v_payload->>'delivery_fee_khr')::NUMERIC)) ELSE delivery_fee_khr END,
        cod_amount_khr = CASE WHEN (v_is_settled OR v_has_batch_link) THEN cod_amount_khr ELSE v_cod_amount_khr END,
        cod_amount_usd = CASE WHEN (v_is_settled OR v_has_batch_link) THEN cod_amount_usd ELSE v_cod_amount_usd END,
        courier_fx_rate = CASE WHEN v_payload ? 'courier_fx_rate' THEN CASE WHEN NULLIF(v_payload->>'courier_fx_rate', '') IS NULL THEN NULL ELSE (v_payload->>'courier_fx_rate')::NUMERIC END ELSE courier_fx_rate END,
        expected_courier_fee_khr = CASE WHEN (v_is_settled OR v_has_batch_link) THEN expected_courier_fee_khr ELSE v_expected_fee_khr END,
        actual_courier_fee_khr = CASE WHEN (v_is_settled OR v_has_batch_link) THEN actual_courier_fee_khr ELSE v_actual_fee_khr END,
        net_payout_khr = CASE WHEN (v_is_settled OR v_has_batch_link) THEN net_payout_khr ELSE v_net_payout_khr END,
        payout_date = CASE WHEN v_payload ? 'payout_date' THEN NULLIF(TRIM(COALESCE(v_payload->>'payout_date', '')), '')::DATE ELSE payout_date END,
        waybill_image_file_id = CASE
          WHEN v_payload ? 'waybill_image_file_id' THEN v_waybill_image_file_id
          ELSE waybill_image_file_id
        END,
        reconciliation_status = v_recon_status,
        review_status = v_review_status,
        notes = CASE WHEN v_payload ? 'notes' THEN NULLIF(TRIM(COALESCE(v_payload->>'notes', '')), '') ELSE notes END,
        reviewed_by = CASE WHEN (v_payload ? 'review_status') OR p_update_sale_id THEN p_actor_user_id ELSE reviewed_by END,
        reviewed_at = CASE WHEN (v_payload ? 'review_status') OR p_update_sale_id THEN NOW() ELSE reviewed_at END,
        updated_at = NOW()
    WHERE id = p_shipment_id
    RETURNING * INTO v_ship;
  EXCEPTION
    WHEN unique_violation THEN
      IF SQLERRM ILIKE '%idx_courier_shipments_sale_active%' THEN
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: This invoice already has an active courier waybill attached';
      ELSE
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: An active waybill with this AWB already exists for this courier';
      END IF;
  END;

  IF v_has_target_sale AND p_update_sale_id AND p_sale_id IS NOT NULL AND v_ship.review_status <> 'REJECTED' THEN
    SELECT COALESCE(auto_transit_on_waybill_attach, TRUE)
    INTO v_auto_transit_enabled
    FROM public.system_settings
    WHERE id = 1;

    v_before_delivery_status := v_sale.delivery_status::TEXT;
    v_should_auto_transit :=
      COALESCE(v_auto_transit_enabled, TRUE)
      AND v_sale.status = 'COD'
      AND v_sale.delivery_status = 'PENDING_DISPATCH';
    v_after_delivery_status := CASE
      WHEN v_should_auto_transit THEN 'IN_TRANSIT'
      ELSE v_before_delivery_status
    END;

    UPDATE public.sales
    SET shipping_provider_id = COALESCE(shipping_provider_id, v_before_ship.shipping_provider_id),
        courier_name = COALESCE(NULLIF(TRIM(COALESCE(courier_name, '')), ''), v_provider.name_en),
        delivery_status = CASE
          WHEN v_should_auto_transit THEN 'IN_TRANSIT'::public.cod_delivery_status
          ELSE delivery_status
        END,
        failed_at = CASE
          WHEN v_should_auto_transit THEN NULL
          ELSE failed_at
        END,
        updated_at = NOW()
    WHERE id = v_sale.id;
  ELSIF v_has_target_sale THEN
    v_before_delivery_status := v_sale.delivery_status::TEXT;
    v_after_delivery_status := v_before_delivery_status;
  END IF;

  v_audit_event := CASE
    WHEN v_ship.review_status = 'REJECTED' THEN 'WAYBILL_REJECTED'
    ELSE 'WAYBILL_UPDATED'
  END;

  INSERT INTO public.audit_logs (
    actor_user_id, action, module, record_id, before_value, after_value, metadata
  ) VALUES (
    p_actor_user_id,
    'UPDATE',
    'sales',
    v_ship.id::TEXT,
    jsonb_build_object(
      'awbNumber', v_before_ship.awb_number,
      'saleId', v_before_ship.sale_id,
      'fbPageName', v_before_ship.fb_page_name,
      'codAmountKhr', v_before_ship.cod_amount_khr,
      'deliveryFeeKhr', v_before_ship.delivery_fee_khr,
      'senderPhoneWaybill', v_before_ship.sender_phone_waybill,
      'recipientPhoneWaybill', v_before_ship.recipient_phone_waybill,
      'recipientFbName', v_before_ship.recipient_fb_name,
      'waybillImageFileId', v_before_ship.waybill_image_file_id,
      'reconciliationStatus', v_before_ship.reconciliation_status,
      'reviewStatus', v_before_ship.review_status,
      'payoutDate', v_before_ship.payout_date
    ),
    jsonb_build_object(
      'awbNumber', v_ship.awb_number,
      'saleId', v_ship.sale_id,
      'fbPageName', v_ship.fb_page_name,
      'codAmountKhr', v_ship.cod_amount_khr,
      'deliveryFeeKhr', v_ship.delivery_fee_khr,
      'senderPhoneWaybill', v_ship.sender_phone_waybill,
      'recipientPhoneWaybill', v_ship.recipient_phone_waybill,
      'recipientFbName', v_ship.recipient_fb_name,
      'waybillImageFileId', v_ship.waybill_image_file_id,
      'reconciliationStatus', v_ship.reconciliation_status,
      'reviewStatus', v_ship.review_status,
      'payoutDate', v_ship.payout_date,
      'saleDeliveryStatus', v_after_delivery_status
    ),
    jsonb_build_object(
      'event', v_audit_event,
      'autoTransitionedToInTransit', v_should_auto_transit,
      'saleDeliveryStatusBefore', v_before_delivery_status,
      'saleDeliveryStatusAfter', v_after_delivery_status,
      'codAmountOverridden', v_cod_overridden,
      'expectedSaleCodKhr', v_expected_sale_cod_khr,
      'overrideCodAmountReason', v_override_reason
    )
  );

  RETURN jsonb_build_object(
    'shipmentId', v_ship.id,
    'saleAutoTransitioned', v_should_auto_transit,
    'saleDeliveryStatus', v_after_delivery_status
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(
  UUID, UUID, UUID, BOOLEAN, TEXT, JSONB, UUID, BOOLEAN, NUMERIC, TEXT, BOOLEAN, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(
  UUID, UUID, UUID, BOOLEAN, TEXT, JSONB, UUID, BOOLEAN, NUMERIC, TEXT, BOOLEAN, UUID
) TO service_role;

COMMIT;
