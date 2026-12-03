import bcrypt from 'bcrypt';
import { query, closePool } from './src/config/db.js';
import { BCRYPT_ROUNDS } from './src/services/auth.service.js';

const MIN_PASSWORD_LENGTH = 12;
// bcrypt only uses the first 72 bytes of a password and silently ignores the rest.
const MAX_PASSWORD_BYTES = 72;

// Creates the first admin account (bcrypt-hashed). Safe to re-run.
// A one-off CLI script, so it reads its two inputs straight from the environment (.env is
// already loaded by config/env.ts, imported through db.js).
const seedAdmin = async (): Promise<void> => {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;

  if (!username || !password) {
    throw new Error('ADMIN_USERNAME and ADMIN_PASSWORD environment variables are required to seed the admin account');
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new Error(`ADMIN_PASSWORD must be at most ${MAX_PASSWORD_BYTES} bytes (bcrypt ignores the rest)`);
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const result = await query(
    `INSERT INTO admins (username, password_hash)
     VALUES ($1, $2)
     ON CONFLICT (username) DO NOTHING
     RETURNING id`,
    [username, passwordHash]
  );

  if (result.rows.length > 0) {
    console.log(`Admin account "${username}" created.`);
  } else {
    console.log(`Admin account "${username}" already exists — skipped.`);
  }
};

seedAdmin()
  .catch((error) => {
    console.error('Failed to seed admin account:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    void closePool();
  });
