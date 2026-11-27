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

describe('RetailPro Phase 6 — Payments, Expenses & Financial Ledger HTTP API Auth Guards', () => {
  it('blocks unauthenticated requests across all Phase 6 routes with 401 AUTH_UNAUTHORIZED', async () => {
    const dummyId = '00000000-0000-0000-0000-000000000001';
    const endpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/payment-methods' },
      { method: 'POST', path: '/api/payment-methods' },
      { method: 'PATCH', path: `/api/payment-methods/${dummyId}` },
      { method: 'GET', path: '/api/finance/customer-debt' },
      { method: 'GET', path: '/api/finance/supplier-payables' },
      { method: 'GET', path: '/api/finance/shipping-payables' },
      { method: 'GET', path: '/api/payments' },
      { method: 'POST', path: '/api/payments' },
      { method: 'POST', path: `/api/payments/${dummyId}/reverse` },
      { method: 'GET', path: '/api/expense-categories' },
      { method: 'POST', path: '/api/expense-categories' },
      { method: 'GET', path: '/api/expenses' },
      { method: 'POST', path: '/api/expenses' },
      { method: 'POST', path: `/api/expenses/${dummyId}/submit` },
      { method: 'POST', path: `/api/expenses/${dummyId}/approve` },
      { method: 'POST', path: `/api/expenses/${dummyId}/reject` },
      { method: 'GET', path: '/api/ledger/accounts' },
      { method: 'POST', path: '/api/ledger/accounts' },
      { method: 'GET', path: '/api/ledger/periods' },
      { method: 'PATCH', path: `/api/ledger/periods/${dummyId}` },
      { method: 'GET', path: '/api/ledger/entries' },
      { method: 'POST', path: '/api/ledger/entries' },
      { method: 'POST', path: '/api/ledger/sync-postings' },
      { method: 'GET', path: '/api/finance/profit-loss' },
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
