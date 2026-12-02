import { pino } from 'pino';
import { env } from '../config/env.js';

/**
 * Structured logger. In production: one JSON object per line, easy to search in any log tool.
 * In development: pino-pretty turns the same objects into readable colored lines.
 * Tests are silent, so their output only shows test results.
 */
export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  // SECURITY: never write admin tokens into the logs.
  redact: ['req.headers.authorization'],
  // pino-pretty runs in a worker thread and is a dev dependency: only in development.
  ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty', options: { colorize: true } } } : {}),
});
