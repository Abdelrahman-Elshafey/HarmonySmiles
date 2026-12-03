import pg, { type ClientBase } from 'pg';

/**
 * S14: the API's own database role, with only the rights it needs. Run by the migrate step (as the
 * schema's owner) after every migration run, so tables added later are covered too.
 *
 * Why: the role that owns a table may do anything to it: drop the audit log's append-only trigger,
 * TRUNCATE the log, drop tables. If the API connected as the owner, one SQL injection or bug would
 * have all of that. As this role it can only read and write rows, and only add rows to the log.
 * Nothing it lacks is needed: the API never creates tables, truncates or alters anything.
 *
 * Role names and passwords can't be query parameters ($1) in CREATE/ALTER ROLE or GRANT, so they are
 * quoted with pg's escapeIdentifier/escapeLiteral (and env.ts only accepts a plain role name).
 */
export const syncAppRole = async (client: ClientBase, role: string, password: string): Promise<void> => {
  const name = pg.escapeIdentifier(role);
  const { rows } = await client.query<{ db: string; exists: boolean }>(
    'SELECT current_database() AS db, EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists',
    [role],
  );
  const [{ db, exists }] = rows as [{ db: string; exists: boolean }];

  await client.query('BEGIN');
  try {
    // Also on every run for an existing role: a password changed in .env.prod takes effect on the next
    // deploy, and the attributes are reset if someone ever changed them by hand.
    await client.query(
      `${exists ? 'ALTER' : 'CREATE'} ROLE ${name} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${pg.escapeLiteral(password)}`,
    );
    await client.query(`GRANT CONNECT ON DATABASE ${pg.escapeIdentifier(db)} TO ${name}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${name}`);
    // Start from nothing, then grant: a right removed from this list is really taken away on the
    // next run. One transaction, so the API never sees a moment without its rights.
    await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${name}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${name}`);
    // The audit log is append-only for the API too (the trigger is the second wall), and the
    // migrations' own bookkeeping is none of its business.
    await client.query(`REVOKE UPDATE, DELETE ON admin_audit_log FROM ${name}`);
    await client.query(`REVOKE ALL ON schema_migrations FROM ${name}`);
    // SERIAL ids: an INSERT calls nextval() on the table's sequence, which needs USAGE.
    await client.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${name}`);
    await client.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${name}`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
};
