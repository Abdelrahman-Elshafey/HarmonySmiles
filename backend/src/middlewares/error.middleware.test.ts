import type { Request, Response } from 'express';
import { DatabaseError } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { errorMiddleware } from './error.middleware.js';

/** A pg error as the driver builds it: code, constraint and detail come from Postgres. */
const dbError = (code: string, fields: Partial<DatabaseError> = {}): DatabaseError =>
  Object.assign(new DatabaseError('database said no', 0, 'error'), { code, ...fields });

/** Runs errorMiddleware with a fake req/res and returns what it answered and logged. */
const answer = (error: unknown) => {
  const log = { warn: vi.fn(), error: vi.fn() };
  const sent = { status: 0, body: undefined as unknown };
  const res = {
    status(code: number) {
      sent.status = code;
      return this;
    },
    json(body: unknown) {
      sent.body = body;
      return this;
    },
  };
  errorMiddleware(error, { log } as unknown as Request, res as unknown as Response, vi.fn());
  return { ...sent, log };
};

describe('errorMiddleware: database errors', () => {
  it('a CHECK on client input (e.g. the slot grid) is a 400', () => {
    const { status, body } = answer(dbError('23514', { constraint: 'check_appointment_slot' }));
    expect(status).toBe(400);
    expect(body).toEqual({ success: false, message: 'A value is not allowed' });
  });

  it('B27: a CHECK on values the server writes (the audit log) is a server bug: 500, logged as an error', () => {
    const { status, log } = answer(dbError('23514', { constraint: 'check_audit_action' }));
    expect(status).toBe(500);
    expect(log.error).toHaveBeenCalledOnce();
  });

  it('a value too long for its column stays a 400', () => {
    expect(answer(dbError('22001')).status).toBe(400);
  });

  it('R11: a statement or lock timeout is a 503 the client can retry', () => {
    for (const code of ['57014', '55P03']) {
      const { status, body, log } = answer(dbError(code));
      expect(status, code).toBe(503);
      expect(body).toEqual({ success: false, message: 'The server is busy. Please try again in a moment.' });
      expect(log.warn).toHaveBeenCalledOnce();
    }
  });

  it("S15: an unexpected database error is logged without `detail`, which repeats the row's values", () => {
    const { status, log } = answer(
      dbError('23505', { constraint: 'some_unique_index', detail: 'Key (phone)=(+41791234567) already exists.' }),
    );
    expect(status).toBe(500);
    const logged = JSON.stringify(log.error.mock.calls[0]?.[0]);
    expect(logged).toContain('some_unique_index');
    expect(logged).not.toContain('+41791234567');
  });
});
