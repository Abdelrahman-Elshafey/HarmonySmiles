import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../utils/AppError.js';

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
