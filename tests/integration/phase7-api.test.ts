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

describe('RetailPro Phase 7 — Reports, Dashboard, Notifications, Search, Storage & Backups HTTP API Auth Guards', () => {
  it('blocks unauthenticated requests across all Phase 7 routes with 401 AUTH_UNAUTHORIZED', async () => {
    const dummyId = '00000000-0000-0000-0000-000000000001';
    const endpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/dashboard/layout' },
      { method: 'PUT', path: '/api/dashboard/layout' },
      { method: 'GET', path: '/api/dashboard/analytics' },
      { method: 'GET', path: '/api/reports/sales' },
      { method: 'GET', path: '/api/reports/profit-loss' },
      { method: 'GET', path: '/api/reports/sales/export?format=xlsx' },
      { method: 'GET', path: '/api/notifications' },
      { method: 'POST', path: '/api/notifications/sync-alerts' },
      { method: 'PATCH', path: `/api/notifications/${dummyId}` },
      { method: 'POST', path: '/api/notifications/mark-all-read' },
      { method: 'PUT', path: '/api/notifications/preferences' },
      { method: 'POST', path: `/api/notifications/${dummyId}/retry-email` },
      { method: 'POST', path: `/api/notifications/${dummyId}/action` },
      { method: 'GET', path: '/api/search?q=bag' },
      { method: 'GET', path: '/api/search/history' },
      { method: 'DELETE', path: '/api/search/history' },
      { method: 'POST', path: '/api/search/saved-filters' },
      { method: 'DELETE', path: `/api/search/saved-filters/${dummyId}` },
      { method: 'GET', path: '/api/files/settings' },
      { method: 'PUT', path: '/api/files/settings' },
      { method: 'GET', path: '/api/files' },
      { method: 'POST', path: '/api/files/signed-upload-url' },
      { method: 'POST', path: '/api/files/confirm-upload' },
      { method: 'POST', path: '/api/files/upload' },
      { method: 'GET', path: `/api/files/${dummyId}/signed-url` },
      { method: 'DELETE', path: `/api/files/${dummyId}` },
      { method: 'GET', path: '/api/settings/system' },
      { method: 'PATCH', path: '/api/settings/system' },
      { method: 'GET', path: '/api/document-sequences' },
      { method: 'PATCH', path: `/api/document-sequences/${dummyId}` },
      { method: 'GET', path: '/api/backups' },
      { method: 'PUT', path: '/api/backups/schedule' },
      { method: 'POST', path: '/api/backups/manual' },
      { method: 'GET', path: `/api/backups/${dummyId}/download` },
      { method: 'POST', path: `/api/backups/${dummyId}/restore` },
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
