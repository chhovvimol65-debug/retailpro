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

describe('RetailPro Phase 5 — POS & Sales HTTP API Auth Guards', () => {
  it('blocks unauthenticated requests across all Phase 5 routes with 401 AUTH_UNAUTHORIZED', async () => {
    const endpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/customers' },
      { method: 'GET', path: '/api/customers/00000000-0000-0000-0000-000000000001' },
      { method: 'POST', path: '/api/customers' },
      { method: 'PATCH', path: '/api/customers/00000000-0000-0000-0000-000000000001' },
      { method: 'GET', path: '/api/pos/discount-limits' },
      { method: 'PUT', path: '/api/pos/discount-limits' },
      { method: 'GET', path: '/api/pos/void-thresholds' },
      { method: 'PUT', path: '/api/pos/void-thresholds' },
      { method: 'GET', path: '/api/pos/preferences' },
      { method: 'PUT', path: '/api/pos/preferences' },
      { method: 'GET', path: '/api/cash-registers' },
      { method: 'POST', path: '/api/cash-registers' },
      { method: 'GET', path: '/api/cash-sessions' },
      { method: 'POST', path: '/api/cash-sessions/open' },
      { method: 'POST', path: '/api/cash-sessions/00000000-0000-0000-0000-000000000001/close' },
      { method: 'POST', path: '/api/cash-sessions/00000000-0000-0000-0000-000000000001/review' },
      { method: 'GET', path: '/api/pos/held-carts' },
      { method: 'POST', path: '/api/pos/held-carts' },
      { method: 'POST', path: '/api/pos/held-carts/00000000-0000-0000-0000-000000000001/resume' },
      { method: 'DELETE', path: '/api/pos/held-carts/00000000-0000-0000-0000-000000000001' },
      { method: 'GET', path: '/api/sales' },
      { method: 'GET', path: '/api/sales/00000000-0000-0000-0000-000000000001' },
      { method: 'POST', path: '/api/sales/checkout' },
      { method: 'PATCH', path: '/api/sales/00000000-0000-0000-0000-000000000001/nonfinancial' },
      { method: 'GET', path: '/api/sales-returns' },
      { method: 'POST', path: '/api/sales-returns' },
      { method: 'GET', path: '/api/sale-voids' },
      { method: 'POST', path: '/api/sales/00000000-0000-0000-0000-000000000001/void-request' },
      { method: 'POST', path: '/api/sale-voids/00000000-0000-0000-0000-000000000001/approve' },
      { method: 'POST', path: '/api/sale-voids/00000000-0000-0000-0000-000000000001/reject' },
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: { 'Content-Type': 'application/json', 'x-locale': 'km' },
        body: ep.method === 'GET' || ep.method === 'DELETE' ? undefined : JSON.stringify({}),
      });
      expect(res.status, `${ep.method} ${ep.path}`).toBe(401);
      const json = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(json.ok).toBe(false);
      expect(json.error.code).toBe('AUTH_UNAUTHORIZED');
    }
  });
});
