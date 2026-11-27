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

describe('RetailPro Phase 3 — Catalog & Inventory API Security Guards', () => {
  it('blocks unauthenticated requests on all Phase 3 catalog, warehouse, and inventory routes with 401 AUTH_UNAUTHORIZED', async () => {
    const dummyId = '00000000-0000-0000-0000-000000000001';
    const protectedEndpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/catalog/meta' },
      { method: 'POST', path: '/api/catalog/brands' },
      { method: 'PATCH', path: `/api/catalog/brands/${dummyId}` },
      { method: 'POST', path: '/api/catalog/categories' },
      { method: 'PATCH', path: `/api/catalog/categories/${dummyId}` },
      { method: 'DELETE', path: `/api/catalog/categories/${dummyId}` },
      { method: 'POST', path: '/api/catalog/colors' },
      { method: 'POST', path: '/api/catalog/sizes' },
      { method: 'PATCH', path: '/api/catalog/sku-settings' },
      { method: 'POST', path: '/api/catalog/sku-generate' },
      { method: 'GET', path: '/api/products' },
      { method: 'POST', path: '/api/products' },
      { method: 'PATCH', path: `/api/products/${dummyId}` },
      { method: 'POST', path: `/api/products/${dummyId}/variants` },
      { method: 'PATCH', path: `/api/variants/${dummyId}` },
      { method: 'POST', path: '/api/barcode/generate' },
      { method: 'GET', path: '/api/barcode/templates' },
      { method: 'POST', path: '/api/barcode/templates' },
      { method: 'GET', path: '/api/warehouse/locations' },
      { method: 'POST', path: '/api/warehouse/locations' },
      { method: 'GET', path: '/api/inventory/balances' },
      { method: 'GET', path: '/api/inventory/movements' },
      { method: 'GET', path: '/api/inventory/variance-reasons' },
      { method: 'POST', path: '/api/inventory/variance-reasons' },
      { method: 'GET', path: '/api/inventory/adjustments' },
      { method: 'POST', path: '/api/inventory/adjustments' },
      { method: 'POST', path: `/api/inventory/adjustments/${dummyId}/approve` },
      { method: 'POST', path: `/api/inventory/adjustments/${dummyId}/reject` },
      { method: 'GET', path: '/api/inventory/stock-counts' },
      { method: 'GET', path: `/api/inventory/stock-counts/${dummyId}` },
      { method: 'POST', path: '/api/inventory/stock-counts' },
      { method: 'POST', path: `/api/inventory/stock-counts/${dummyId}/record` },
      { method: 'POST', path: `/api/inventory/stock-counts/${dummyId}/submit` },
      { method: 'POST', path: `/api/inventory/stock-counts/${dummyId}/approve` },
      { method: 'GET', path: '/api/inventory/damaged-lost' },
      { method: 'POST', path: '/api/inventory/damaged-lost' },
      { method: 'POST', path: `/api/inventory/damaged-lost/${dummyId}/repair-requests` },
      { method: 'POST', path: `/api/inventory/repair-requests/${dummyId}/approve` },
      { method: 'POST', path: `/api/inventory/repair-requests/${dummyId}/complete` },
      { method: 'POST', path: `/api/inventory/damaged-lost/${dummyId}/recoveries` },
      { method: 'POST', path: `/api/inventory/recoveries/${dummyId}/approve` },
    ];

    for (const endpoint of protectedEndpoints) {
      const res = await fetch(`${baseUrl}${endpoint.path}`, {
        method: endpoint.method,
        headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
        body: endpoint.method === 'GET' || endpoint.method === 'DELETE' ? undefined : JSON.stringify({}),
      });
      expect(res.status, `${endpoint.method} ${endpoint.path}`).toBe(401);
      const json = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(json.ok).toBe(false);
      expect(json.error.code).toBe('AUTH_UNAUTHORIZED');
    }
  });
});
