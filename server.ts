import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, globalErrorHandler } from './server/app.ts';
import { db, ensureSeeded } from './server/db.ts';
import { isLocalNoAuthEnabled, isLoopbackAddress } from './server/middleware/auth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LOCAL_NO_AUTH = isLocalNoAuthEnabled();

function resolveBindConfig(): { port: number; host: string } {
  const args = process.argv.slice(2);
  let cliPort: number | undefined;
  let cliHost: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      const p = Number(args[i + 1]);
      if (Number.isInteger(p) && p > 0) cliPort = p;
    } else if (args[i].startsWith('--port=')) {
      const p = Number(args[i].slice('--port='.length));
      if (Number.isInteger(p) && p > 0) cliPort = p;
    } else if (args[i] === '--host' && args[i + 1]) {
      cliHost = args[i + 1];
    } else if (args[i].startsWith('--host=')) {
      cliHost = args[i].slice('--host='.length);
    }
  }
  const envPort = Number(process.env.PORT);
  const safeEnvPort =
    Number.isInteger(envPort) && envPort > 0 && envPort !== Number(process.env.NGINX_PORT || 8080)
      ? envPort
      : undefined;
  const explicitLocalNoAuth = process.env.LOCAL_NO_AUTH === 'true';
  if (LOCAL_NO_AUTH) {
    if (explicitLocalNoAuth && cliHost && !isLoopbackAddress(cliHost)) {
      console.error(
        `FATAL: LOCAL_NO_AUTH=true is restricted to loopback hosts only; refusing --host ${cliHost}.`
      );
      process.exit(1);
    }
    console.warn(
      '[SECURITY WARNING] Local login is disabled (development-only mode). Authentication is strictly enforced in production.'
    );
  }
  return {
    port: cliPort ?? safeEnvPort ?? 3000,
    host: explicitLocalNoAuth ? '127.0.0.1' : cliHost || '0.0.0.0',
  };
}

const { port: PORT, host: HOST } = resolveBindConfig();

async function startServer() {
  const app = createApp({ attachErrorHandler: false });

  let viteMiddleware: express.RequestHandler | null = null;
  let viteInitPromise: Promise<void> | null = null;

  if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    viteInitPromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: !hmrDisabled,
          watch: hmrDisabled ? null : {},
        },
        appType: 'spa',
      });
      viteMiddleware = vite.middlewares;
    })();

    app.use(async (req, res, next) => {
      try {
        if (!viteMiddleware && viteInitPromise) {
          await viteInitPromise;
        }
        if (viteMiddleware) {
          viteMiddleware(req, res, next);
          return;
        }
        next();
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  // Global error handler — returns clean JSON for API errors without leaking stack traces
  app.use(globalErrorHandler);

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`ApexSwing Lab running at http://localhost:${PORT}`);
    // Let immediate health checks and Vite middleware settle before running background seed
    const seedTimer = setTimeout(() => {
      try {
        ensureSeeded();
      } catch (err) {
        console.error('Background database seeding failed:', err);
      }
    }, 300);
    seedTimer.unref();
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down ApexSwing Lab cleanly...`);
    const forceTimer = setTimeout(() => {
      try {
        db.close();
      } catch {
        // ignore close errors during forced exit
      }
      process.exit(0);
    }, 5000);
    forceTimer.unref();

    httpServer.close(() => {
      try {
        db.close();
      } catch {
        // ignore
      }
      process.exit(0);
    });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  if (viteInitPromise) {
    viteInitPromise.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
    });
  }
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
