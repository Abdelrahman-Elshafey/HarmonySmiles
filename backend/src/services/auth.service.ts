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

export const ADMIN_PASSWORD_MIN_LENGTH = 12;
// bcrypt only uses the first 72 bytes of a password and silently ignores the rest.
export const ADMIN_PASSWORD_MAX_BYTES = 72;

/** The reason an admin password is refused, or undefined if it's fine. Checked before anything is hashed. */
export const adminPasswordProblem = (password: string): string | undefined => {
  if (password.length < ADMIN_PASSWORD_MIN_LENGTH) {
    return `ADMIN_PASSWORD must be at least ${ADMIN_PASSWORD_MIN_LENGTH} characters`;
  }
  if (Buffer.byteLength(password, 'utf8') > ADMIN_PASSWORD_MAX_BYTES) {
    return `ADMIN_PASSWORD must be at most ${ADMIN_PASSWORD_MAX_BYTES} bytes (bcrypt ignores the rest)`;
  }
  return undefined;
};

const hashAdminPassword = (password: string): Promise<string> => {
  const problem = adminPasswordProblem(password);
  if (problem) throw new Error(problem);
  return bcrypt.hash(password, BCRYPT_ROUNDS);
};

/** Creates an admin. Returns false (and changes nothing) if the username is taken. */
export const createAdminService = async (username: string, password: string): Promise<boolean> => {
  const res = await query(
    `INSERT INTO admins (username, password_hash)
     VALUES ($1, $2)
     ON CONFLICT (username) DO NOTHING
     RETURNING id`,
    [username, await hashAdminPassword(password)],
  );
  return res.rows.length > 0;
};

/** R13: sets a new password for an existing admin. Returns false if there is no such admin. */
export const resetAdminPasswordService = async (username: string, password: string): Promise<boolean> => {
  const res = await query('UPDATE admins SET password_hash = $2 WHERE username = $1 RETURNING id', [
    username,
    await hashAdminPassword(password),
  ]);
  return res.rows.length > 0;
};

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
