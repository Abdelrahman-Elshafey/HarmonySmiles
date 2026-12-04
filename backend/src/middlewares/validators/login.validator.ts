import { z } from 'zod';
import { ADMIN_PASSWORD_MAX_BYTES, ADMIN_USERNAME_MAX_LENGTH } from '../../constants/auth.constants.js';

// Limits like every other input: the username fits its column, and the password is counted in
// bytes, the way bcrypt reads it (no admin can have a longer one: the seed refuses it).
export const loginSchema = z.object({
  body: z
    .object({
      username: z
        .string({ error: 'Username is required' })
        .trim()
        .min(1, 'Username is required')
        .max(ADMIN_USERNAME_MAX_LENGTH, 'Username is too long'),
      password: z
        .string({ error: 'Password is required' })
        .min(1, 'Password is required')
        .refine((password) => Buffer.byteLength(password, 'utf8') <= ADMIN_PASSWORD_MAX_BYTES, 'Password is too long'),
    })
    .strict(),
});
