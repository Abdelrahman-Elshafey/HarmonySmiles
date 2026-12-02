# Part 15 — Config, Logging and Shutdown (Stage 2)

Part 14 made bugs visible in tests. This part makes problems visible **while the server runs**: a wrong setting, a dropped DB connection, a failed request. It also makes sure that stopping the server never cuts a booking off halfway. It follows the same patterns as UrConnection's `config.ts`, `logger.ts` and `index.ts`.

## 1. One validated config file: `src/config/env.ts`

**The problem.** `process.env` was read in three files (`db.ts`, `jwt.ts`, `server.ts`), and only `JWT_SECRET` was checked. With `DB_HOST` missing, the server started, logged "running", and failed only at the first booking, as a 500, in production. Every value in `process.env` is also a *string*: `DB_SSL=false` is the truthy string `"false"`.

**The fix.** One zod schema describes every setting, its type and its default, and runs once at startup:
```ts
DB_PORT: z.coerce.number().int().positive().default(5432),   // "5434" -> 5434
DB_SSL: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters ...'),
```
If anything is wrong, `z.prettifyError` prints **every** problem at once and the process exits with code 1:
```
Invalid configuration (see backend/.env.example):
✖ DB_HOST is required
✖ JWT_SECRET must be at least 32 characters (e.g. openssl rand -hex 32)
```
The rest of the code imports `env` and gets typed values (`env.DB_PORT` is a `number`, `env.DB_SSL` a `boolean`). **Why 32 characters:** HS256 tokens are only as strong as the secret, and a short one can be brute-forced offline from a single token (audit S9).

**dotenv → `process.loadEnvFile`.** Node can read `.env` itself now, so one dependency fewer. Like dotenv, it never overrides a variable already set in the shell, which is exactly what the "seed production from your machine" recipe in DEPLOYMENT.md relies on. Tests skip `.env` entirely, so a test can never depend on what happens to be in your local file.

`parseEnv()` is exported separately, so `env.test.ts` can check the rules with made-up environments without touching the real one. This is the same idea as passing dependencies in: code that takes its inputs as arguments is easy to test.

## 2. Logging with pino: `src/utils/logger.ts` + `pino-http`

**The problem.** `console.log` gives one unstructured line, with no way to tell which request it belongs to. And `'Connected to the database'` printed for every new pool connection.

**The fix.** pino writes one **JSON object per line**, which log tools can filter (`level >= 50`, `req.url = ...`). `pino-http` logs each request once, when it finishes: method, URL, status, response time, and a random **request id**. The same id goes back to the client in the `X-Request-Id` header, so "my booking failed" plus that id leads straight to the server-side error line.

Choices worth knowing:
- **Development**: `pino-pretty` turns the JSON into readable colored lines. It runs in a worker thread and is a dev dependency, so it's used only in development. **Tests**: level `silent`.
- **Serializers** keep only `id, method, url, ip` and the status. Full headers would repeat on every line and include the admin's `Authorization` token. `redact` blanks the token as a second line of defense.
- `/health` and `/health/db` aren't logged: a platform polls them every few seconds, which would bury the real traffic.
- The 500 branch of `errorMiddleware` uses `req.log.error(...)`, so the stack trace is logged *with* the request id, and the client still only gets `Internal server error`.

## 3. Errors that aren't ours, and unknown routes (B14)

`express.json()` throws errors that already carry an HTTP status: 400 (bad JSON), 413 (body over 100 kB), 415 (unsupported charset). They used to fall through to a 500, which looks like *our* bug. `errorMiddleware` now keeps any 4xx status that the error marks as safe to show (`expose: true`). A request that matches no route reaches `notFoundMiddleware` and gets `{ success: false, message: 'No route for GET /api/nope' }` instead of Express's HTML page, which the frontend couldn't parse.

## 4. A DB connection blip shouldn't kill the API (R1)

`pool.on('error')` used to call `process.exit(1)`. That event fires when an **idle** connection in the pool breaks: the DB restarts, the network blips, maintenance happens. pg already throws the broken client away and opens a fresh one for the next query, so exiting turned a harmless blip into downtime. Now it's logged, and the server keeps running.

## 5. Two health checks (R4)

| Route | Question | Used by |
|---|---|---|
| `/health` | Is the process alive? | the platform's frequent liveness probe (must be cheap) |
| `/health/db` | Can it reach Postgres? (`SELECT 1`; 503 if not) | readiness checks, uptime monitors, you |

They're separate on purpose. If the liveness probe touched the DB, a DB outage would make the platform restart a perfectly healthy API over and over, and the restarts wouldn't fix anything.

## 6. Graceful shutdown: `src/utils/shutdown.ts` (R5)

On every deploy, the platform sends `SIGTERM` and starts the new version. Without a handler, Node dies at once, mid-request: a patient's booking can be cut off between the patient insert and the appointment insert. (The transaction rolls that back, but the patient still sees an error.) `createShutdown` does it in order:
1. `server.close()`: stop accepting connections, and wait for in-flight requests to finish.
2. `closePool()`: close the DB connections cleanly.
3. `exit(0)`, or `exit(1)` if something failed.
4. Safety net: if steps 1–3 take over 10 seconds (a stuck request), exit with 1 anyway. The tests caught a bug here: the timer must be **cancelled** after a clean exit, or a second `exit(1)` could fire.

The server, pool, logger and `exit` are passed in, so `shutdown.test.ts` checks the order and the timeout with fakes. That matters on Windows, where a process can't receive a real `SIGTERM` (Ctrl+C sends `SIGINT`, which `npm run dev` handles the same way).

## What you should have now

- `npm run dev` prints pretty request logs. Ctrl+C logs `SIGINT received, shutting down` and exits cleanly.
- A broken `.env` stops the server at once, with a clear list of problems.
- `curl localhost:3000/health/db` reports whether the database is reachable.
- Audit items R1, R2, R4, R5, R6, B14 and S9 are fixed, and each has tests.
