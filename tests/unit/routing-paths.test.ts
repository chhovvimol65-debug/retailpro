import { describe, expect, it } from 'vitest';
import enMessages from '@/messages/en.json';
import { buildNavigationGroups } from '@/src/components/layout/navigationCatalog';
import {
  STANDALONE_POS_PATH,
  TAB_TO_PATH,
  VALID_TABS,
  buildRoutePath,
  buildRouteUrl,
  normalizePathname,
  readRouteStateFromLocation,
} from '@/src/lib/routing/routes';

describe('Clean Path Routing', () => {
  it('assigns a unique canonical path for every navigation module and round-trips cleanly', () => {
    const groups = buildNavigationGroups(enMessages, () => true);
    const navTabs = groups.flatMap((g) => g.items.map((item) => item.id));
    expect(navTabs.length).toBe(VALID_TABS.size);

    const seenPaths = new Set<string>();
    for (const tab of navTabs) {
      const path = buildRoutePath(tab);
      expect(path.startsWith('/')).toBe(true);
      expect(path).not.toBe(STANDALONE_POS_PATH);
      expect(seenPaths.has(path)).toBe(false);
      seenPaths.add(path);

      const parsed = readRouteStateFromLocation(path, '');
      expect(parsed).toEqual({
        tab,
        standalonePos: false,
        hadLegacyQuery: false,
      });
    }
  });

  it('resolves /admin/pos (and /pos with trailing slash or uppercase) as standalone POS', () => {
    expect(STANDALONE_POS_PATH).toBe('/admin/pos');
    expect(buildRoutePath('posTerminal', { standalone: true })).toBe('/admin/pos');

    for (const path of ['/admin/pos', '/admin/pos/', '/ADMIN/POS', '/pos']) {
      expect(readRouteStateFromLocation(path, '')).toEqual({
        tab: 'posTerminal',
        standalonePos: true,
        hadLegacyQuery: false,
      });
    }
  });

  it('preserves backward compatibility for legacy ?view=pos and ?tab= query URLs', () => {
    expect(readRouteStateFromLocation('/', '?view=pos')).toEqual({
      tab: 'posTerminal',
      standalonePos: true,
      hadLegacyQuery: true,
    });

    expect(readRouteStateFromLocation('/', '?tab=posTerminal&fullscreen=1')).toEqual({
      tab: 'posTerminal',
      standalonePos: true,
      hadLegacyQuery: true,
    });

    expect(readRouteStateFromLocation('/', '?tab=salesHistory')).toEqual({
      tab: 'salesHistory',
      standalonePos: false,
      hadLegacyQuery: true,
    });

    for (const legacyPath of ['/admin/dashboard', '/dashboard', '/admin/reports', '/reports', '/admin/reports-center']) {
      expect(readRouteStateFromLocation(legacyPath, '')).toEqual({
        tab: 'analyticsReports',
        standalonePos: false,
        hadLegacyQuery: false,
      });
    }

    expect(readRouteStateFromLocation('/', '?tab=dashboard')).toEqual({
      tab: 'analyticsReports',
      standalonePos: false,
      hadLegacyQuery: true,
    });

    expect(readRouteStateFromLocation('/', '?tab=reportsCenter')).toEqual({
      tab: 'analyticsReports',
      standalonePos: false,
      hadLegacyQuery: true,
    });
  });

  it('builds clean URLs without legacy view/tab/fullscreen params while keeping unrelated params', () => {
    expect(
      buildRouteUrl('posTerminal', {
        standalone: true,
        currentSearch: '?view=pos&fullscreen=1',
      }),
    ).toBe('/admin/pos');

    expect(
      buildRouteUrl('salesHistory', {
        currentSearch: '?tab=salesHistory&filter=cod',
        currentHash: '#top',
      }),
    ).toBe('/admin/sales?filter=cod#top');

    expect(buildRouteUrl('overview', { currentSearch: '?tab=dashboard' })).toBe('/');
  });

  it('normalizes messy slashes and falls back safely on unknown paths', () => {
    expect(normalizePathname('admin//sales/')).toBe('/admin/sales');
    expect(readRouteStateFromLocation('/unknown/route/here', '')).toEqual({
      tab: 'overview',
      standalonePos: false,
      hadLegacyQuery: false,
    });
    expect(Object.keys(TAB_TO_PATH).length).toBe(VALID_TABS.size);
  });
});
