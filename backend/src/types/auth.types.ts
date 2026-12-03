import type { z } from 'zod';
import type { loginSchema } from '../middlewares/validators/login.validator.js';
import type { adminIdentitySchema } from '../utils/jwt.js';
import type { Admin } from './admin.types.js';

// D9: derived from the schemas that check them (like CreateAppointmentDTO), never written out twice.
export type LoginInput = z.output<typeof loginSchema>['body'];

/** The admin a token stands for: its payload, req.admin, and the actor of every audit row. */
export type AdminIdentity = z.output<typeof adminIdentitySchema>;

/** What loginService returns; the controller adds the usual { success, message }. */
export interface LoginResult {
  token: string;
  admin: Admin;
}
