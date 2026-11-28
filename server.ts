import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { logger } from './src/lib/logging/logger.ts';
import { createApp } from './src/server-app.ts';

export { createApp };

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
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

  app.listen(PORT, '0.0.0.0', () => {
    logger.info('server', 'listening', { port: PORT, mode: isProd ? 'production' : 'development' });
  });
}

if (process.env.VITEST !== 'true' && !process.env.VERCEL && !process.env.VERCEL_ENV) {
  startServer().catch((err) => {
    logger.error('server', 'startup_failed', { error: err });
    process.exit(1);
  });
}
