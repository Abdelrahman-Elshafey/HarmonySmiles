import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { jwtPayload } from '../types/auth.types.js';

// JWT_SECRET is validated at startup (config/env.ts): present and at least 32 characters.

export function signToken(payload: jwtPayload): string {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1d', algorithm: 'HS256' });
}

export function verifyToken(token: string): jwtPayload {
  return jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as jwtPayload;
}
