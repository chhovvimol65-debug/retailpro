import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const ADMIN_ROLE_ID = '22222222-2222-4222-8222-222222222222';
const FIRST_ADMIN_ID = '11111111-1111-4111-8111-111111111111';

interface BootstrapMockState {
  guardAcquired: boolean;
  guardFinalizedBy: string | null;
  activeAdminIds: string[];
  failCreateUserOnce: boolean;
  rpcActions: string[];
}

let mockState: BootstrapMockState = {
  guardAcquired: false,
  guardFinalizedBy: null,
  activeAdminIds: [],
  failCreateUserOnce: false,
  rpcActions: [],
};

function createBootstrapChain(table: string) {
  let headCount = false;
  let insertPayload: Record<string, unknown> | null = null;
  let isDelete = false;
  let targetId: string | null = null;

  const resolveResult = () => {
    if (table === 'user_profiles') {
      if (headCount) {
        return { count: mockState.activeAdminIds.length, data: null, error: null };
      }
      if (insertPayload) {
        mockState.activeAdminIds.push(String(insertPayload.id));
        return { data: insertPayload, error: null };
      }
      if (isDelete && targetId) {
        mockState.activeAdminIds = mockState.activeAdminIds.filter((id) => id !== targetId);
        return { data: null, error: null };
      }
      // Existing username lookup returns null while empty
      return { data: null, error: null };
    }
    if (table === 'roles') {
      return { data: { id: ADMIN_ROLE_ID }, error: null };
    }
    return { data: null, error: null };
  };

  const chain: Record<string, unknown> = {
    select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.head) headCount = true;
      return chain;
    },
    insert: (payload: Record<string, unknown>) => {
      insertPayload = payload;
      return chain;
    },
    delete: () => {
      isDelete = true;
      return chain;
    },
    eq: (col: string, val: string) => {
      if (col === 'id') targetId = val;
      return chain;
    },
    is: () => chain,
    order: () => chain,
    maybeSingle: async () => resolveResult(),
    single: async () => resolveResult(),
    then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
      Promise.resolve(resolveResult()).then(resolve, reject),
  };
  return chain;
}

vi.mock('@/src/lib/supabase/server', () => ({
  getServerSupabaseConfigStatus: () => ({
    urlConfigured: true,
    anonKeyConfigured: true,
    serviceRoleConfigured: true,
  }),
  createServerAnonSupabaseClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  }),
  createServerAdminSupabaseClient: () => ({
    auth: {
      admin: {
        createUser: async () => {
          // Yield to event loop so concurrent callers overlap cleanly
          await new Promise((r) => setTimeout(r, 25));
          if (mockState.failCreateUserOnce) {
            mockState.failCreateUserOnce = false;
            return { data: { user: null }, error: { message: 'Transient auth creation error' } };
          }
          const idx = mockState.activeAdminIds.length + 1;
          const userId =
            idx === 1 ? FIRST_ADMIN_ID : `11111111-1111-4111-8111-11111111111${idx}`;
          return { data: { user: { id: userId } }, error: null };
        },
        deleteUser: async (id: string) => {
          mockState.activeAdminIds = mockState.activeAdminIds.filter((x) => x !== id);
          return { data: null, error: null };
        },
      },
    },
    from: (table: string) => createBootstrapChain(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'claim_admin_bootstrap_guard') {
        const action = String(args.p_action ?? 'ACQUIRE');
        mockState.rpcActions.push(action);
        if (action === 'RELEASE') {
          if (!mockState.guardFinalizedBy) {
            mockState.guardAcquired = false;
          }
          return { data: true, error: null };
        }
        if (action === 'FINALIZE') {
          mockState.guardFinalizedBy = String(args.p_user_id ?? '');
          return { data: true, error: null };
        }
        if (mockState.activeAdminIds.length > 0 || mockState.guardAcquired) {
          return {
            data: null,
            error: { message: 'AUTH_FORBIDDEN: Initial Admin bootstrap is already claimed or in progress' },
          };
        }
        mockState.guardAcquired = true;
        return { data: true, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

import { createApp } from '@/server';
import { resetRateLimitStore } from '@/src/lib/http/rate-limit';
import { invalidateActiveAdminsCache } from '@/src/modules/auth/routes';

let server: Server;
let baseUrl: string;
const prevToken = process.env.BOOTSTRAP_TOKEN;

beforeAll(async () => {
  process.env.BOOTSTRAP_TOKEN = 'race-test-bootstrap-token';
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

beforeEach(() => {
  resetRateLimitStore();
  invalidateActiveAdminsCache();
  mockState = {
    guardAcquired: false,
    guardFinalizedBy: null,
    activeAdminIds: [],
    failCreateUserOnce: false,
    rpcActions: [],
  };
});

afterAll(async () => {
  if (prevToken === undefined) delete process.env.BOOTSTRAP_TOKEN;
  else process.env.BOOTSTRAP_TOKEN = prevToken;
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('Admin Bootstrap Advisory Race Guard', () => {
  it('allows only one winner when two simultaneous bootstrap-admin requests arrive', async () => {
    const makeReq = (username: string) =>
      fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bootstrap-token': 'race-test-bootstrap-token',
          'x-locale': 'en',
        },
        body: JSON.stringify({
          username,
          email: `${username}@retailpro.test`,
          password: 'StrongPassword!123',
          fullNameEn: `Admin ${username}`,
        }),
      });

    const [res1, res2] = await Promise.all([makeReq('admin_one'), makeReq('admin_two')]);
    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 403]);
    expect(mockState.activeAdminIds).toHaveLength(1);
    expect(mockState.guardFinalizedBy).toBe(FIRST_ADMIN_ID);
    expect(mockState.rpcActions).toContain('ACQUIRE');
    expect(mockState.rpcActions).toContain('FINALIZE');
  });

  it('releases the advisory bootstrap guard if auth user creation fails so a retry can succeed', async () => {
    mockState.failCreateUserOnce = true;

    const failRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-bootstrap-token': 'race-test-bootstrap-token',
        'x-locale': 'en',
      },
      body: JSON.stringify({
        username: 'admin_retry',
        email: 'retry@retailpro.test',
        password: 'StrongPassword!123',
        fullNameEn: 'Retry Admin',
      }),
    });
    expect(failRes.status).toBe(409);
    expect(mockState.guardAcquired).toBe(false);
    expect(mockState.rpcActions).toContain('RELEASE');

    const retryRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-bootstrap-token': 'race-test-bootstrap-token',
        'x-locale': 'en',
      },
      body: JSON.stringify({
        username: 'admin_retry',
        email: 'retry@retailpro.test',
        password: 'StrongPassword!123',
        fullNameEn: 'Retry Admin',
      }),
    });
    expect(retryRes.status).toBe(201);
    expect(mockState.guardFinalizedBy).toBe(FIRST_ADMIN_ID);
  });
});
