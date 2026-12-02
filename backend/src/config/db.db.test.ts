import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, query, withTransaction } from './db.js';

describe('withTransaction (database)', () => {
  afterAll(() => closePool());

  it('R9: when the connection dies mid-transaction, the original error survives and the pool recovers', async () => {
    // The transaction kills its own connection, so the following ROLLBACK fails too. Waiting for
    // 'end' makes the disconnect land while no query is running, as it does on Linux (CI): the
    // client then emits 'error', which crashed the process when nobody listened.
    const failing = withTransaction(async (client) => {
      const ended = new Promise((resolve) => client.once('end', resolve));
      try {
        await client.query('SELECT pg_terminate_backend(pg_backend_pid())');
      } finally {
        await ended;
      }
    });

    await expect(failing).rejects.toMatchObject({ code: '57P01' }); // admin_shutdown: the real cause
    expect((await query('SELECT 1 AS ok')).rows[0]).toEqual({ ok: 1 }); // the dead client wasn't reused
  });

  it("R10: a healthy transaction leaves no extra 'error' listener on the client it gives back", async () => {
    let used: PoolClient | undefined;
    await withTransaction(async (client) => {
      used = client;
    });

    expect(used?.listenerCount('error')).toBe(1); // only the pool's own idle listener
  });
});
