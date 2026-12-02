import type { Logger } from 'pino';

export interface ShutdownDeps {
  server: { close: (callback: (err?: Error) => void) => unknown };
  closePool: () => Promise<void>;
  logger: Pick<Logger, 'info' | 'error'>;
  exit: (code: number) => void;
  /** If closing hangs (e.g. a stuck request), exit anyway after this long. */
  timeoutMs?: number;
}

/**
 * Graceful shutdown: on SIGTERM (a deploy or `docker stop`) or SIGINT (Ctrl+C), stop accepting new
 * requests, let the ones in flight finish, then close the DB pool and exit. Without this, every
 * deploy could cut a booking off halfway. Dependencies are passed in so tests can use fakes.
 */
export const createShutdown = ({ server, closePool, logger, exit, timeoutMs = 10_000 }: ShutdownDeps) => {
  let shuttingDown = false;

  return (signal: string): void => {
    if (shuttingDown) return; // a second Ctrl+C shouldn't start a second shutdown
    shuttingDown = true;
    logger.info(`${signal} received, shutting down`);

    // unref(): this timer alone must not keep the process alive.
    const forceExit = setTimeout(() => {
      logger.error(`shutdown took longer than ${timeoutMs} ms, forcing exit`);
      exit(1);
    }, timeoutMs);
    forceExit.unref();

    // Exactly one exit: whichever finishes first (a clean close or the timeout) cancels the other.
    const finish = (code: number): void => {
      clearTimeout(forceExit);
      exit(code);
    };

    server.close(async (err) => {
      try {
        await closePool();
        finish(err ? 1 : 0);
      } catch (poolError) {
        logger.error({ err: poolError }, 'could not close the database pool');
        finish(1);
      }
    });
  };
};
