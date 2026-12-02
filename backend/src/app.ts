import { randomUUID } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import { pinoHttp } from 'pino-http';
import { publicRouter } from './routes/public.routes.js';
import { adminRouter } from './routes/admin.routes.js';
import { errorMiddleware, notFoundMiddleware } from './middlewares/error.middleware.js';
import { checkDatabase } from './config/db.js';
import { logger } from './utils/logger.js';

const app = express();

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
    autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
    // Log only what helps debugging. Full headers would repeat on every line and include the token.
    serializers: {
      req: (req: { id: string; method: string; url: string; remoteAddress?: string }) => ({
        id: req.id,
        method: req.method,
        url: req.url,
        ip: req.remoteAddress,
      }),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
  }),
);
app.use(cors());
app.use(express.json());

// Liveness: the process runs. Cheap, never touches the DB (what a platform's health check polls).
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Readiness: the API can actually reach Postgres. 503 = running, but can't do useful work.
app.get('/health/db', async (_req, res) => {
  try {
    await checkDatabase();
    res.status(200).json({ status: 'ok', db: 'up' });
  } catch {
    res.status(503).json({ status: 'error', db: 'down' });
  }
});

app.use('/api', publicRouter);
app.use('/api/admin', adminRouter);

// Order matters: unknown routes become a 404 error, then every error is answered as JSON.
app.use(notFoundMiddleware);
app.use(errorMiddleware);

export default app;
