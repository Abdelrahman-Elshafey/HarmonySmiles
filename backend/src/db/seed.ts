import { closePool } from '../config/db.js';
import { createAdminService, resetAdminPasswordService } from '../services/auth.service.js';

// Admin accounts from the command line (there is no admin sign-up page).
//   npm run seed                        create the admin (skipped if the username exists)
//   npm run seed:reset-password         set a new password for an existing admin
// It lives in src/ so it's built into dist/ and the production image, where it runs as
//   node dist/db/seed.js [--reset-password]      (docs/DEPLOYMENT.md, "The first admin")
// A one-off CLI script, so it reads its two inputs straight from the environment, and prints to
// the console instead of the logger. The DB settings come from config/env.ts, as for the API.
const resetPassword = process.argv.includes('--reset-password');

const main = async (): Promise<void> => {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    throw new Error('ADMIN_USERNAME and ADMIN_PASSWORD environment variables are required');
  }

  if (resetPassword) {
    if (!(await resetAdminPasswordService(username, password))) {
      throw new Error(`No admin "${username}": create it first (without --reset-password)`);
    }
    // A token already issued stays valid until it expires (8 h at most): ending sessions is for v2.
    console.log(`Password of "${username}" changed. Sessions already open stay valid until they expire (8 h at most).`);
    return;
  }

  console.log(
    (await createAdminService(username, password))
      ? `Admin account "${username}" created.`
      : `Admin account "${username}" already exists, skipped (use --reset-password to change its password).`,
  );
};

main()
  .catch((error: unknown) => {
    console.error('Failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    void closePool();
  });
