import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import enMessages from '@/messages/en.json';
import { buildNavigationGroups } from '@/src/components/layout/navigationCatalog';
import type { PermissionKey } from '@/src/types/domain';

describe('Mobile App Navigation Catalog & PWA Assets', () => {
  it('exposes all 29 modules with bilingual short labels when all permissions are granted', () => {
    const groups = buildNavigationGroups(enMessages, () => true);
    const items = groups.flatMap((group) => group.items);
    const ids = new Set(items.map((item) => item.id));

    expect(items.length).toBe(29);
    expect(ids.size).toBe(29);
    expect(ids.has('analyticsReports')).toBe(true);
    for (const item of items) {
      expect(item.visible).toBe(true);
      expect(item.shortLabelKm.trim().length).toBeGreaterThan(0);
      expect(item.shortLabelEn.trim().length).toBeGreaterThan(0);
      expect(item.icon).toBeDefined();
    }
  });

  it('filters mobile launcher and bottom nav items strictly by RBAC permissions', () => {
    const cashierPerms = new Set<PermissionKey>(['pos.access']);
    const groups = buildNavigationGroups(enMessages, (perm) => cashierPerms.has(perm));
    const visibleIds = new Set(
      groups.flatMap((group) => group.items.filter((item) => item.visible).map((item) => item.id)),
    );

    expect(visibleIds.has('posTerminal')).toBe(true);
    expect(visibleIds.has('salesHistory')).toBe(true);
    expect(visibleIds.has('customers')).toBe(true);
    expect(visibleIds.has('analyticsReports')).toBe(false);
    expect(visibleIds.has('users')).toBe(false);
    expect(visibleIds.has('financialLedger')).toBe(false);
    expect(visibleIds.has('inventory')).toBe(false);

    const dashboardOnlyGroups = buildNavigationGroups(enMessages, (perm) => perm === 'dashboard.view');
    const dashboardOnlyIds = new Set(
      dashboardOnlyGroups.flatMap((g) => g.items.filter((i) => i.visible).map((i) => i.id)),
    );
    expect(dashboardOnlyIds.has('analyticsReports')).toBe(true);

    const reportsOnlyGroups = buildNavigationGroups(enMessages, (perm) => perm === 'reports.view');
    const reportsOnlyIds = new Set(
      reportsOnlyGroups.flatMap((g) => g.items.filter((i) => i.visible).map((i) => i.id)),
    );
    expect(reportsOnlyIds.has('analyticsReports')).toBe(true);
  });

  it('provides all required PWA icon files in public/ with non-zero bytes', () => {
    const requiredAssets = [
      'public/icon.svg',
      'public/pwa-192x192.png',
      'public/pwa-512x512.png',
      'public/pwa-maskable-512x512.png',
      'public/apple-touch-icon.png',
    ];

    for (const relativeAsset of requiredAssets) {
      const fullPath = path.resolve(process.cwd(), relativeAsset);
      expect(fs.existsSync(fullPath)).toBe(true);
      expect(fs.statSync(fullPath).size).toBeGreaterThan(100);
    }
  });
});
