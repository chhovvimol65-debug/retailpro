import { describe, expect, it } from 'vitest';
import enMessages from '@/messages/en.json';
import kmMessages from '@/messages/km.json';
import { AppError, normalizeUnknownError } from '@/src/lib/errors/app-error';
import { createLogEntry, redactSensitiveData } from '@/src/lib/logging/logger';
import {
  assertNotLastActiveAdmin,
  canApproveCourierVariance,
  canConfirmCodReceived,
  DEFAULT_ROLE_PERMISSIONS,
  evaluatePermission,
} from '@/src/lib/permissions/rbac';
import { convertCurrencyWithSnapshot } from '@/src/lib/utils/currency';
import {
  parseWithAppError,
  signInSchema,
  systemSettingsUpdateSchema,
} from '@/src/lib/validation/schemas';

describe('RetailPro Phase 1 — RBAC Precedence & Admin Protection', () => {
  it('enforces Explicit User Deny > Explicit User Allow > Role Permission', () => {
    const managerPerms = DEFAULT_ROLE_PERMISSIONS.manager;

    // Role allows sales.void, but explicit DENY must block
    expect(
      evaluatePermission(
        managerPerms,
        [{ permissionKey: 'sales.void', effect: 'DENY' }],
        'sales.void',
      ),
    ).toEqual({ allowed: false, source: 'USER_DENY' });

    // Cashier role lacks reports.view, but explicit ALLOW must grant
    expect(
      evaluatePermission(
        DEFAULT_ROLE_PERMISSIONS.cashier,
        [{ permissionKey: 'reports.view', effect: 'ALLOW' }],
        'reports.view',
      ),
    ).toEqual({ allowed: true, source: 'USER_ALLOW' });

    // Otherwise falls back to Role permission
    expect(evaluatePermission(DEFAULT_ROLE_PERMISSIONS.cashier, [], 'pos.access')).toEqual({
      allowed: true,
      source: 'ROLE_ALLOW',
    });

    // Unlisted permission is denied by default
    expect(evaluatePermission(DEFAULT_ROLE_PERMISSIONS.cashier, [], 'users.manage')).toEqual({
      allowed: false,
      source: 'DEFAULT_DENY',
    });
  });

  it('prevents removing or deactivating the final active Admin', () => {
    expect(() =>
      assertNotLastActiveAdmin({
        targetIsCurrentlyActiveAdmin: true,
        targetWillRemainActiveAdmin: false,
        totalActiveAdmins: 1,
      }),
    ).toThrowError(AppError);

    expect(() =>
      assertNotLastActiveAdmin({
        targetIsCurrentlyActiveAdmin: true,
        targetWillRemainActiveAdmin: false,
        totalActiveAdmins: 2,
      }),
    ).not.toThrow();
  });

  it('narrows courier variance & AI review approval strictly to cod.variance.approve or settings.manage', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.admin).toContain('cod.variance.approve');
    expect(DEFAULT_ROLE_PERMISSIONS.manager).toContain('cod.variance.approve');
    expect(DEFAULT_ROLE_PERMISSIONS.cashier).not.toContain('cod.variance.approve');
    expect(DEFAULT_ROLE_PERMISSIONS.stock_keeper).not.toContain('cod.variance.approve');

    expect(canApproveCourierVariance(['cod.variance.approve'])).toBe(true);
    expect(canApproveCourierVariance(['settings.manage'])).toBe(true);
    expect(canApproveCourierVariance(['sales.void'])).toBe(false);
    expect(canApproveCourierVariance(['expenses.approve'])).toBe(false);
    expect(canApproveCourierVariance(['sales.void', 'expenses.approve', 'cod.waybill.manage'])).toBe(
      false,
    );
  });

  it('grants cod.received.confirm strictly to admin and manager roles', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.admin).toContain('cod.received.confirm');
    expect(DEFAULT_ROLE_PERMISSIONS.manager).toContain('cod.received.confirm');
    expect(DEFAULT_ROLE_PERMISSIONS.cashier).not.toContain('cod.received.confirm');
    expect(DEFAULT_ROLE_PERMISSIONS.stock_keeper).not.toContain('cod.received.confirm');

    expect(canConfirmCodReceived(['cod.received.confirm'])).toBe(true);
    expect(canConfirmCodReceived(['pos.access', 'cod.waybill.manage'])).toBe(false);
    expect(canConfirmCodReceived(['cod.variance.approve'])).toBe(false);
  });
});

describe('RetailPro Phase 1 — Error Handling & Secret Redaction', () => {
  it('normalizes unknown errors without leaking internal messages', () => {
    const normalized = normalizeUnknownError(new Error('PGPASSWORD=supersecret connection failed'));
    const payload = normalized.toPublicPayload('km');

    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('INTERNAL_ERROR');
    expect(payload.error.message).toBe(kmMessages.errors.INTERNAL_ERROR);
    expect(JSON.stringify(payload)).not.toContain('supersecret');
  });

  it('marks ambiguous payment states as non-retryable', () => {
    const err = new AppError('PAYMENT_AMBIGUOUS_STATE');
    expect(err.isRetryable).toBe(false);
    expect(err.httpStatus).toBe(409);
  });

  it('redacts sensitive keys and bearer/JWT tokens from structured logs', () => {
    const redacted = redactSensitiveData({
      password: 'plain-password',
      service_role_key: 'sb_secret_123',
      authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def',
      nested: {
        token: 'tok_abc',
        safeField: 'visible',
      },
    }) as Record<string, unknown>;

    expect(redacted.password).toBe('[REDACTED]');
    expect(redacted.service_role_key).toBe('[REDACTED]');
    expect(redacted.authorization).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).token).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).safeField).toBe('visible');

    const logEntry = createLogEntry('info', 'auth', 'login_attempt', { email: 'a@b.com', token: 'x' });
    expect((logEntry.data as Record<string, unknown>).token).toBe('[REDACTED]');
  });
});

describe('RetailPro Phase 1 — Validation, Currency & i18n Parity', () => {
  it('validates inputs via Zod and maps failures to VALIDATION_FAILED', () => {
    expect(() =>
      parseWithAppError(signInSchema, { username: 'user@example.com', password: 'StrongPassword1' }),
    ).toThrowError(AppError);

    expect(() =>
      parseWithAppError(signInSchema, { username: 'ab', password: '123' }),
    ).toThrowError(AppError);

    const validLogin = parseWithAppError(signInSchema, {
      username: 'Cashier_01',
      password: 'StrongPassword1',
    });
    expect(validLogin.username).toBe('cashier_01');

    const validSettings = parseWithAppError(systemSettingsUpdateSchema, {
      storeNameEn: 'RetailPro Bags',
      storeNameKm: 'ហាងកាបូប RetailPro',
      defaultLocale: 'km',
      defaultCurrency: 'USD',
      exchangeRateUsdToKhr: 4100,
      defaultTheme: 'system',
      brandPrimaryHex: '#0F766E',
    });
    expect(validSettings.exchangeRateUsdToKhr).toBe(4100);
  });

  it('converts USD and KHR accurately using transaction-time FX snapshots', () => {
    const snapshot = {
      baseCurrency: 'USD' as const,
      quoteCurrency: 'KHR' as const,
      rateUsdToKhr: 4100,
      capturedAt: '2026-11-25T00:00:00.000Z',
    };

    expect(convertCurrencyWithSnapshot(12.5, 'USD', 'KHR', snapshot)).toBe(51250);
    expect(convertCurrencyWithSnapshot(41000, 'KHR', 'USD', snapshot)).toBe(10);
  });

  it('maintains top-level and error key parity between en.json and km.json', () => {
    expect(Object.keys(kmMessages).sort()).toEqual(Object.keys(enMessages).sort());
    expect(Object.keys(kmMessages.errors).sort()).toEqual(Object.keys(enMessages.errors).sort());
    expect(Object.keys(kmMessages.auth).sort()).toEqual(Object.keys(enMessages.auth).sort());
    expect(Object.keys(kmMessages.users).sort()).toEqual(Object.keys(enMessages.users).sort());
  });
});

import {
  computeEffectivePermissions,
  extractSessionIdFromVerifiedJwt,
} from '@/src/modules/auth/server-guard';
import {
  deriveBaseUsernameFromEmail,
  resolveLegacyUsernameMap,
} from '@/src/modules/auth/username-fallback';

describe('RetailPro Phase 2 — Session Extraction & Effective Permissions', () => {
  it('extracts session_id from a verified JWT payload and falls back deterministically', () => {
    const payload = Buffer.from(JSON.stringify({ session_id: 'sess-uuid-123' })).toString(
      'base64url',
    );
    const fakeJwt = `header.${payload}.sig`;
    expect(extractSessionIdFromVerifiedJwt(fakeJwt, 'user-1')).toBe('sess-uuid-123');

    const fallbackA = extractSessionIdFromVerifiedJwt('not-a-jwt', 'user-1');
    const fallbackB = extractSessionIdFromVerifiedJwt('not-a-jwt', 'user-1');
    expect(fallbackA).toBe(fallbackB);
    expect(fallbackA.length).toBe(32);
  });

  it('computes effective permissions combining role permissions and user overrides', () => {
    const effective = computeEffectivePermissions(
      ['dashboard.view', 'pos.access', 'pos.discount'],
      [
        { permissionKey: 'pos.discount', effect: 'DENY' },
        { permissionKey: 'reports.view', effect: 'ALLOW' },
      ],
    );
    expect(effective).toContain('dashboard.view');
    expect(effective).toContain('pos.access');
    expect(effective).toContain('reports.view');
    expect(effective).not.toContain('pos.discount');
  });

  it('derives deterministic legacy usernames from email prefixes matching 0008_username_login.sql', () => {
    expect(deriveBaseUsernameFromEmail('Admin.User+1@gmail.com', 'abcd1234-0000-0000-0000-000000000000')).toBe(
      'admin.user_1',
    );
    expect(deriveBaseUsernameFromEmail('ab@gmail.com', 'abcd1234-0000-0000-0000-000000000000')).toBe(
      'ab_abcd',
    );

    const resolved = resolveLegacyUsernameMap([
      {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'admin@shop1.com',
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        email: 'admin@shop2.com',
        created_at: '2026-01-02T00:00:00Z',
      },
    ]);
    expect(resolved.get('11111111-1111-4111-8111-111111111111')).toBe('admin');
    expect(resolved.get('22222222-2222-4222-8222-222222222222')).toBe('admin_2');
  });
});
