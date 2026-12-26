import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { AppError, normalizeUnknownError } from './lib/errors/app-error';
import { logger } from './lib/logging/logger';
import { captureServerException, isSentryConfigured } from './lib/logging/sentry';
import {
  DEFAULT_ROLE_PERMISSIONS,
  evaluatePermission,
  PERMISSION_CATALOG,
} from './lib/permissions/rbac';
import { resolvePublicSupabaseFromRecord } from './lib/supabase/public-env';
import {
  createServerAdminSupabaseClient,
  getServerSupabaseConfigStatus,
} from './lib/supabase/server';
import { computeHealthWarnings, getExpectedDeploymentBaseline } from './lib/utils/health';
import {
  localeSchema,
  parseWithAppError,
  serverEnvSchema,
} from './lib/validation/schemas';
import { createPhase7AdminRouter } from './modules/admin/routes';
import {
  runStuckCodDailyDigest,
  verifyCronSecretToken,
} from './modules/admin/stuck-cod-digest';
import { createPhase2AuthRouter } from './modules/auth/routes';
import {
  extractBearerToken,
  getJwksVerificationStatus,
  isAdminMfaEnforced,
  requireAuthAndPermission,
} from './modules/auth/server-guard';
import { createPhase3CatalogRouter } from './modules/catalog/routes';
import { createPhase6FinanceRouter } from './modules/finance/routes';
import { createPhase3InventoryRouter } from './modules/inventory/routes';
import { createPhase4PurchasingRouter } from './modules/purchasing/routes';
import { createPhase7ReportsRouter } from './modules/reports/routes';
import { createPhase5SalesRouter } from './modules/sales/routes';
import { readWaybillAiDailyUsageSnapshot } from './modules/sales/waybill-ai-quota';
import type { ApiHealthStatus, PermissionKey } from './types/domain';

const HEALTH_DETAILS_CACHE_TTL_MS = 15_000;

const rbacEvaluateBodySchema = z.object({
  roleKey: z.enum(['admin', 'manager', 'cashier', 'stock_keeper']),
  permissionKey: z.string().min(1),
  userOverride: z.enum(['INHERIT', 'ALLOW', 'DENY']).default('INHERIT'),
});

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const startedAtNs = process.hrtime.bigint();
    const originalWriteHead = res.writeHead;
    res.writeHead = function (this: Response, ...args: unknown[]) {
      if (!res.headersSent && !res.getHeader('Server-Timing')) {
        const elapsedMs = Number(process.hrtime.bigint() - startedAtNs) / 1_000_000;
        res.setHeader('Server-Timing', `api;dur=${elapsedMs.toFixed(1)}`);
      }
      return Reflect.apply(originalWriteHead, this, args) as Response;
    } as typeof res.writeHead;

    res.on('finish', () => {
      if (!req.path.startsWith('/api')) return;
      const elapsedMs = Number(process.hrtime.bigint() - startedAtNs) / 1_000_000;
      if (elapsedMs >= 500) {
        logger.warn('api', 'slow_request', {
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: Math.round(elapsedMs),
        });
      }
    });

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: blob: https:",
          "media-src 'self' blob: mediastream:",
          "worker-src 'self' blob:",
          "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
          "frame-ancestors 'none'",
        ].join('; '),
      );
    }
    next();
  });

  const standardJsonParser = express.json({ limit: '1mb' });
  // Legacy base64 upload fallback capped at 4mb (within Vercel 4.5mb body limit); UI uses signed Storage uploads.
  const uploadJsonParser = express.json({ limit: '4mb' });
  // Payout preview and transient waybill scan accept base64 of up to 3 MB (~4.01 MiB JSON),
  // capped just under Vercel 4.5 MB limit so route handlers return FILE_TOO_LARGE cleanly.
  const base64EndpointJsonParser = express.json({ limit: '4500kb' });
  app.use((req, res, next) => {
    if (
      (req.path === '/api/shipments/import-payout/preview' ||
        req.path === '/api/shipments/extract-waybill') &&
      req.method === 'POST'
    ) {
      return base64EndpointJsonParser(req, res, next);
    }
    if (req.path === '/api/files/upload' && req.method === 'POST') {
      return uploadJsonParser(req, res, next);
    }
    return standardJsonParser(req, res, next);
  });

  // Public lightweight liveness endpoint (no DB queries or internal diagnostics)
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'retailpro-api',
      phase: 'phase-8-production-ready',
      timestamp: new Date().toISOString(),
    });
  });

  let cachedHealthDetails: { payload: ApiHealthStatus; expiresAt: number } | null = null;

  // Admin-only full diagnostic & schema readiness endpoint
  app.get(
    '/api/health/details',
    requireAuthAndPermission('settings.manage'),
    async (req: Request, res: Response) => {
      const bypassCache = req.query.refresh === 'true' || process.env.VITEST === 'true';
      const now = Date.now();
      if (!bypassCache && cachedHealthDetails && cachedHealthDetails.expiresAt > now) {
        res.json(cachedHealthDetails.payload);
        return;
      }

      const parsedEnv = serverEnvSchema.safeParse(process.env);
      const serverConfig = getServerSupabaseConfigStatus();
      const publicCfg = resolvePublicSupabaseFromRecord(process.env);
      const browserConfigured = Boolean(publicCfg.supabaseUrl && publicCfg.supabaseAnonKey);
      const serverConfigured = serverConfig.urlConfigured && serverConfig.anonKeyConfigured;

      let connected = false;
      let schemaReady = false;
      let phase3SchemaReady = false;
      let phase4SchemaReady = false;
      let phase5SchemaReady = false;
      let phase6SchemaReady = false;
      let phase7SchemaReady = false;
      let seeded = false;
      let appliedMigrationsCount = 0;
      let activeAdminCount: number | undefined;
      let adminsWithoutTotpCount: number | undefined;
      let waybillAiUsage:
        | {
            usageDate: string;
            globalUsed: number;
            globalLimit: number;
            userLimit: number;
          }
        | undefined;

      if (serverConfig.urlConfigured && serverConfig.serviceRoleConfigured) {
        try {
          const admin = createServerAdminSupabaseClient();
          const authUsersById = new Map<
            string,
            { factors?: Array<{ factor_type?: string; status?: string }> }
          >();
          const perPage = 200;
          let authPingError: unknown = null;
          for (let page = 1; page <= 25; page += 1) {
            const { data: usersPage, error: pageErr } = await admin.auth.admin.listUsers({
              page,
              perPage,
            });
            if (page === 1) {
              authPingError = pageErr;
            }
            if (pageErr) {
              break;
            }
            const pageUsers = usersPage?.users ?? [];
            for (const u of pageUsers) {
              if (u?.id) {
                authUsersById.set(String(u.id), {
                  factors: Array.isArray(u.factors) ? u.factors : undefined,
                });
              }
            }
            if (pageUsers.length < perPage) {
              break;
            }
          }
          if (!authPingError) {
            connected = true;
          }

          const [
            { count, error: tableError },
            { error: phase3Err },
            { error: phase4SuppliersErr },
            { error: phase4PoErr },
            { error: phase4ReceiptsErr },
            { error: phase5CustErr },
            { error: phase5CashErr },
            { error: phase5SalesErr },
            { error: phase6PayErr },
            { error: phase6ExpErr },
            { error: phase6JeErr },
            { error: phase7LayoutErr },
            { error: phase7NotifErr },
            { error: phase7BackupErr },
          ] = await Promise.all([
            admin.from('roles').select('id', { count: 'exact', head: true }),
            admin.from('products').select('id', { count: 'exact', head: true }),
            admin.from('suppliers').select('id', { count: 'exact', head: true }),
            admin.from('purchase_orders').select('id', { count: 'exact', head: true }),
            admin.from('purchase_receipts').select('id', { count: 'exact', head: true }),
            admin.from('customers').select('id', { count: 'exact', head: true }),
            admin.from('cash_sessions').select('id', { count: 'exact', head: true }),
            admin.from('sales').select('id', { count: 'exact', head: true }),
            admin.from('payments').select('id', { count: 'exact', head: true }),
            admin.from('expenses').select('id', { count: 'exact', head: true }),
            admin.from('journal_entries').select('id', { count: 'exact', head: true }),
            admin.from('dashboard_layouts').select('id', { count: 'exact', head: true }),
            admin.from('notifications').select('id', { count: 'exact', head: true }),
            admin.from('backup_records').select('id', { count: 'exact', head: true }),
          ]);

          if (!tableError) {
            schemaReady = true;
            seeded = (count ?? 0) >= 4;
          }
          if (!phase3Err) {
            phase3SchemaReady = true;
          }
          if (!phase4SuppliersErr && !phase4PoErr && !phase4ReceiptsErr) {
            phase4SchemaReady = true;
          }
          if (!phase5CustErr && !phase5CashErr && !phase5SalesErr) {
            phase5SchemaReady = true;
          }
          if (!phase6PayErr && !phase6ExpErr && !phase6JeErr) {
            phase6SchemaReady = true;
          }
          if (!phase7LayoutErr && !phase7NotifErr && !phase7BackupErr) {
            phase7SchemaReady = true;
          }

          try {
            const { data: migrationCountData, error: migCountErr } = await admin.rpc(
              'get_applied_migration_count',
            );
            if (!migCountErr && typeof migrationCountData === 'number') {
              appliedMigrationsCount = migrationCountData;
            }
          } catch {
            // Optional diagnostic RPC (added in migration 0018)
          }

          try {
            const { data: adminProfilesData, error: adminProfilesErr } = await admin
              .from('user_profiles')
              .select('id, is_active, roles!inner(role_key)')
              .eq('is_active', true)
              .eq('roles.role_key', 'admin');

            if (!adminProfilesErr) {
              const rawProfiles = Array.isArray(adminProfilesData)
                ? adminProfilesData
                : adminProfilesData
                  ? [adminProfilesData]
                  : [];

              const activeAdminIds = rawProfiles
                .filter((row) => {
                  const rec = row as {
                    id?: unknown;
                    is_active?: unknown;
                    roles?: { role_key?: unknown } | Array<{ role_key?: unknown }> | null;
                  };
                  if (rec.is_active === false || !rec.id) return false;
                  const roleRel = Array.isArray(rec.roles) ? rec.roles[0] : rec.roles;
                  return roleRel?.role_key === 'admin';
                })
                .map((row) => String((row as { id: unknown }).id));

              activeAdminCount = activeAdminIds.length;
              let missingTotp = 0;

              for (const adminId of activeAdminIds) {
                const authUser = authUsersById.get(adminId);
                let hasVerifiedTotp = false;

                if (authUser?.factors) {
                  hasVerifiedTotp = authUser.factors.some(
                    (f) => f?.factor_type === 'totp' && f?.status === 'verified',
                  );
                } else if (
                  authUser &&
                  typeof admin.auth.admin.mfa?.listFactors === 'function'
                ) {
                  const { data: factorList } = await admin.auth.admin.mfa.listFactors({
                    userId: adminId,
                  });
                  hasVerifiedTotp = (factorList?.factors ?? []).some(
                    (f) => f?.factor_type === 'totp' && f?.status === 'verified',
                  );
                }

                if (!hasVerifiedTotp) {
                  missingTotp += 1;
                }
              }

              adminsWithoutTotpCount = missingTotp;
            }
          } catch {
            // Keep health telemetry resilient if MFA lookup fails
          }

          try {
            const snapshot = await readWaybillAiDailyUsageSnapshot();
            if (snapshot) {
              waybillAiUsage = {
                usageDate: snapshot.usageDate,
                globalUsed: snapshot.globalUsed,
                globalLimit: snapshot.globalLimit,
                userLimit: snapshot.userLimit,
              };
            }
          } catch {
            // Keep health telemetry resilient if 0028 is not applied yet
          }
        } catch {
          connected = false;
        }
      }

      const jwksStatus = await getJwksVerificationStatus();
      const upstashConfigured = Boolean(
        process.env.UPSTASH_REDIS_REST_URL?.trim() &&
          process.env.UPSTASH_REDIS_REST_TOKEN?.trim(),
      );

      const region = process.env.VERCEL_REGION?.trim() || 'local';
      const nodeEnv = parsedEnv.success ? parsedEnv.data.NODE_ENV : 'development';
      const sentryConfigured = isSentryConfigured();
      const baseline = getExpectedDeploymentBaseline();
      const warnings = computeHealthWarnings({
        region,
        expectedRegions: baseline.expectedRegions,
        upstashConfigured,
        jwtSecretConfigured: jwksStatus.jwtSecretConfigured,
        appliedMigrationsCount,
        expectedMigrationCount: baseline.expectedMigrationCount,
        nodeEnv,
        sentryConfigured,
      });

      const payload: ApiHealthStatus = {
        status: 'ok',
        service: 'retailpro-api',
        phase: 'phase-8-production-ready',
        timestamp: new Date().toISOString(),
        supabase: {
          browserConfigured,
          serverConfigured,
          serviceRoleConfigured: serverConfig.serviceRoleConfigured,
          connected,
          schemaReady,
          phase3SchemaReady,
          phase4SchemaReady,
          phase5SchemaReady,
          phase6SchemaReady,
          phase7SchemaReady,
          seeded,
        },
        environment: {
          nodeEnv,
          defaultLocale: parsedEnv.success ? parsedEnv.data.VITE_DEFAULT_LOCALE : 'km',
          defaultCurrency: parsedEnv.success ? parsedEnv.data.VITE_DEFAULT_CURRENCY : 'USD',
        },
        operations: {
          region,
          upstashConfigured,
          jwtSecretConfigured: jwksStatus.jwtSecretConfigured,
          jwksVerified: jwksStatus.jwksVerified,
          appliedMigrationsCount,
          sentryConfigured,
          enforceAdminMfa: isAdminMfaEnforced(),
          ...(activeAdminCount !== undefined ? { activeAdminCount } : {}),
          ...(adminsWithoutTotpCount !== undefined ? { adminsWithoutTotpCount } : {}),
          ...(waybillAiUsage ? { waybillAiUsage } : {}),
        },
        warnings,
      };

      cachedHealthDetails = {
        payload,
        expiresAt: now + HEALTH_DETAILS_CACHE_TTL_MS,
      };

      res.json(payload);
    },
  );

  app.use('/api', createPhase2AuthRouter());
  app.use('/api', createPhase3CatalogRouter());
  app.use('/api', createPhase3InventoryRouter());
  app.use('/api', createPhase4PurchasingRouter());
  app.use('/api', createPhase5SalesRouter());
  app.use('/api', createPhase6FinanceRouter());
  app.use('/api', createPhase7ReportsRouter());
  app.use('/api', createPhase7AdminRouter());

  const handleStuckCodCron = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const bearer = extractBearerToken(req);
      if (verifyCronSecretToken(bearer)) {
        const result = await runStuckCodDailyDigest({ dispatchExternal: true });
        res.json(result);
        return;
      }

      requireAuthAndPermission('settings.manage')(req, res, (authErr) => {
        if (authErr) {
          next(authErr);
          return;
        }
        void runStuckCodDailyDigest({ dispatchExternal: true })
          .then((result) => {
            res.json(result);
          })
          .catch(next);
      });
    } catch (err) {
      next(err);
    }
  };

  app.get('/api/cron/stuck-cod-summary', handleStuckCodCron);
  app.post('/api/cron/stuck-cod-summary', handleStuckCodCron);

  // Pure Phase 1 RBAC precedence verifier endpoint (roles.manage only, no database mutation)
  app.post(
    '/api/rbac/evaluate',
    requireAuthAndPermission('roles.manage'),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(rbacEvaluateBodySchema, req.body);
        const validPerm = PERMISSION_CATALOG.some((p) => p.key === body.permissionKey);
        if (!validPerm) {
          throw new AppError('VALIDATION_FAILED', {
            details: { permissionKey: ['Unknown permission key'] },
          });
        }

        const rolePermissions = DEFAULT_ROLE_PERMISSIONS[body.roleKey];
        const overrides =
          body.userOverride === 'INHERIT'
            ? []
            : [
                {
                  permissionKey: body.permissionKey as PermissionKey,
                  effect: body.userOverride,
                },
              ];

        const result = evaluatePermission(
          rolePermissions,
          overrides,
          body.permissionKey as PermissionKey,
        );

        res.json({ ok: true, result });
      } catch (error) {
        next(error);
      }
    },
  );

  app.use('/api', (_req: Request, _res: Response, next: NextFunction) => {
    next(new AppError('NOT_FOUND'));
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const appErr = normalizeUnknownError(err);
    const localeResult = localeSchema.safeParse(req.headers['x-locale']);
    const locale = localeResult.success ? localeResult.data : 'km';

    const rawCause =
      err instanceof Error && 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
    const causeObj =
      rawCause && typeof rawCause === 'object'
        ? (rawCause as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown })
        : null;

    const logFn =
      appErr.httpStatus >= 500
        ? logger.error
        : appErr.httpStatus === 429
          ? logger.warn
          : logger.info;
    logFn('api', appErr.code, {
      path: req.path,
      method: req.method,
      status: appErr.httpStatus,
      category: appErr.category,
      ...(appErr.httpStatus >= 500
        ? {
            errorMessage: err instanceof Error ? err.message : String(err ?? ''),
            ...(causeObj?.code ? { causeCode: String(causeObj.code) } : {}),
            ...(causeObj?.message ? { causeMessage: String(causeObj.message) } : {}),
          }
        : {}),
    });

    if (appErr.httpStatus >= 500) {
      void captureServerException(err, {
        path: req.path,
        method: req.method,
        status: appErr.httpStatus,
        code: appErr.code,
        headers: req.headers as Record<string, string | string[] | undefined>,
      });
    }

    res.status(appErr.httpStatus).json(appErr.toPublicPayload(locale));
  });

  return app;
}
