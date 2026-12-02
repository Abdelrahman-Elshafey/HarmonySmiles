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

  if (error instanceof DatabaseError && error.code && REJECTED_VALUE_MESSAGES[error.code]) {
    // warn, not error: worth seeing (the API's validation missed it), but not a server bug.
    req.log.warn({ code: error.code, constraint: error.constraint }, 'database rejected a value');
    res.status(400).json({ success: false, message: REJECTED_VALUE_MESSAGES[error.code] });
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
  req.log.error({ err: error }, 'unhandled error');
  res.status(500).json({ success: false, message: 'Internal server error' });
};
