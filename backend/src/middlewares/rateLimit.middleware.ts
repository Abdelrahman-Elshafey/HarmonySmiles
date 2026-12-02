import type { Request } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { AppError } from '../utils/AppError.js';

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;

/** Count per client IP. IPv6 users get a whole /56 block each, so they can't dodge it by switching addresses. */
const byIp = (req: Request): string => ipKeyGenerator(req.ip ?? '');

interface LimitOptions {
  limit: number;
  windowMs: number;
  message: string;
  /** Count only failed requests (status >= 400), e.g. wrong passwords: a working admin never gets locked out. */
  onlyFailures?: boolean;
}

/**
 * At most `limit` requests per `windowMs` per IP, then a 429 through errorMiddleware, so the
 * response keeps the usual { success: false, message } shape.
 * Counters live in memory and are created per app (createApp), so every test starts fresh.
 * That's fine for one API process; several processes would need a shared store such as Redis.
 */
export const limitRequests = ({ limit, windowMs, message, onlyFailures = false }: LimitOptions) =>
  rateLimit({
    limit,
    windowMs,
    keyGenerator: byIp,
    skipSuccessfulRequests: onlyFailures,
    standardHeaders: 'draft-8', // a RateLimit header tells clients the limit and what's left
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(message, 429)),
  });
