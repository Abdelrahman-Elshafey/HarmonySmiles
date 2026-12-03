import { Request, Response, NextFunction } from 'express';
import { DatabaseError } from 'pg';
import { ZodError } from 'zod';
import { AppError } from '../utils/AppError.js';

// Postgres error codes that mean "the client sent a value the database won't store". The API's
// validation should catch these first; this is the backstop, so they're a 400, never a 500.
const REJECTED_VALUE_MESSAGES: Record<string, string> = {
  '23514': 'A value is not allowed', // check_violation (e.g. a time that isn't a clinic slot)
  '22001': 'A value is too long', // string_data_right_truncation
  '22007': 'Invalid date or time', // invalid_datetime_format
  '22008': 'Invalid date or time', // datetime_field_overflow (e.g. 31 February)
};

// B27: only these CHECKs guard values a client sends. Any other CHECK (e.g. check_audit_action)
// guards values the server writes itself, so breaking it is a server bug: a 500, not "your fault".
const CLIENT_INPUT_CHECKS = new Set([
  'check_appointment_slot', 'check_phone_format', 'check_birth_year', 'check_names_not_blank',
  'check_email_not_empty', 'check_gender',
]);

const isRejectedClientValue = (error: DatabaseError): boolean =>
  error.code === '23514' ? CLIENT_INPUT_CHECKS.has(error.constraint ?? '') : Boolean(error.code && REJECTED_VALUE_MESSAGES[error.code]);

// R11: the DB timeouts (db.ts) end a stuck statement with one of these. Nothing is broken: try again.
const BUSY_CODES = new Set(['57014', '55P03']); // query_canceled (statement_timeout), lock_not_available (lock_timeout)

// S15: a DatabaseError's `detail` repeats the row's values ("Key (phone)=(+4179…)"), and `where`/`query`
// can too. Log what identifies the failure, never the patient data behind it.
const forLog = (error: unknown): unknown =>
  error instanceof DatabaseError
    ? { type: 'DatabaseError', message: error.message, code: error.code, constraint: error.constraint, table: error.table, stack: error.stack }
    : error;

// Errors thrown by express.json() (via the http-errors package) carry their own HTTP status.
interface HttpClientError {
  status: number;
  expose: boolean;
  type?: string;
}

const isHttpClientError = (error: unknown): error is Error & HttpClientError =>
  error instanceof Error &&
  'status' in error &&
  typeof error.status === 'number' &&
  error.status >= 400 &&
  error.status < 500 &&
  'expose' in error &&
  error.expose === true;

/** Any request that matched no route ends here: a JSON 404 instead of Express's HTML page. */
export const notFoundMiddleware = (req: Request, _res: Response, next: NextFunction): void => {
  next(new AppError(`No route for ${req.method} ${req.path}`, 404));
};

export const errorMiddleware = (error: unknown, req: Request, res: Response, _next: NextFunction): void => {
  if (error instanceof ZodError) {
    res.status(400).json({
      success: false,
      message: 'Validation failed',
      errors: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
    return;
  }

  if (error instanceof AppError) {
    res.status(error.statusCode).json({ success: false, message: error.message });
    return;
  }

  if (error instanceof DatabaseError && error.code && isRejectedClientValue(error)) {
    // warn, not error: worth seeing (the API's validation missed it), but not a server bug.
    req.log.warn({ code: error.code, constraint: error.constraint }, 'database rejected a value');
    res.status(400).json({ success: false, message: REJECTED_VALUE_MESSAGES[error.code] });
    return;
  }

  if (error instanceof DatabaseError && error.code && BUSY_CODES.has(error.code)) {
    req.log.warn({ code: error.code }, 'database timeout');
    res.status(503).json({ success: false, message: 'The server is busy. Please try again in a moment.' });
    return;
  }

  // Body-parser errors are the client's fault: bad JSON (400), body too large (413), unsupported
  // charset (415)... Keep their status instead of turning them into a 500.
  if (isHttpClientError(error)) {
    const message = error.type === 'entity.parse.failed' ? 'Invalid JSON body' : error.message;
    res.status(error.status).json({ success: false, message });
    return;
  }

  // Unexpected: log everything server-side (with the request id), send nothing internal to the client.
  req.log.error({ err: forLog(error) }, 'unhandled error');
  res.status(500).json({ success: false, message: 'Internal server error' });
};
