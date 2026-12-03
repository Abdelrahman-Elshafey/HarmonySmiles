import pg, { PoolClient, QueryResultRow } from 'pg';
import { env } from './env.js';
import { logger } from '../utils/logger.js';

// DATE columns (OID 1082, e.g. appointments.appointment_date) are a pure calendar date with
// no time-of-day meaning. pg's default parser turns them into a JS Date at LOCAL server
// midnight, which then serializes to a UTC ISO string that silently shifts a day whenever the
// server's own OS timezone isn't UTC — return the raw 'YYYY-MM-DD' text instead so no timezone
// conversion ever happens on the way out.
pg.types.setTypeParser(1082, (value: string) => value);

const pool = new pg.Pool({
  user: env.DB_USER,
  host: env.DB_HOST,
  database: env.DB_NAME,
  password: env.DB_PASSWORD,
  port: env.DB_PORT,
  max: 20,
  idleTimeoutMillis: 30000,
  // 10 s, not 2 s: a TLS handshake to a remote DB over a real network can take longer than 2 s.
  connectionTimeoutMillis: 10000,
  // Managed Postgres hosts require TLS for external connections; the local Docker DB has no cert.
  // (Verifying the server certificate is audit item S4.)
  ssl: env.DB_SSL ? { rejectUnauthorized: false } : undefined,
  // R11: without limits, one stuck query or open transaction holds its connection and locks forever,
  // and every request behind it waits. Set per connection by Postgres itself; errorMiddleware answers
  // a timeout with 503 ("try again"). Every real query here takes milliseconds.
  statement_timeout: 10_000,
  lock_timeout: 5_000, // incl. a booking waiting for the same phone's advisory lock
  idle_in_transaction_session_timeout: 10_000, // a transaction left open is ended, releasing its locks
});

// An idle connection can break (DB restart, network blip). pg removes it from the pool and opens
// a new one on the next query, so log it and keep serving: exiting would take the whole API down.
pool.on('error', (err) => {
  logger.error({ err }, 'idle database connection failed (pool will reconnect)');
});

export const query = <T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) => {
  return pool.query<T>(text, params);
};

export const getClient = (): Promise<PoolClient> => {
  return pool.connect();
};

// Ends the pool: used by graceful shutdown, one-off scripts (db/seed.ts) and tests, so they can exit.
export const closePool = (): Promise<void> => {
  return pool.end();
};

// Resolves if the database answers, rejects otherwise. Backs GET /health/db.
export const checkDatabase = async (): Promise<void> => {
  await pool.query('SELECT 1');
};

// Runs `fn` inside BEGIN/COMMIT, rolling back and releasing the client on any error.
export const withTransaction = async <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> => {
  const client = await getClient();

  // R10: while a client is checked out, the pool stops listening for its errors. If the connection
  // drops between queries (a DB restart), the client emits 'error', and an 'error' event nobody
  // listens to crashes the whole process. The failed query or ROLLBACK below reports it anyway.
  const onConnectionError = (err: Error) => logger.warn({ err }, 'database connection lost during a transaction');
  client.on('error', onConnectionError);
  // Healthy clients go back to the pool, so remove the listener or they'd pile up with each reuse.
  const releaseHealthy = () => {
    client.removeListener('error', onConnectionError);
    client.release();
  };

  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    releaseHealthy();
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
      releaseHealthy();
    } catch (rollbackError) {
      // R9: the connection itself is broken (e.g. the DB restarted). Passing an error to release()
      // destroys the client instead of handing it to the next request, and we rethrow the
      // original error below: it says what went wrong, the ROLLBACK failure is only a symptom.
      logger.warn({ err: rollbackError }, 'ROLLBACK failed, discarding the connection');
      client.release(rollbackError instanceof Error ? rollbackError : true);
    }
    throw error;
  }
};
