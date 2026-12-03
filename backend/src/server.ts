import { createApp } from './app.js';
import { env } from './config/env.js';
import { closePool } from './config/db.js';
import { logger } from './utils/logger.js';
import { createShutdown } from './utils/shutdown.js';

// Bind to 0.0.0.0 explicitly: in a container, the gateway and Docker's health check reach the API
// over the container's network address, not localhost. (On Render, a missing host made the deploy
// time out after ~15 minutes while the logs looked perfectly fine.)
// Express 5 calls this callback on failure too (with the error), so check it before logging success.
const server = createApp().listen(env.PORT, '0.0.0.0', (err?: NodeJS.ErrnoException) => {
  if (err?.code === 'EADDRINUSE') {
    logger.error(`Port ${env.PORT} is already in use: is another copy of the API still running?`);
    process.exit(1);
  }
  if (err) throw err;
  logger.info(`API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
});

const shutdown = createShutdown({ server, closePool, logger, exit: (code) => process.exit(code) });
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
