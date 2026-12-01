import type { Request } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { extractClientIp } from '@/src/lib/http/rate-limit';
import {
  detectFileMimeFromMagicBytes,
  validateUploadedFileContent,
} from '@/src/lib/utils/reports';
import {
  canViewSaleCostSnapshot,
  sanitizePostgrestSearchTerm,
  stripCostSnapshotFromSale,
} from '@/src/modules/sales/routes';

function makeMockReq(params: {
  headers?: Record<string, string>;
  remoteAddress?: string;
  ip?: string;
}): Request {
  return {
    headers: params.headers ?? {},
    socket: { remoteAddress: params.remoteAddress ?? '127.0.0.1' },
    ip: params.ip ?? '127.0.0.1',
  } as unknown as Request;
}

describe('Phase 7 Security Hardening Unit Tests (Points 7, 8, 9)', () => {
  const prevVercel = process.env.VERCEL;
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevTrustProxy = process.env.TRUST_PROXY;

  afterEach(() => {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
    if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrustProxy;
  });

  it('ignores spoofed x-forwarded-for outside Vercel/trusted proxies and uses Vercel headers on Vercel (Point 7)', () => {
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    delete process.env.TRUST_PROXY;

    const spoofedReq = makeMockReq({
      headers: { 'x-forwarded-for': '203.0.113.99', 'x-real-ip': '203.0.113.88' },
      remoteAddress: '10.0.0.5',
    });
    expect(extractClientIp(spoofedReq)).toBe('10.0.0.5');

    process.env.VERCEL = '1';
    const vercelReq = makeMockReq({
      headers: {
        'x-forwarded-for': '198.51.100.1',
        'x-vercel-forwarded-for': '192.0.2.44',
      },
      remoteAddress: '10.0.0.5',
    });
    expect(extractClientIp(vercelReq)).toBe('192.0.2.44');

    delete process.env.VERCEL;
    process.env.TRUST_PROXY = 'true';
    expect(extractClientIp(spoofedReq)).toBe('203.0.113.88');
  });

  it('detects magic bytes accurately and rejects spoofed/corrupted/oversized uploads (Point 8)', () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webpBytes = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');
    const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj', 'utf8');
    const htmlScriptBytes = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');

    expect(detectFileMimeFromMagicBytes(pngBytes)).toBe('image/png');
    expect(detectFileMimeFromMagicBytes(jpegBytes)).toBe('image/jpeg');
    expect(detectFileMimeFromMagicBytes(webpBytes)).toBe('image/webp');
    expect(detectFileMimeFromMagicBytes(pdfBytes)).toBe('application/pdf');
    expect(detectFileMimeFromMagicBytes(htmlScriptBytes)).toBeNull();

    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

    expect(
      validateUploadedFileContent({
        buffer: pngBytes,
        declaredMimeType: 'image/png',
        allowedMimeTypes: allowed,
        maxFileSizeBytes: 5_000_000,
      }),
    ).toEqual({ ok: true, detectedMimeType: 'image/png' });

    // Spoofed HTML claiming to be PNG -> rejected
    expect(
      validateUploadedFileContent({
        buffer: htmlScriptBytes,
        declaredMimeType: 'image/png',
        allowedMimeTypes: allowed,
        maxFileSizeBytes: 5_000_000,
      }),
    ).toEqual({ ok: false, reason: 'FILE_TYPE_NOT_ALLOWED' });

    // JPEG magic bytes claiming to be PDF -> rejected
    expect(
      validateUploadedFileContent({
        buffer: jpegBytes,
        declaredMimeType: 'application/pdf',
        allowedMimeTypes: allowed,
        maxFileSizeBytes: 5_000_000,
      }),
    ).toEqual({ ok: false, reason: 'FILE_TYPE_NOT_ALLOWED' });

    // Oversized valid PNG -> rejected
    expect(
      validateUploadedFileContent({
        buffer: pngBytes,
        declaredMimeType: 'image/png',
        allowedMimeTypes: allowed,
        maxFileSizeBytes: 5,
      }),
    ).toEqual({ ok: false, reason: 'FILE_TOO_LARGE' });
  });

  it('sanitizes PostgREST .or() search terms and strips cost_wac_usd_snapshot for cashier (Point 9)', () => {
    expect(sanitizePostgrestSearchTerm('INV-2025,id.eq.1()%*_')).toBe('INV-2025 id.eq.1');

    expect(canViewSaleCostSnapshot(['pos.access', 'pos.discount'])).toBe(false);
    expect(canViewSaleCostSnapshot(['pos.access', 'reports.view'])).toBe(true);
    expect(canViewSaleCostSnapshot(['pos.access', 'purchases.view'])).toBe(true);

    const sampleSale = {
      id: 's1',
      invoice_number: 'INV-2026-00001',
      sale_items: [
        {
          id: 'si1',
          sku_snapshot: 'BAG-01',
          unit_price_usd_snapshot: 45,
          cost_wac_usd_snapshot: 21.5,
        },
      ],
    };

    const cashierSale = stripCostSnapshotFromSale(sampleSale, false);
    expect('cost_wac_usd_snapshot' in cashierSale.sale_items[0]!).toBe(false);
    expect(cashierSale.sale_items[0]?.unit_price_usd_snapshot).toBe(45);

    const managerSale = stripCostSnapshotFromSale(sampleSale, true);
    expect(managerSale.sale_items[0]?.cost_wac_usd_snapshot).toBe(21.5);
  });
});
