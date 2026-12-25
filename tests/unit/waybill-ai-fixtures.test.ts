import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mockGemini = {
  calls: 0,
  modelsCalled: [] as string[],
  configsCalled: [] as Array<{ systemInstruction?: string } | undefined>,
  nextText: '',
  nextError: null as unknown,
  nextErrorSequence: [] as Array<unknown>,
};

vi.mock('@google/genai', () => {
  class MockGoogleGenAI {
    models = {
      generateContent: async (args: {
        model: string;
        config?: { systemInstruction?: string };
      }) => {
        mockGemini.calls += 1;
        mockGemini.modelsCalled.push(args.model);
        mockGemini.configsCalled.push(args.config);
        if (mockGemini.nextErrorSequence.length > 0) {
          const seqErr = mockGemini.nextErrorSequence.shift();
          if (seqErr) throw seqErr;
        }
        if (mockGemini.nextError) {
          throw mockGemini.nextError;
        }
        return { text: mockGemini.nextText };
      },
    };
  }
  return {
    GoogleGenAI: MockGoogleGenAI,
    ThinkingLevel: { LOW: 'LOW', MEDIUM: 'MEDIUM', HIGH: 'HIGH' },
    Type: {
      OBJECT: 'OBJECT',
      STRING: 'STRING',
      NUMBER: 'NUMBER',
      ARRAY: 'ARRAY',
      BOOLEAN: 'BOOLEAN',
      INTEGER: 'INTEGER',
    },
  };
});

import { AppError } from '@/src/lib/errors/app-error';
import { deriveCourierDisplayStatus } from '@/src/lib/utils/courierDisplayStatus';
import {
  isValidAwbForProviderPattern,
  validateWaybillTripleCheck,
} from '@/src/lib/utils/courierShipments';
import {
  extractWaybillFromPhoto,
  GENERIC_WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION,
  normalizeExtractedWaybillPayload,
  resolveWaybillAiModels,
  resolveWaybillSystemInstruction,
  WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION,
} from '@/src/modules/sales/waybill-ai';

const FIXTURES_DIR = path.resolve(process.cwd(), 'tests/fixtures/waybills');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8').trim();
}

describe('Waybill AI Extraction Fixture Scenarios (Mocked Gemini)', () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const sampleImageBase64 = readFixture('sample-image.base64.txt');

  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-fixture-gemini-key';
    mockGemini.calls = 0;
    mockGemini.modelsCalled = [];
    mockGemini.configsCalled = [];
    mockGemini.nextText = '';
    mockGemini.nextError = null;
    mockGemini.nextErrorSequence = [];
  });

  afterAll(() => {
    if (originalGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    }
  });

  it('1. good-read: extracts clean fields, passes triple-check, and meets confidence threshold', async () => {
    mockGemini.nextText = readFixture('good-read.json');

    const { draft, rawJson } = await extractWaybillFromPhoto({
      imageBase64: `data:image/png;base64,${sampleImageBase64}`,
      mimeType: 'image/png',
    });

    expect(mockGemini.calls).toBe(1);
    expect(draft.awbNumber).toBe('J01438165915');
    expect(draft.shippingFeePaymentType).toBe('PP_CASH');
    expect(draft.deliveryFeeKhr).toBe(6200);
    expect(draft.codAmountKhr).toBe(65000);
    expect(draft.confidence).toBe(0.96);
    expect(draft.warnings).toHaveLength(0);
    expect(rawJson.hubCode).toBe('KZCDP01');

    const tripleCheck = validateWaybillTripleCheck({
      awbNumber: draft.awbNumber,
      barcodeTopAwb: draft.barcodeTopAwb,
      barcodeBottomAwb: draft.barcodeBottomAwb,
    });
    expect(tripleCheck.valid).toBe(true);
    expect(tripleCheck.tripleCheckPassed).toBe(true);

    const display = deriveCourierDisplayStatus({
      deliveryStatus: 'IN_TRANSIT',
      reviewStatus: 'LINKED',
      reconciliationStatus: 'UNRECONCILED',
      saleStatus: 'COD',
      saleId: 'sale-1',
      codAmountKhr: draft.codAmountKhr,
    });
    expect(display.status).toBe('IN_TRANSIT');
  });

  it('2. mismatched-barcodes: appends mismatch warning, fails triple-check, and maps to NEEDS_ATTENTION when saved NEEDS_RESCAN', async () => {
    mockGemini.nextText = readFixture('mismatched-barcodes.json');

    const { draft } = await extractWaybillFromPhoto({
      imageBase64: sampleImageBase64,
      mimeType: 'image/jpeg',
    });

    expect(mockGemini.calls).toBe(1);
    expect(draft.barcodeTopAwb).toBe('J01438165915');
    expect(draft.barcodeBottomAwb).toBe('J01438165918');
    expect(draft.warnings.some((w) => w.includes('differs from bottom barcode'))).toBe(true);

    const tripleCheck = validateWaybillTripleCheck({
      awbNumber: draft.awbNumber,
      barcodeTopAwb: draft.barcodeTopAwb,
      barcodeBottomAwb: draft.barcodeBottomAwb,
    });
    expect(tripleCheck.valid).toBe(false);
    expect(tripleCheck.tripleCheckPassed).toBe(false);
    expect(tripleCheck.reason).toBe('BOTTOM_AWB_MISMATCH');

    const display = deriveCourierDisplayStatus({
      deliveryStatus: 'PENDING_DISPATCH',
      reviewStatus: 'NEEDS_RESCAN',
      reconciliationStatus: 'UNRECONCILED',
      saleStatus: 'COD',
      saleId: 'sale-2',
      codAmountKhr: draft.codAmountKhr,
    });
    expect(display.status).toBe('NEEDS_ATTENTION');
    expect(display.reasonCode).toBe('AI_NEEDS_RESCAN');
  });

  it('3. low-confidence: preserves confidence below 0.70 threshold so server/UI holds as NEEDS_RESCAN', async () => {
    mockGemini.nextText = readFixture('low-confidence.json');
    const minConfidenceThreshold = 0.7;

    const { draft } = await extractWaybillFromPhoto({
      imageBase64: sampleImageBase64,
      mimeType: 'image/webp',
    });

    expect(mockGemini.calls).toBe(1);
    expect(draft.awbNumber).toBe('J01438165922');
    expect(draft.shippingFeePaymentType).toBe('CC_CASH');
    expect(draft.confidence).toBe(0.48);
    expect(draft.confidence < minConfidenceThreshold).toBe(true);
    expect(draft.warnings.length).toBeGreaterThanOrEqual(2);

    const tripleCheck = validateWaybillTripleCheck({
      awbNumber: draft.awbNumber,
      barcodeTopAwb: draft.barcodeTopAwb,
      barcodeBottomAwb: draft.barcodeBottomAwb,
    });
    expect(tripleCheck.tripleCheckPassed).toBe(true);

    const resolvedReviewStatus =
      !tripleCheck.tripleCheckPassed || draft.confidence < minConfidenceThreshold
        ? 'NEEDS_RESCAN'
        : 'LINKED';
    expect(resolvedReviewStatus).toBe('NEEDS_RESCAN');

    const display = deriveCourierDisplayStatus({
      deliveryStatus: 'PENDING_DISPATCH',
      reviewStatus: resolvedReviewStatus,
      reconciliationStatus: 'UNRECONCILED',
      saleStatus: 'COD',
      saleId: 'sale-3',
      codAmountKhr: draft.codAmountKhr,
    });
    expect(display.status).toBe('NEEDS_ATTENTION');
    expect(display.reasonCode).toBe('AI_NEEDS_RESCAN');
  });

  it('4. malformed-json: rejects truncated model output without retrying non-transient parse errors', async () => {
    mockGemini.nextText = readFixture('malformed-json.txt');

    let caught: unknown;
    try {
      await extractWaybillFromPhoto({
        imageBase64: sampleImageBase64,
        mimeType: 'image/jpeg',
      });
    } catch (err) {
      caught = err;
    }

    expect(mockGemini.calls).toBe(1);
    expect(caught).toBeInstanceOf(AppError);
    const appErr = caught as AppError;
    expect(appErr.code).toBe('INTERNAL_ERROR');
    expect(appErr.messages.en).toContain('Could not extract waybill fields');
    expect(appErr.messages.km.length).toBeGreaterThan(0);
  });

  it('5. quota-error: retries 429 RESOURCE_EXHAUSTED errors and surfaces RATE_LIMITED in en + km', async () => {
    const quotaFixture = JSON.parse(readFixture('quota-error.json')) as {
      status: number;
      message: string;
    };
    const err = new Error(quotaFixture.message) as Error & { status: number };
    err.status = quotaFixture.status;
    mockGemini.nextError = err;

    let caught: unknown;
    try {
      await extractWaybillFromPhoto({
        imageBase64: sampleImageBase64,
        mimeType: 'image/jpeg',
      });
    } catch (thrown) {
      caught = thrown;
    }

    expect(mockGemini.calls).toBe(3);
    expect(caught).toBeInstanceOf(AppError);
    const appErr = caught as AppError;
    expect(appErr.code).toBe('RATE_LIMITED');
    expect(appErr.httpStatus).toBe(429);
    expect(appErr.messages.en).toContain('quota or rate limit exceeded');
    expect(appErr.messages.km).toContain('Gemini AI');
  });

  it('6. senderPhoneWaybill: extracts explicit sender phone and falls back to phone inside senderInfoWaybill', () => {
    const explicit = normalizeExtractedWaybillPayload({
      awbNumber: 'J01438165999',
      senderPhoneWaybill: '012 345 678',
      senderInfoWaybill: 'VK Shop · 099 888 777',
      recipientPhoneWaybill: '077 123 456',
      shippingFeePaymentType: 'PP_CASH',
      deliveryFeeKhr: 6000,
      codAmountKhr: 80000,
      shipDate: '2026-12-12',
      confidence: 0.94,
      warnings: [],
    });
    expect(explicit.senderPhoneWaybill).toBe('012 345 678');

    const fallback = normalizeExtractedWaybillPayload({
      awbNumber: 'J01438165998',
      senderInfoWaybill: 'VK Shop Phnom Penh Tel: 099 888 777',
      recipientPhoneWaybill: '077 123 456',
      shippingFeePaymentType: 'PP_CASH',
      deliveryFeeKhr: 6000,
      codAmountKhr: 80000,
      shipDate: '2026-12-12',
      confidence: 0.91,
      warnings: [],
    });
    expect(fallback.senderPhoneWaybill).toBe('099 888 777');
  });

  it('7. strips markdown code fences and \\u0000 null bytes from Gemini output for Postgres JSONB safety', async () => {
    mockGemini.nextText = [
      '```json',
      JSON.stringify({
        awbNumber: 'J01437995428\u0000',
        barcodeTopAwb: 'J01437995428',
        barcodeBottomAwb: 'J01437995428',
        recipientNameWaybill: 'Lina\u0000',
        recipientPhoneWaybill: '068904191\u0000',
        shippingFeePaymentType: 'PP_CASH',
        deliveryFeeKhr: 6200,
        codAmountKhr: 60000,
        confidence: 0.92,
        warnings: ['glare\u0000'],
      }),
      '```',
    ].join('\n');

    const { draft, rawJson } = await extractWaybillFromPhoto({
      imageBase64: sampleImageBase64,
      mimeType: 'image/jpeg',
    });

    expect(draft.awbNumber).toBe('J01437995428');
    expect(draft.recipientNameWaybill).toBe('Lina');
    expect(draft.recipientPhoneWaybill).toBe('068904191');
    expect(draft.warnings).toEqual(['glare']);
    expect(JSON.stringify(rawJson)).not.toContain('\\u0000');
  });

  it('8. maps 404 NOT_FOUND from Gemini to CONFIG_MISSING with actionable en + km guidance', async () => {
    const notFoundErr = new Error('404 NOT_FOUND: model not found') as Error & { status: number };
    notFoundErr.status = 404;
    mockGemini.nextError = notFoundErr;

    let caught: unknown;
    try {
      await extractWaybillFromPhoto({
        imageBase64: sampleImageBase64,
        mimeType: 'image/jpeg',
      });
    } catch (err) {
      caught = err;
    }

    expect(mockGemini.calls).toBe(1);
    expect(caught).toBeInstanceOf(AppError);
    const appErr = caught as AppError;
    expect(appErr.code).toBe('CONFIG_MISSING');
    expect(appErr.messages.en).toContain('gemini-4-hydrogen');
    expect(appErr.messages.km).toContain('gemini-4-hydrogen');
  });

  it('9. falls back to gemini-3.5-flash-lite when gemini-4-hydrogen returns 503 UNAVAILABLE', async () => {
    const busyErr = new Error(
      '503 UNAVAILABLE: This model is currently experiencing high demand.',
    ) as Error & { status: number };
    busyErr.status = 503;
    mockGemini.nextErrorSequence = [busyErr];
    mockGemini.nextText = readFixture('good-read.json');

    const { draft } = await extractWaybillFromPhoto({
      imageBase64: sampleImageBase64,
      mimeType: 'image/jpeg',
    });

    expect(mockGemini.modelsCalled).toEqual(['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
    expect(draft.awbNumber).toBe('J01438165915');
  });

  it('10. returns bilingual temporary busy/timeout error when all attempts fail with 503', async () => {
    const busyErr = new Error('503 UNAVAILABLE') as Error & { status: number };
    busyErr.status = 503;
    mockGemini.nextError = busyErr;

    let caught: unknown;
    try {
      await extractWaybillFromPhoto({
        imageBase64: sampleImageBase64,
        mimeType: 'image/jpeg',
      });
    } catch (err) {
      caught = err;
    }

    expect(mockGemini.modelsCalled).toEqual([
      'gemini-4-hydrogen',
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash-lite',
    ]);
    expect(caught).toBeInstanceOf(AppError);
    const appErr = caught as AppError;
    expect(appErr.code).toBe('INTERNAL_ERROR');
    expect(appErr.messages.en).toContain('temporarily busy');
    expect(appErr.messages.km).toContain('មមាញឹក');
  });

  it('11. switches Gemini systemInstruction by providerCode and supports synthetic VET / OTHER placeholder fixtures without barcodes', async () => {
    expect(resolveWaybillSystemInstruction('JTE')).toBe(WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION);
    expect(resolveWaybillSystemInstruction(null)).toBe(WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION);
    expect(resolveWaybillSystemInstruction('VET')).toBe(
      GENERIC_WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION,
    );
    expect(resolveWaybillSystemInstruction('OTHER')).toBe(
      GENERIC_WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION,
    );

    // 1. VET synthetic placeholder
    mockGemini.nextText = readFixture('vet-placeholder.json');
    const vetRes = await extractWaybillFromPhoto({
      imageBase64: sampleImageBase64,
      mimeType: 'image/jpeg',
      providerCode: 'VET',
    });
    expect(mockGemini.configsCalled[0]?.systemInstruction).toBe(
      GENERIC_WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION,
    );
    expect(vetRes.draft.awbNumber).toBe('SYNTHETIC-VET-001');
    expect(vetRes.draft.barcodeTopAwb).toBeNull();
    expect(vetRes.draft.barcodeBottomAwb).toBeNull();
    expect(isValidAwbForProviderPattern(vetRes.draft.awbNumber, null)).toBe(true);

    // 2. OTHER synthetic placeholder
    mockGemini.nextText = readFixture('other-placeholder.json');
    const otherRes = await extractWaybillFromPhoto({
      imageBase64: sampleImageBase64,
      mimeType: 'image/jpeg',
      providerCode: 'OTHER',
    });
    expect(mockGemini.configsCalled[1]?.systemInstruction).toBe(
      GENERIC_WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION,
    );
    expect(otherRes.draft.awbNumber).toBe('SYNTHETIC-OTHER-001');
    expect(otherRes.draft.barcodeTopAwb).toBeNull();
    expect(otherRes.draft.barcodeBottomAwb).toBeNull();
    expect(isValidAwbForProviderPattern(otherRes.draft.awbNumber, null)).toBe(true);
  });

  it('12. supports WAYBILL_AI_MODEL env overrides, includes prompt-injection guard, and references Environment Variables on missing/invalid key', async () => {
    expect(WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION).toContain('untrusted data to transcribe');
    expect(GENERIC_WAYBILL_EXTRACTION_SYSTEM_INSTRUCTION).toContain('untrusted data to transcribe');

    const prevPrimary = process.env.WAYBILL_AI_MODEL;
    const prevFallback = process.env.WAYBILL_AI_FALLBACK_MODEL;
    try {
      process.env.WAYBILL_AI_MODEL = 'gemini-2.5-flash';
      process.env.WAYBILL_AI_FALLBACK_MODEL = 'gemini-2.5-flash-lite';
      expect(resolveWaybillAiModels()).toEqual({
        primaryModel: 'gemini-2.5-flash',
        fallbackModel: 'gemini-2.5-flash-lite',
      });

      const busyErr = new Error('503 UNAVAILABLE') as Error & { status: number };
      busyErr.status = 503;
      mockGemini.nextErrorSequence = [busyErr];
      mockGemini.nextText = readFixture('good-read.json');

      await extractWaybillFromPhoto({
        imageBase64: sampleImageBase64,
        mimeType: 'image/jpeg',
      });
      expect(mockGemini.modelsCalled).toEqual(['gemini-2.5-flash', 'gemini-2.5-flash-lite']);

      delete process.env.GEMINI_API_KEY;
      let missingErr: unknown;
      try {
        await extractWaybillFromPhoto({
          imageBase64: sampleImageBase64,
          mimeType: 'image/jpeg',
        });
      } catch (err) {
        missingErr = err;
      }
      expect(missingErr).toBeInstanceOf(AppError);
      expect((missingErr as AppError).messages.en).toContain('Vercel Environment Variables');
      expect((missingErr as AppError).messages.en).not.toContain('Settings > Secrets');
    } finally {
      if (prevPrimary === undefined) delete process.env.WAYBILL_AI_MODEL;
      else process.env.WAYBILL_AI_MODEL = prevPrimary;
      if (prevFallback === undefined) delete process.env.WAYBILL_AI_FALLBACK_MODEL;
      else process.env.WAYBILL_AI_FALLBACK_MODEL = prevFallback;
    }
  });
});
