import type { AdminIdentity } from './auth.types.js';

declare global {
  namespace Express {
    interface Request {
      admin?: AdminIdentity;
    }
  }
}
