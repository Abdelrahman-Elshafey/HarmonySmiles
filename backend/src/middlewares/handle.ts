import type { Request, RequestHandler, Response } from 'express';
import type { z, ZodType } from 'zod';

/** What every route schema describes: some of body, query and params (D4). */
type RequestSchema = ZodType<{ body?: unknown; query?: unknown; params?: unknown }>;

/**
 * A controller: gets the validated, typed input (the schema's *output*, so coercions such as
 * '42' -> 42 and defaults have been applied), plus req and res for anything else (e.g. req.admin).
 */
export type Handler<S extends RequestSchema> = (input: z.output<S>, req: Request, res: Response) => Promise<void>;

/**
 * Validates the request with `schema`, then runs `fn` with the parsed input. Replaces the old
 * validate() middleware plus per-controller casts (`req.params as unknown as { id: number }`):
 * the controller's input type now comes from the same schema that checked it, so they can't drift.
 * If a route pairs a controller with the wrong schema, it doesn't compile.
 *
 * No try/catch: Express 5 sends a rejected promise to the error middleware by itself, so a
 * ZodError from parse() becomes a 400 and an AppError its own status, exactly as before.
 */
export const handle =
  <S extends RequestSchema>(schema: S, fn: Handler<S>): RequestHandler =>
  async (req, res) => {
    const input = schema.parse({ body: req.body, query: req.query, params: req.params });
    await fn(input, req, res);
  };
