import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { logger } from './src/lib/logging/logger.ts';
import { createApp } from './src/server-app.ts';

export { createApp };

function parseCliFlag(flag: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg) continue;
    if (arg === flag) {
      const next = args[i + 1];
      if (next) return next;
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

function resolvePort(): number {
  const cliPort = Number(parseCliFlag('--port'));
  if (Number.isInteger(cliPort) && cliPort > 0 && cliPort <= 65535) {
    return cliPort;
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) {
    return envPort;
  }
  return 3000;
}

function resolveHost(): string {
  return parseCliFlag('--host')?.trim() || process.env.HOST?.trim() || '0.0.0.0';
}

const PORT = resolvePort();
const HOST = resolveHost();

async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === 'production';
  const httpServer = http.createServer(app);
  let viteServer: { middlewares: express.RequestHandler; close: () => Promise<void> } | null = null;

  if (!isProd) {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vitePromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        plugins: hmrDisabled
          ? [
              {
                name: 'disable-hmr-client-ws',
                enforce: 'post',
                transform(code, id) {
                  if (
                    id.includes('vite/dist/client/client.mjs') &&
                    code.includes('transport.connect(createHMRHandler(handleMessage));')
                  ) {
                    return {
                      code: code.replace(
                        'transport.connect(createHMRHandler(handleMessage));',
                        'console.debug("[vite] HMR WebSocket disabled.");',
                      ),
                      map: null,
                    };
                  }
                  return undefined;
                },
              },
            ]
          : [],
        server: {
          port: PORT,
          middlewareMode: { server: httpServer },
          ws: hmrDisabled ? false : { server: httpServer },
          hmr: hmrDisabled ? false : undefined,
        },
        appType: 'spa',
      });
      viteServer = vite;
      return vite;
    })();

    vitePromise.catch((err) => {
      logger.error('server', 'vite_startup_failed', { error: err });
      process.exit(1);
    });

    app.use((req, res, next) => {
      vitePromise
        .then((vite) => vite.middlewares(req, res, next))
        .catch((err) => {
          logger.error('server', 'vite_middleware_error', { error: err });
          if (!res.headersSent) {
            res.status(503).send('Development server unavailable.');
          } else {
            next(err);
          }
        });
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output missing');
      }
    });
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(PORT, HOST, () => {
      httpServer.off('error', reject);
      logger.info('server', 'listening', {
        host: HOST,
        port: PORT,
        mode: isProd ? 'production' : 'development',
      });
      resolve();
    });
  });

  const shutdown = () => {
    void viteServer?.close().catch(() => undefined);
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

if (process.env.VITEST !== 'true' && !process.env.VERCEL && !process.env.VERCEL_ENV) {
  startServer().catch((err) => {
    logger.error('server', 'startup_failed', { error: err });
    process.exit(1);
  });
}
