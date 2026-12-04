import { closePool, getClient } from '../config/db.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { resetAndMigrate, runMigrations } from './migrator.js';
import { syncAppRole } from './appRole.js';

// CLI: `npm run db:migrate` applies new migrations; `npm run db:reset` (dev only) rebuilds the DB.
// In production, run the built version before starting the API: `node dist/db/migrate.js` (the
// `migrate` service in compose.prod.yml), as the schema's owner. With DB_APP_USER set it then
// creates/updates the API's own role and its rights (S14, appRole.ts).
const reset = process.argv.includes('--reset');

const main = async (): Promise<void> => {
  if (reset && env.NODE_ENV === 'production') {
    throw new Error('db:reset deletes every table: refusing to run with NODE_ENV=production');
  }

  const client = await getClient();
  try {
    // The API's timeouts (db.ts) don't fit here: a migration may run long, and a second migrator
    // must wait for the first one's advisory lock, not give up after 5 s.
    await client.query('SET statement_timeout = 0; SET lock_timeout = 0');
    const { applied, ahead } = reset ? await resetAndMigrate(client) : await runMigrations(client);
    if (ahead.length > 0) {
      // Expected right after a rollback; anywhere else it means this code is older than the database.
      logger.warn(`Database ${env.DB_NAME} is ahead of this code (rollback?): ${ahead.join(', ')} not in this release`);
    }
    logger.info(
      applied.length > 0
        ? `${reset ? 'Reset, then applied' : 'Applied'}: ${applied.join(', ')}`
        : `Database ${env.DB_NAME} is already up to date`,
    );
    if (env.DB_APP_USER && env.DB_APP_PASSWORD) {
      await syncAppRole(client, env.DB_APP_USER, env.DB_APP_PASSWORD);
      logger.info(`Role ${env.DB_APP_USER}: rights for the API granted`);
    }
  } finally {
    client.release();
  }
};

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
