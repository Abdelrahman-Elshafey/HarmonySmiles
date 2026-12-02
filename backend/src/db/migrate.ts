import { closePool, getClient } from '../config/db.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { resetAndMigrate, runMigrations } from './migrator.js';

// CLI: `npm run db:migrate` applies new migrations; `npm run db:reset` (dev only) rebuilds the DB.
// In production, run the built version before starting the API: `node dist/db/migrate.js`.
const reset = process.argv.includes('--reset');

const main = async (): Promise<void> => {
  if (reset && env.NODE_ENV === 'production') {
    throw new Error('db:reset deletes every table: refusing to run with NODE_ENV=production');
  }

  const client = await getClient();
  try {
    const applied = reset ? await resetAndMigrate(client) : await runMigrations(client);
    logger.info(
      applied.length > 0
        ? `${reset ? 'Reset, then applied' : 'Applied'}: ${applied.join(', ')}`
        : `Database ${env.DB_NAME} is already up to date`,
    );
  } finally {
    client.release();
  }
};

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(message);
    // A local DB built from the old database/schema.sql has the tables but no migration history.
    if (message.includes('0001_initial failed') && message.includes('already exists')) {
      logger.error('This DB was created before migrations existed. Locally, rebuild it: npm run db:reset');
    }
    process.exitCode = 1;
  })
  .finally(() => closePool());
