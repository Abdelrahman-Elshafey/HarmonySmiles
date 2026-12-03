import { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../utils/jwt.js';
import { AppError } from '../utils/AppError.js';
import { findAdminByIdService } from '../services/auth.service.js';
import type { AdminIdentity } from '../types/auth.types.js';

const SESSION_ERROR = 'Invalid or expired session.';

export const authMiddleware = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    next(new AppError('Must be logged in first', 401));
    return;
  }

  let payload: AdminIdentity;
  try {
    payload = verifyToken(authHeader.slice('Bearer '.length));
  } catch {
    next(new AppError(SESSION_ERROR, 401));
    return;
  }

  // SECURITY (S5, Q4): a signature alone can't say the admin still exists, so ask the DB on every
  // request (one indexed primary-key lookup). A DB error is passed on as a 500, not a fake 401.
  try {
    const admin = await findAdminByIdService(payload.adminId);
    if (!admin) {
      next(new AppError(SESSION_ERROR, 401));
      return;
    }
    // The DB row wins over the token, so a renamed admin shows up with the current name.
    req.admin = { adminId: admin.id, username: admin.username };
    next();
  } catch (error) {
    next(error);
  }
};
