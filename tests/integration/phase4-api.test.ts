import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '@/server';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('RetailPro Phase 4 — Purchase & Shipping HTTP API Auth Guards', () => {
  it('blocks unauthenticated requests across all Phase 4 routes with 401 AUTH_UNAUTHORIZED', async () => {
    const endpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/suppliers' },
      { method: 'GET', path: '/api/suppliers/00000000-0000-0000-0000-000000000001' },
      { method: 'POST', path: '/api/suppliers' },
      { method: 'PATCH', path: '/api/suppliers/00000000-0000-0000-0000-000000000001' },
      { method: 'GET', path: '/api/purchase-budgets' },
      { method: 'POST', path: '/api/purchase-budgets' },
      { method: 'PATCH', path: '/api/purchase-budgets/00000000-0000-0000-0000-000000000001' },
      { method: 'GET', path: '/api/cost-variance-rules' },
      { method: 'POST', path: '/api/cost-variance-rules' },
      { method: 'GET', path: '/api/purchase-orders' },
      { method: 'POST', path: '/api/purchase-orders' },
      { method: 'PATCH', path: '/api/purchase-orders/00000000-0000-0000-0000-000000000001' },
      { method: 'POST', path: '/api/purchase-orders/00000000-0000-0000-0000-000000000001/submit' },
      { method: 'POST', path: '/api/purchase-orders/00000000-0000-0000-0000-000000000001/approve' },
      { method: 'POST', path: '/api/purchase-orders/00000000-0000-0000-0000-000000000001/reject' },
      { method: 'POST', path: '/api/purchase-orders/00000000-0000-0000-0000-000000000001/close-early' },
      { method: 'POST', path: '/api/purchase-orders/00000000-0000-0000-0000-000000000001/cancel' },
      { method: 'POST', path: '/api/purchase-orders/00000000-0000-0000-0000-000000000001/revisions' },
      { method: 'POST', path: '/api/purchase-order-revisions/00000000-0000-0000-0000-000000000001/approve' },
      { method: 'GET', path: '/api/shipping-providers' },
      { method: 'POST', path: '/api/shipping-providers' },
      { method: 'GET', path: '/api/purchase-shipments' },
      { method: 'POST', path: '/api/purchase-shipments' },
      { method: 'POST', path: '/api/purchase-shipments/00000000-0000-0000-0000-000000000001/payments' },
      { method: 'GET', path: '/api/purchase-additional-charges' },
      { method: 'POST', path: '/api/purchase-additional-charges' },
      { method: 'GET', path: '/api/purchase-receipts' },
      { method: 'POST', path: '/api/purchase-receipts' },
      { method: 'POST', path: '/api/purchase-receipts/00000000-0000-0000-0000-000000000001/approve-variance' },
      { method: 'GET', path: '/api/wac-history' },
      { method: 'GET', path: '/api/post-cost-adjustments' },
      { method: 'POST', path: '/api/post-cost-adjustments' },
      { method: 'POST', path: '/api/post-cost-adjustments/00000000-0000-0000-0000-000000000001/approve' },
      { method: 'GET', path: '/api/purchase-returns' },
      { method: 'POST', path: '/api/purchase-returns' },
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: { 'Content-Type': 'application/json', 'x-locale': 'km' },
        body: ep.method === 'GET' ? undefined : JSON.stringify({}),
      });
      expect(res.status, `${ep.method} ${ep.path}`).toBe(401);
      const json = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(json.ok).toBe(false);
      expect(json.error.code).toBe('AUTH_UNAUTHORIZED');
    }
  });
});
