import { afterAll, describe, expect, it } from 'vitest';
import { closePool, query, withTransaction } from './db.js';

describe('withTransaction (database)', () => {
  afterAll(() => closePool());

  it('R9: when the connection dies mid-transaction, the original error survives and the pool recovers', async () => {
    // The transaction kills its own connection, so the following ROLLBACK fails too.
    const failing = withTransaction(async (client) => {
      await client.query('SELECT pg_terminate_backend(pg_backend_pid())');
    });

    await expect(failing).rejects.toMatchObject({ code: '57P01' }); // admin_shutdown: the real cause
    expect((await query('SELECT 1 AS ok')).rows[0]).toEqual({ ok: 1 }); // the dead client wasn't reused
  });
});
