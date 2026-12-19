# Waybill AI Test Fixtures (`tests/fixtures/waybills`)

This directory holds synthetic test fixtures and mocked Gemini Vision responses used by `tests/unit/waybill-ai-fixtures.test.ts` to verify courier waybill extraction (`src/modules/sales/waybill-ai.ts`), barcode triple-check validation, confidence-threshold gating, malformed payload handling, and quota/rate-limit error mapping without calling external APIs.

## Fixture Files

| File | Scenario | Expected Behavior |
| --- | --- | --- |
| `sample-image.base64.txt` | Minimal valid 1x1 PNG base64 payload (>= 32 chars) | Passes `extractWaybillFromPhoto` image-length guard |
| `good-read.json` | Clean J&T thermal label (`confidence: 0.96`, matching top/bottom barcodes) | `tripleCheckPassed: true`, auto-links cleanly (`LINKED` -> `IN_TRANSIT`) |
| `mismatched-barcodes.json` | Top barcode (`J01438165915`) differs from bottom barcode (`J01438165918`) | Appends warning, `validateWaybillTripleCheck().valid === false` (`BOTTOM_AWB_MISMATCH`), forces `NEEDS_RESCAN` / `NEEDS_ATTENTION` |
| `low-confidence.json` | Blurry/glared label (`confidence: 0.48` < configurable `0.70` threshold) | Extracted cleanly with warning, confidence < threshold forces `NEEDS_RESCAN` / `NEEDS_ATTENTION` |
| `malformed-json.txt` | Truncated / invalid JSON string from model output | Throws `AppError('INTERNAL_ERROR')` with `en` + `km` guidance |
| `quota-error.json` | Upstream `429 RESOURCE_EXHAUSTED` quota error | Retries transient error (`3` attempts), throws `AppError('RATE_LIMITED')` with `en` + `km` message |
| `vet-placeholder.json` | Synthetic VET placeholder receipt (`barcodeTopAwb: null`, `barcodeBottomAwb: null`, high confidence) | Uses `GENERIC_WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION`, allows generic AWB (`awb_pattern = null`), holds as `DRAFT_AI` when `VET` is not in `waybill_auto_link_provider_codes` |
| `other-placeholder.json` | Synthetic `OTHER` courier placeholder receipt (`barcodeTopAwb: null`, `barcodeBottomAwb: null`, high confidence) | Uses `GENERIC_WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION`, allows generic AWB (`awb_pattern = null`), holds as `DRAFT_AI` when `OTHER` is not in `waybill_auto_link_provider_codes` |

## Adding Real J&T Waybill Photos Later

When replacing or augmenting these synthetic fixtures with real Cambodian courier (J&T Express, VET, etc.) thermal waybill photos:

1. **Redact Sensitive PII First**: Blur or mask real customer phone numbers, full names, and home street addresses before storing photos inside the repository. Keep the AWB barcodes, sorting code, hub code, payment indicator (`PP_CASH` / `CC_CASH` / `PP_PM`), and COD figure visible.
2. **Capture Guidelines**:
   - Supported MIME types: `image/jpeg`, `image/png`, or `image/webp`.
   - Keep raw image size under `4 MB` (`1000–1600px` on longest edge is ideal for phone captures).
   - Include at least: one crisp label, one skewed/glared label, and one label with a crossed-out/handwritten correction.
3. **Add Corresponding Expected JSON**: Store the sanitized photo alongside a `.expected.json` file documenting the expected `ExtractedWaybillDraft` output.
4. **Verify Offline Suite**:
   ```bash
   npx vitest run tests/unit/waybill-ai-fixtures.test.ts
   ```
