# CLAUDE.md — HarmonySmiles

Booking site and admin dashboard for a dental clinic in **Switzerland** (`Europe/Zurich`; closed Saturday and Sunday; every comment and user-facing string is in English).
Patients book without an account. Admins log in to confirm, cancel or complete appointments and to see patients.
Three independent parts with no root `package.json`: `backend/` (Express 5 + TypeScript + PostgreSQL), `frontend/` (static HTML/CSS/Bootstrap 5, no build step), and the database schema as numbered migrations in `backend/src/db/migrations/`.
**Production** (Stage 0b, live since 2026-12-03, deployed from `dev` until the end of the plan): one Docker stack (`compose.prod.yml` at the root) on the owner's VPS at `harmonysmiles.aelshafey.com`, no published ports, behind the server's edge (repo `aelshafey-server`, which also lists every project on the server and the names/ports each has taken in `docs/PROJECTS.md`). Its gateway (`docker/gateway/Caddyfile`) sends `/api/*` to the API and serves `frontend/`, one origin. Deployed by hand on the server with `sh scripts/deploy.sh <commit>`; see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Node 24 (`backend/.nvmrc`, `engines`).

## Commands
Run everything from `backend/`:
```bash
npm run db:up      # Docker Postgres on 127.0.0.1:5435; db:down · db:logs
npm run db:migrate # apply new migrations (production: node dist/db/migrate.js before starting the API)
npm run db:reset   # dev only: drop every table and re-run all migrations (refuses with NODE_ENV=production)
npm run dev        # tsx watch src/server.ts (tsx doesn't type-check: run `npm run typecheck`)
npm test           # fast tests (*.test.ts): no DB, no Docker
npm run test:db    # DB tests (*.db.test.ts) against harmonysmiles_test in the Docker Postgres (needs db:up)
npm run lint       # ESLint, keep it at 0 problems
npm run typecheck  # tsc over src, tests and the configs (no output)
npm run build      # tsc -p tsconfig.build.json -> dist/ (gitignored, no tests; the Dockerfile builds it)
npm start          # node dist/server.js
npm run seed       # create an admin: needs ADMIN_USERNAME + ADMIN_PASSWORD env vars (seed:reset-password = new password)
```
The production stack runs locally too, from the repo root (DEPLOYMENT §7: `docker compose -f compose.prod.yml --env-file .env.prod --profile local-edge up -d --build --wait`, https://localhost:8443). Docker Desktop must be running for it and for `db:up`/`test:db` (it doesn't auto-start: `C:\Users\HP\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe`). Port 5435 because 5432 is the native Windows Postgres and 5433/5434 are other projects' dev databases (the owner's list of every project's ports and names: `docs/PROJECTS.md` in the server repo `aelshafey-server`). Moved from 5434 on 2026-12-03: update `DB_PORT` in your own `backend/.env`, then `npm run db:down && npm run db:up` (the data stays in the volume). For local dev, copy `backend/.env.example` to `.env` (it matches the Docker DB).
Tests freeze clinic time with `setNow()` from `src/test/helpers.ts`. `authMiddleware` checks the admin exists in the DB, so a test that sends `adminAuth()` is a DB test and calls `createTestAdmin()` first. Known audit bugs are written as `it.fails('B1: …')`: when you fix one, turn it into `it`. CI (`.github/workflows/ci.yml`) runs audit, lint, typecheck, both test suites and the build on every push to `dev` or `stage-*` and on every PR.
**Schema changes = a new migration**: add `src/db/migrations/NNNN_name.ts` (`export const up = sql`) and register it at the bottom of `migrations/index.ts`. Never edit or delete one that has run: `schema_migrations` stores a checksum, and the migrator refuses. Each one must keep the **previous release** working (**expand, then contract**: add in one release, remove what it replaces in a later one), because a deploy runs `migrate` while the old API still serves, and a rollback runs older code on the newer schema (the migrator accepts a database that is only *ahead*, with a warning). Each migration runs in one transaction under an advisory lock. The test DB is rebuilt from the migrations on every `test:db`. A local DB created before Stage 3 (from the old `schema.sql`) needs one `npm run db:reset`.
The package is ESM (`"type": "module"`, `"module": "nodenext"`), so relative imports end in `.js`. Don't add `ts-node`: its ESM loader doesn't resolve `.js` back to `.ts`.

## Env vars (`backend/.env`, gitignored)
Template: `backend/.env.example`. **`src/config/env.ts` is the only file of the app that reads `process.env`** (the DB tests' `TEST_DB_*` are read only by `src/test/testDb.ts`: importing `env.ts` there would exit Vitest's main process): it loads `.env` with Node's built-in `process.loadEnvFile` (no dotenv; shell variables win over the file; tests never read `.env`), validates everything with zod, and exits with a list of every problem if something is wrong. Vars: `NODE_ENV` (development|production|test, **required**, no default: a forgotten one must not mean development), `PORT`, `LOG_LEVEL`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL` (`true` for managed Postgres), `JWT_SECRET` (**at least 32 characters**), `CORS_ORIGINS` (comma-separated, optional: unset = any origin locally, **none** in production, where site and API share one origin), `TRUST_PROXY_HOPS` (0 locally, 2 on the VPS: the server's edge + the gateway), `DB_APP_USER` + `DB_APP_PASSWORD` (only for `migrate.ts`: the API's own DB role, S14). New settings go into `env.ts`'s schema, then get imported as `env.X`. `ADMIN_USERNAME`/`ADMIN_PASSWORD` (12+ characters, max 72 bytes) are only read by `db/seed.ts`. Production settings live in `.env.prod` on the server (template `.env.prod.example`); the same never-read rule applies to it. **Never read, parse, print or commit `.env`** (not even key names or lengths): ask the owner about their settings, and run the app locally with explicit shell values. `.env.example` is fine to read.

## Direction (decided 2026-12-02)
The backend and DB are being brought to the standard of the owner's UrConnection project (`d:\urconnection`).
**[docs/MASTER_PLAN.md](docs/MASTER_PLAN.md) is the plan**: stages 0–9, one branch and PR each, with the owner's decisions (Q1–Q7).
Every finding has an ID in **[docs/CODE_AUDIT.md](docs/CODE_AUDIT.md)** (`B4`, `S1`, …); start there before changing behavior.
The owner's goal is also **learning**: explain the *why* of each new concept while implementing it. The original spec requires **raw SQL with `pg`, no ORM**.

## Where to look
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**: file map, request flow, API routes, DB schema, business rules, conventions and gotchas.
- **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**: the production stack, first deploy, deploy/rollback, backups and restore, admin accounts, secrets, the local stack, memory limits, failure modes.
- **[docs/DOTNET_PORT.md](docs/DOTNET_PORT.md)**: Stage 13, the API moving to C# route by route behind the gateway: routing, traps, tests per sub-stage.
- **[docs/build-guide/](docs/build-guide/00-README.md)**: the 26-part learning guide to how the backend was built (a teaching record, not the spec).
- **[.agents/rules/](.agents/rules/)**: the owner's standing rules. [.agents/workflows/harmonysmiles.md](.agents/workflows/harmonysmiles.md) is the original assignment; where it disagrees with `docs/`, `docs/` wins.

## Key rules
- Layering: `routes/` → `handle(schema, controller)` → `controllers/` → `services/` → SQL through `config/db.ts` (`query`, `withTransaction`). Controllers stay thin; SQL lives only in services. Appointment services are split: `booking.service.ts` (public) and `appointmentAdmin.service.ts` (admin).
- Only parameterized SQL (`$1`, `$2`). Never interpolate values. Build dynamic `WHERE` clauses from fixed fragments plus pushed params, as `listAppointmentsService` does.
- Only `error.middleware.ts` turns errors into status codes (`/health/db`'s 503 is a health answer, not an error): throw `AppError(message, status)` for expected failures and plain `Error` for "can't happen" (500).
- Every route validates its input with a zod schema in `middlewares/validators/` through `handle(schema, controller)`. A controller is typed `Handler<typeof schema>`: it gets the parsed input as its first argument, never reads `req.body/query/params`, never casts, and has no try/catch (Express 5 forwards rejected promises). Schemas are `.strict()`. The API enforces every rule itself; the frontend's checks are only UX.
- Types that mirror a list or a schema are derived from it (`AppointmentStatus`, `DateRangePreset`, `CreateAppointmentDTO`), never written out a second time. `ILIKE` searches go through `containsPattern()` (`utils/sql.ts`), which escapes `%` and `_`.
- Clinic-local time only via `utils/clinicTime.ts`. Never use `new Date()` "now" or the DB's `now()` for business rules.
- `appointment_date` is a `'YYYY-MM-DD'` **string** end to end (`db.ts` overrides pg's DATE parser). Never turn it into a JS `Date` for storage or comparison.
- The booking-conflict guard is the partial unique index `unique_active_appointment`. Catch it by constraint name and return 409.
- The app is built by `createApp()` (routers are factories too), so every test gets fresh rate-limit counters. Public routes and login have per-IP limits (`limitRequests`); a phone may hold at most 2 upcoming bookings (Q3).
- Status changes go only through `changeAppointmentStatus()` and the `STATUS_TRANSITIONS` table (rules inside the `UPDATE`'s `WHERE`). A new rule = a table change, not an `if` in a controller.
- Every admin action that changes or exports patient data writes an `admin_audit_log` row **in the same statement or transaction** (Stage 8); so does the end-of-day sweep, as system rows (`appointment.auto-close`, no admin; `check_audit_actor`). A new admin action = a new `AUDIT_ACTIONS` entry plus a migration extending `check_audit_action`. The log is append-only (DB trigger): never update or delete its rows.
- A patient is phone + first name + last name + birth year (`unique_patient_identity`, names compared with `lower()`); one phone can hold a family. Phones are stored only as `+digits` (`normalizePhone`).
- Dates are parsed only with `parseISODate()` (it rejects 31 February); bookable times come only from `CLINIC_SLOT_TIMES`, and "too late to book" (1 hour of notice) only from `isTooLateToBook()`. Ids go through `dbId()` (digits, within Postgres `integer`). zod `max()`s match the column sizes. The statuses that hold a slot are `ACTIVE_STATUSES`.
- The DB enforces its own rules too (migrations 0002/0003: NOT NULLs, slot/phone/birth-year CHECKs, an `updated_at` trigger, so never set `updated_at` by hand). A value the DB rejects (too long `22001`, bad date `22007`/`22008`, or a CHECK `23514` listed in `CLIENT_INPUT_CHECKS`) becomes a 400 in `errorMiddleware`, as a backstop: the zod validators should still catch it first. A CHECK on values the server writes (e.g. `check_audit_action`) is a 500, and a DB timeout (`57014`, `55P03`) a 503. A new client-input CHECK goes into `CLIENT_INPUT_CHECKS`.
- Keep the response shape `{ success, message?, data? }`: the frontend depends on it. Unknown routes go to `notFoundMiddleware` (JSON 404).
- Log with `logger` (`utils/logger.ts`, pino) or `req.log` inside a request, never `console.*` (only CLI scripts such as `db/seed.ts` print to the console). Every request is logged once (path without the query string), with an id that is also sent back as `X-Request-Id`. Never log patient data: no query strings, no `DatabaseError.detail`.
- In production the API connects as `harmonysmiles_app` (rows only; `admin_audit_log` insert-only), granted by `db/appRole.ts` after every migrate run. A feature that needs another kind of right changes `appRole.ts` and its test, never the API's connection.
- Health checks are served at `/health` (the container's own check) and `/api/health` (through the gateway, for monitors): keep both.
- The pages' security headers (CSP) are set by the gateway, not by helmet: a new external script, style, font or frame needs `docker/gateway/Caddyfile`. Files that run in Linux containers (`*.sh`, Caddyfiles) stay LF (`.gitattributes`).
- A deploy touches only this project's stack: no `docker system/image/network prune` or anything of another project (the server is shared).

## Working conventions
- Base every new branch on **`origin/dev`** (`git fetch origin` first), named `stage-XX-name`, with its PR into `dev`. The server deploys from `dev` for now; `main` becomes production at the end of the plan. **Ask the owner before every push, and push only the stage branch itself, never `dev` or `main`.** The owner opens the PR and merges it into `dev`. `gh` isn't installed: after a push, give a prefilled compare link `https://github.com/Abdelrahman-Elshafey/HarmonySmiles/compare/dev...<branch>?expand=1`.
- `origin` = `Abdelrahman-Elshafey/HarmonySmiles` (the owner's). `upstream` = `GiovannaMagistrati/HarmonySmiles` (a collaborator's repo, where the marketing-page `feat/*` branches live); never push there or open PRs against it; it and `main` stay untouched until the end of the plan.
- Commits are authored as **A.Elshafey** only. Never mention Claude or AI in commits or PRs: no `Co-Authored-By`, no "Generated with" line.
- Code style: single quotes in backend TS, `async`/`await`, short one-line English comments that explain *why*, never audit IDs (`B21`, `S15`, `Q3`) in code comments: IDs go in commits, test names and CODE_AUDIT, so a comment reads on its own.
- After changes, in `backend/`: `npm run lint && npm run typecheck && npm test && npm run test:db && npm run build`. Each change to behavior gets a test.
- **Docs checklist for every stage**: tick the stage in MASTER_PLAN, mark the fixed items in CODE_AUDIT, and update ARCHITECTURE and this file when they change. Rewrite stale text; don't add notes on top of it.
