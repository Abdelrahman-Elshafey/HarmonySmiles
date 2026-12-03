import { randomUUID } from 'node:crypto';
import express, { Router, type Express, type Request } from 'express';
import type { Logger } from 'pino';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { createPublicRouter } from './routes/public.routes.js';
import { createAdminRouter } from './routes/admin.routes.js';
import { errorMiddleware, notFoundMiddleware } from './middlewares/error.middleware.js';
import { checkDatabase } from './config/db.js';
import { logger as appLogger } from './utils/logger.js';
import { env } from './config/env.js';

/**
 * Builds a new app. A factory instead of one shared app, so every test gets fresh rate-limit
 * counters (and can pass options instead of env); server.ts calls it once. Order: proxy and security headers, logging, CORS, body
 * parsing, health checks, routes, 404, error handler.
 */
interface AppOptions {
  /** Default: env.CORS_ORIGINS. Unset: any origin outside production, none (same-origin only) in production. */
  corsOrigins?: string[] | undefined;
  /** Default: env.NODE_ENV === 'production'. */
  production?: boolean;
  /** Default: env.TRUST_PROXY_HOPS. */
  trustProxyHops?: number;
  /** Default: the app's logger (silent in tests). A test passes its own to read the log lines. */
  logger?: Logger;
}

export const createApp = ({
  corsOrigins = env.CORS_ORIGINS,
  production = env.NODE_ENV === 'production',
  trustProxyHops = env.TRUST_PROXY_HOPS,
  logger = appLogger,
}: AppOptions = {}): Express => {
  const app = express();

  // Behind proxies, req.ip would be the nearest proxy's address; this tells Express how many proxy
  // hops to trust when reading X-Forwarded-For (0 locally, 2 on the VPS: the server's edge + this
  // project's gateway). The rate limits count by req.ip.
  app.set('trust proxy', trustProxyHops);

  // SECURITY (S8): protective headers (nosniff, no framing, no X-Powered-By, ...). HSTS is left to
  // the server's edge, which does HTTPS.
  app.use(helmet({ strictTransportSecurity: false }));

  // One log line per request (method, url, status, time), each with an id. The id is also sent back
  // as X-Request-Id, so an error a user reports can be matched to its log line.
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      // Health checks run every few seconds: logging them would bury the real requests.
      autoLogging: { ignore: (req) => /^\/(api\/)?health(\/|\?|$)/.test(req.url ?? '') },
      // Log only what helps debugging. Full headers would repeat on every line and include the token.
      serializers: {
        // R8: req.raw.ip is Express's client IP, which honors 'trust proxy'. remoteAddress would be
        // the socket's peer: behind a proxy, that's the proxy for every request.
        req: (req: { id: string; method: string; url: string; raw: Request }) => ({
          id: req.id,
          method: req.method,
          // S15: path only. A query string can hold patient data (admin searches by name or phone).
          url: req.url.split('?')[0],
          ip: req.raw.ip,
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  // SECURITY (S3): only the clinic's own website may call the API from a browser. CORS doesn't
  // stop curl or scripts (the rate limits do that); it stops other sites using a visitor's browser.
  // R18: on the VPS the site and the API share one origin, so production needs no list: without
  // one it sends no CORS headers at all, and browsers refuse every other site. Locally the pages
  // come from another port than the API, so there "no list" means any origin.
  if (corsOrigins) app.use(cors({ origin: corsOrigins }));
  else if (!production) app.use(cors());
  app.use(express.json());

  // B31: served twice. /health for the container's own health check (Docker calls the API
  // directly), /api/health for checks from outside: the gateway only forwards /api/* to the API.
  const health = Router();
  // Liveness: the process runs. Cheap, never touches the DB (what a platform's health check polls).
  health.get('/', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });
  // Readiness: the API can actually reach Postgres. 503 = running, but can't do useful work.
  health.get('/db', async (_req, res) => {
    try {
      await checkDatabase();
      res.status(200).json({ status: 'ok', db: 'up' });
    } catch {
      res.status(503).json({ status: 'error', db: 'down' });
    }
  });
  app.use(['/health', '/api/health'], health);

  app.use('/api', createPublicRouter());
  app.use('/api/admin', createAdminRouter());

  // Order matters: unknown routes become a 404 error, then every error is answered as JSON.
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
};
