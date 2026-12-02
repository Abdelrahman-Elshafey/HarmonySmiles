import { afterEach, describe, expect, it, vi } from 'vitest';
import { createShutdown } from './shutdown.js';

// Fakes stand in for the HTTP server, the pool and process.exit, so nothing real is stopped.
const setup = (options: { closeHangs?: boolean; poolFails?: boolean } = {}) => {
  const order: string[] = [];
  const exit = vi.fn((code: number) => order.push(`exit ${code}`));
  const server = {
    close: vi.fn((callback: (err?: Error) => void) => {
      order.push('server closed');
      if (!options.closeHangs) callback();
    }),
  };
  const closePool = vi.fn(async () => {
    order.push('pool closed');
    if (options.poolFails) throw new Error('pool broke');
  });
  const logger = { info: vi.fn(), error: vi.fn() };
  const shutdown = createShutdown({ server, closePool, logger, exit, timeoutMs: 50 });
  return { shutdown, server, closePool, exit, order };
};

describe('createShutdown', () => {
  afterEach(() => vi.useRealTimers());

  it('closes the server first, then the pool, then exits with 0', async () => {
    const { shutdown, order } = setup();
    shutdown('SIGTERM');
    await vi.waitFor(() => expect(order).toEqual(['server closed', 'pool closed', 'exit 0']));
  });

  it('a clean shutdown cancels the force-exit timer (exactly one exit)', async () => {
    const { shutdown, exit } = setup();
    shutdown('SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    await new Promise((resolve) => setTimeout(resolve, 80)); // past the 50 ms timeout
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('runs only once when the signal arrives twice', async () => {
    const { shutdown, server, exit } = setup();
    shutdown('SIGINT');
    shutdown('SIGINT');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
    expect(server.close).toHaveBeenCalledTimes(1);
  });

  it('exits with 1 if the pool cannot be closed', async () => {
    const { shutdown, exit } = setup({ poolFails: true });
    shutdown('SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  });

  it('forces an exit with 1 when closing hangs', () => {
    vi.useFakeTimers();
    const { shutdown, closePool, exit } = setup({ closeHangs: true });
    shutdown('SIGTERM');

    vi.advanceTimersByTime(60);
    expect(closePool).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });
});
