import bcrypt from 'bcrypt';
import { query } from '../config/db.js';
import { signToken } from '../utils/jwt.js';
import { AppError } from '../utils/AppError.js';
import type { AdminIdentity, LoginInput, LoginResult } from '../types/auth.types.js';
import type { AdminWithPassword } from '../types/admin.types.js';

/** The admin a token belongs to, or undefined if they were deleted since it was issued. */
export const findAdminByIdService = async (id: number): Promise<{ id: number; username: string } | undefined> => {
  const res = await query<{ id: number; username: string }>('SELECT id, username FROM admins WHERE id = $1', [id]);
  return res.rows[0];
};

// bcrypt's cost, for the seed's hashes and the dummy below alike (D9).
export const BCRYPT_ROUNDS = 10;

// Compared against on a "no such user" login, so that path takes as long as a real "wrong password"
// one: a faster answer would reveal which usernames exist. Hashed here with BCRYPT_ROUNDS, so it
// can't fall out of step with the seed's cost (a different cost would take a different time).
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('no-such-admin', BCRYPT_ROUNDS);

export const loginService = async (input: LoginInput): Promise<LoginResult> => {
  const adminRes = await query<AdminWithPassword>(
    'SELECT id, username, password_hash, created_at FROM admins WHERE username = $1 LIMIT 1',
    [input.username]
  );
  const [admin] = adminRes.rows;

  // Same error for "no such user" and "wrong password" so we never reveal which one was wrong.
  const passwordMatches = await bcrypt.compare(input.password, admin?.password_hash ?? DUMMY_PASSWORD_HASH);
  if (!admin || !passwordMatches) {
    throw new AppError('Invalid username or password', 401);
  }

  const identity: AdminIdentity = { adminId: admin.id, username: admin.username };

  return {
    token: signToken(identity),
    admin: { id: admin.id, username: admin.username, created_at: admin.created_at },
  };
};
