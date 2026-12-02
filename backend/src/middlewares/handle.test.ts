import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { errorMiddleware } from './error.middleware.js';
import { handle } from './handle.js';
import { AppError } from '../utils/AppError.js';

// A tiny app with one route, to test handle() on its own (D4).
const schema = z.object({
  params: z.object({ id: z.coerce.number().int().positive() }).strict(),
  query: z.object({ limit: z.coerce.number().default(10) }).strict(),
});

const app = express();
app.get(
  '/items/:id',
  handle(schema, async ({ params, query }, _req, res) => {
    if (params.id === 404) throw new AppError('Item not found', 404);
    res.json({ id: params.id, limit: query.limit }); // typed: number, number
  }),
);
app.use(errorMiddleware);

describe('handle(schema, fn) (D4)', () => {
  it("passes the schema's output: coerced '7' -> 7, and the default applied", async () => {
    const res = await request(app).get('/items/7');
    expect(res.body).toEqual({ id: 7, limit: 10 });
  });

  it('invalid input never reaches the controller: 400 with per-field errors', async () => {
    const res = await request(app).get('/items/abc?extra=1');
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e: { path: string }) => e.path)).toEqual(['params.id', 'query']);
  });

  it("a controller's thrown AppError reaches the error middleware without a try/catch", async () => {
    const res = await request(app).get('/items/404');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: 'Item not found' });
  });
});
