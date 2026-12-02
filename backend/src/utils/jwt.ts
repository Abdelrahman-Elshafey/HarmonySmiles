import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env.js';
import { jwtPayload } from '../types/auth.types.js';

// JWT_SECRET is validated at startup (config/env.ts): present and at least 32 characters.

// SECURITY (S5, Q4): one working day. A stolen token stops working by the evening, and the
// auth middleware also refuses it as soon as its admin is deleted.
export const TOKEN_LIFETIME = '8h';

// A valid signature only proves we signed it, not that the payload has the shape this code expects.
const payloadSchema = z.object({
  adminId: z.number().int().positive(),
  username: z.string().min(1),
});

export function signToken(payload: jwtPayload): string {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: TOKEN_LIFETIME, algorithm: 'HS256' });
}

/** Throws on a bad signature, an expired token or an unexpected payload. */
export function verifyToken(token: string): jwtPayload {
  const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
  const { adminId, username } = payloadSchema.parse(decoded);
  return { adminId, username };
}
