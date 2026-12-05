# Master Plan — HarmonySmiles backend + database

**Goal:** bring the backend and database to the standard of the UrConnection project, which means tests, CI, migrations, validated config and one branch per stage, and fix everything in [CODE_AUDIT.md](CODE_AUDIT.md) along the way.
**Scope:** `backend/` and the database. The frontend stays as it is until a later pass, so every stage below keeps the current API responses (`{ success, message, data }`) and routes working for the existing pages.
**How to use this file:** do the stages **in order**, with **one branch and one PR per stage** (`stage-01-tooling`, …). Each stage ends in something you can run and see working. When a stage is done, tick it in the [progress table](#progress) and note anything surprising.

**Status (2026-12-02):** the owner has answered Q1–Q7. Q8–Q14 come from the third audit pass; the owner took the recommended answer for each. **This is a portfolio project for now.** A real-clinic **v2** is planned in a few months and will revisit hosting location, the domain and data protection. Hosting moves to the owner's VPS at `harmonysmiles.aelshafey.com` (Q6). The Render free DB expired; since Stage 0b (2026-12-03) the demo is live on the VPS. Q15–Q20 (2026-12-05) decided the port to C#, route by route (Stage 13), with the recommended answer for each detail.

---

## 1. Owner decisions

| # | Question | Decision (2026-12-02) |
|---|---|---|
| Q1 | A booking with a phone number that already exists but a different name (B4)? | **Same phone + same first name, last name and birth year = the same patient; otherwise a new patient.** Drop `UNIQUE(phone)` (families may share a phone) and add a unique index on the identity columns. Stage 4. |
| Q2 | When does an appointment become NoShow automatically (B5)? | **At the end of the appointment's day, and only `Confirmed` appointments.** A `Pending` one that was never confirmed becomes `Cancelled` at the same point. Stage 5. |
| Q3 | Max active (future, Pending or Confirmed) bookings per phone (S1)? | **2.** Stage 6. |
| Q4 | Admin login (S5)? | **Keep the JWT**, hardened: shorter life (8 h) and a check on each request that the admin still exists. Stage 7. |
| Q5 | Real patients in production? | **None.** Portfolio project for now; the real clinic comes as v2 later. The Render free DB has already expired (only test data was lost). |
| Q6 | Where should the DB (and the API) run? | **The owner's existing OVH VPS** (then described as UrConnection's; since 2026-12-03 it is the owner's server with its own edge on 80/443, shared by independent projects), domain **`harmonysmiles.aelshafey.com`**. About $0 extra, and the data is tiny (≈1.5 MB/year). The VPS is probably not in Europe; that's accepted for the portfolio phase and gets revisited for v2. See [DEPLOYMENT.md §1](DEPLOYMENT.md#1-the-database-problem-decided-q6). Stage 0b. |
| Q7 | Git flow? | `origin` = **`Abdelrahman-Elshafey/HarmonySmiles`** (the owner's account). Branch from `origin/dev`; every PR goes **only into `dev` of the owner's repo**. Push only the stage branch, and ask first. Leave `main` and the collaborator's repo (`upstream`, GiovannaMagistrati) alone until the end of the plan. |
| Q8 | Minimum length of a first or last name (B25)? | **Decided (2026-12-02):** 1 character after trimming (the DB already refuses blank names), in the API and the form. |
| Q9 | Should the end-of-day sweep write audit rows (B26)? | **Decided (2026-12-02):** yes, one system row per changed appointment (`admin_id` NULL, action `appointment.auto-close`), migration 0005. |
| Q10 | Minimum notice between booking and the appointment (B28)? | **Decided (2026-12-02):** 1 hour, one constant used by the slots and the validator. |
| Q11 | A returning patient books with a different email (S12)? | **Decided (2026-12-02):** keep the stored email (an admin edit comes in v2). This reverses Stage 4's "a new email updates the old one". |
| Q12 | The message when a phone has reached its 2 bookings (S19)? | **Decided (2026-12-02):** a neutral "Please call the clinic to book another appointment." |
| Q13 | Endpoints no page uses (D11)? | **Decided (2026-12-02):** keep `GET /admin/audit-log` (an nFADP tool; a page in v2), remove `GET /admin/appointments/:id`. |
| Q14 | Unused and misnamed frontend files (T7)? | **Decided (2026-12-02):** delete `nav-bar.html`, `footer.html` and the 5 unused images now, and rewrite `frontend/README.md`. Renames and image compression wait for the frontend pass (they're the collaborator's files). |
| Q15 | Port the API to C# / ASP.NET Core (Stage 13), and how? | **Decided (2026-12-05):** yes, for the owner's own learning (C#, .NET jobs), **route by route behind the gateway** (option A): the Node API keeps serving until each route has moved, and the original assignment's file gets a note. Safest of the options compared, the best for learning, slower than a one-time switch. |
| Q16 | Where do the migrations live once Node is gone? | **Decided (2026-12-05):** plain `.sql` files (`database/migrations/`), byte-for-byte the current SQL so the stored checksums still match; Node's migrator reads them from 13a on, and a small C# migrator replaces it in 13h. (Not chosen: a Node-only `migrate` image for good, or a psql script.) |
| Q17 | Plain Npgsql, or Dapper on top of it? | **Decided (2026-12-05):** plain Npgsql (`NpgsqlCommand`, reading columns by hand), closest to "raw SQL, no ORM" and the most to learn. (Not chosen: Dapper, which keeps the same SQL but maps rows to records by itself.) |
| Q18 | Validation: FluentValidation or hand-written? | **Decided (2026-12-05):** FluentValidation, the common choice in .NET jobs. The messages and their order match the zod schemas. |
| Q19 | Is the `RateLimit` header part of the contract? | **Decided (2026-12-05):** yes. The per-visitor test reads it, so the C# limiter sends the same header. |
| Q20 | Who writes each sub-stage? | **Decided (2026-12-05):** Claude writes the first route of each kind and explains it, the owner writes the next one of the same kind, and Claude reviews it against `run.sh` and the C# tests. |

## 2. Decisions taken (from UrConnection, adapted)

| Topic | Choice | Why |
|---|---|---|
| Workflow | One stage = one branch from `origin/dev`, one PR into `dev`. Until the end of the plan the server deploys from `dev` (owner, 2026-12-03); after it, `main` = production and releases are a PR `dev` → `main`. | Small, reviewable steps, and production only changes on a release. |
| Docs | Short `CLAUDE.md` pointing to `docs/ARCHITECTURE.md`, `docs/CODE_AUDIT.md` and `docs/MASTER_PLAN.md`. Each stage updates all of them. | One place per kind of information, and docs that describe the code as it is now. |
| Tests | **Vitest + Supertest**. DB tests run against a separate `harmonysmiles_test` database. | Same tools as UrConnection, and fast. |
| Lint / CI | ESLint flat config. GitHub Actions runs `npm ci`, `npm audit`, lint, typecheck, test and build. | A check that runs on every push, not only when someone remembers. |
| Config | `src/config/env.ts` validates `process.env` with zod at startup. | Misconfiguration crashes on deploy with a clear message instead of a 500 later. |
| Migrations | Numbered raw-SQL files in `backend/src/db/migrations/`, a small migrator and a `schema_migrations` table. Never edit a migration that has already run. | The production DB can be upgraded safely and repeatably. |
| DB access | **`pg` with hand-written SQL, no ORM or query builder.** Unlike UrConnection, which uses Kysely. | The original spec requires it, and learning SQL deeply is a project goal. |
| Logging | `pino` + `pino-http`. | Same as UrConnection: JSON logs with request ids. |
| Response shape | Keep `{ success, message, data }`. | The frontend depends on it. UrConnection's `{ error: { code, message } }` can come with the frontend pass. |
| Not adopted | Monorepo with a shared zod package. | The frontend is plain JS without a build step, so it couldn't import the package. |

## 3. Stages

### Stage 0: Docs and conventions (`stage-00-docs`). Fixes T3, R7
- This audit and this plan.
- Rewrite `CLAUDE.md` short: commands, layout, rules, and links to `docs/`. Move the history of past fixes out of it.
- Write `docs/ARCHITECTURE.md` (file map, request flow, API, DB schema, business rules) and `docs/DEPLOYMENT.md` (Render setup, gotchas, seeding, the DB-hosting problem). Delete the root `ARCHITECTURE.md`. Standing rules go in `.agents/rules/general-rules.md`; the original spec stays as written, with a note that `docs/` wins.
- `git rm -r --cached backend/dist`, and add `dist` to `backend/.gitignore`. Render builds it on deploy. Build-guide Parts 01 and 13 updated to match.

### Stage 0b: Move to the VPS (`stage-00b-vps`). Decided in Q6
- A Dockerfile for the API, and **its own** compose stack on the VPS (`~/apps/harmonysmiles`, compose project `harmonysmiles-prod`): API + Postgres + the static frontend, **no published ports**. A **gateway** (Caddy or nginx on plain HTTP :80: `/api/*` → API, the rest → the static frontend, the security headers) joins the external network `edge-harmonysmiles` with the alias `harmonysmiles-gateway`; the server's edge does HTTPS. In the server repo `aelshafey-server`: a site file and the network (its README, "Adding a project"). There are no real patients, so no data needs to move.
- **Its own backups:** a `backup` service (daily `pg_dump`) and an `offsite` service with its own R2 bucket `harmonysmiles-backups` and a key scoped to it, like the other projects on the server. Never added to another project's backup job.
- Names and ports must not clash with the other projects on the server: check `docs/PROJECTS.md` in `aelshafey-server` first (folder, compose project, network, deploy lock, image names, bucket), and add HarmonySmiles there when it goes live.
- A deploy touches only its own stack (no global `docker image prune` or `docker system prune`: the server is shared).
- One domain for site and API (`/api/*` → API), so CORS goes away. `API_BASE_URL` in `frontend/page/config.js` becomes `/api`.
- Domain: `harmonysmiles.aelshafey.com` (Cloudflare DNS, like UrConnection). The Render DB has already expired, so the Render setup is retired by this stage.
- From the fourth audit pass: **B31** (health checks under `/api`), **S21** (CSP and security headers in the gateway), **R17** (memory limits), **R18** (`CORS_ORIGINS` when same-origin), **D13** (DEPLOYMENT rewritten for the VPS).
- From the third audit pass: **S13** (`TRUST_PROXY_HOPS=2`: the server's edge + the gateway, DNS-only; the gateway trusts the edge; verify once with a real sign-in), **S14** (separate DB roles for migrations and the API), **R13** (the seed built into the image, with a password-reset mode).
- Comes after Stage 1, so it ships with tests and CI. **Deferred:** Stages 2–7 went first (the code had to be right before it moves); 0b is the next step towards a live demo.

### Stage 0b review: Deploy and backup safety (`stage-00b-review`). Fixes B32, S27, S28, R19–R25, D14
A code review of the live stack (fifth audit pass). Before Stage 11, because it protects the live server. In this order:
1. **Deploy safety:** R22 (a backup before every deploy, or the deploy stops), R19 (`migrate` runs before `api` is replaced), R20 (a failed deploy goes back to the old checkout and image by itself), R21 (the migrator accepts a database that is ahead, so a rollback can cross a migration; "expand, then contract" written down), R23 (`stop_grace_period`). Tried on the local stack with a migration that fails on purpose, then a rollback across a migration.
2. **Off-site backups:** R24 (retention keeps the newest dumps), R25 (start check), S27 (R2 bucket lock: the owner, in Cloudflare).
3. **Gateway:** S28 (headers on the 404 page, checked with `curl -I` first, then in CI).
4. **Code:** B32 (JSON fallback in login and booking), D14 (`src/test/testDb.ts`).

R26 (a dead-man's switch for backups) followed on `stage-00b-backup-alert`, once the owner had the healthchecks.io check.

### Stage 1: Safety net (`stage-01-tooling`). Fixes T1, T2, T4, S2, D7
- `npm audit fix`. ESLint, a `typecheck` script, Vitest + Supertest.
- `backend/docker-compose.yml` with Postgres on 5434 (5433 is UrConnection's), plus `db:up` and a test DB. (Moved to 5435 on 2026-12-03: 5434 belongs to another project.)
- First tests: one per public and admin route, including tests that **fail today** for B1, B2 and B3. They pass once Stage 4 is done.
- `.github/workflows/ci.yml`.

### Stage 2: Config and reliability (`stage-02-config`). Fixes R1, R2, R4, R5, R6, B14, S9
- `src/config/env.ts` (zod) as the only place that reads `process.env`. `.env` is loaded with Node's `process.loadEnvFile`, so `dotenv` is removed.
- Pool errors are logged instead of exiting. Graceful shutdown on `SIGTERM`. `/health/db`.
- pino logging. A JSON 404 handler, and body-parser errors keep their status.

### Stage 3: Migrations (`stage-03-migrations`). Fixes R3, B15, B16, and B1 in the DB
- Migrator plus `npm run db:migrate`. `0001_initial` = today's `schema.sql`. (There's no production DB any more, Render's expired, so nothing needs to be marked as already applied.)
- `0002_constraints`: `NOT NULL` on status and timestamps, `CHECK` constraints (appointment time on the 30-min grid inside opening hours, birth-year range, phone format), and an `updated_at` trigger. Check production data first, because a `CHECK` fails if existing rows break it.

### Stage 4: Booking correctness (`stage-04-booking`). Fixes B1, B2, B3, B4 (Q1), B8, B9, B11, B13, S7, D1, D6
- One date helper, and time must be a real slot. Zod limits match the columns. Phone normalization. Patient identity per Q1.
- Clearer 409 message, and a trimmed booking response.

### Stage 5: Admin workflow rules (`stage-05-admin-rules`). Fixes B5 (Q2), B6, B7, B10, B12
- An allowed-transitions table enforced inside the SQL `UPDATE`. NoShow timing per Q2.
- Patient profile split by date and time. Patients ordered by id.

### Stage 6: Abuse protection (`stage-06-limits`). Fixes S1 (Q3), S3, S8
- Rate limits (login strict, booking moderate) with `trust proxy`. Per-phone cap on active bookings.
- CORS allowlist from env, and `helmet`.

### Stage 7: Admin auth (`stage-07-auth`). Fixes S5 (Q4)
- JWT valid for 8 h instead of 1 day; the auth middleware checks on every request that the admin still exists. The payload is validated, not cast.

### Stage 7b: QA review fixes (`stage-07b-review`). Fixes B17–B20, S11, R8–R10, T5
- A full review after Stage 7 (bugs, and docs that disagree with the code). Not in the original plan.

### Stage 8: Production data (`stage-08-data`). Fixes S6 partly (Q5)
- **Owner's scope (2026-12-02): the admin audit log and the patient export.** Patient deletion, verified TLS (S4), backups and EU hosting wait for v2, the real clinic; backups also need Stage 0b.
- `admin_audit_log` (migration 0004): who, what, which appointment/patient, from/to status, when. Append-only (trigger). Written in the same statement as the change.
- `GET /admin/patients/:id/export` (logged) and an Export button on the patient profile; `GET /admin/audit-log` to read the log.

### Stage 9 (optional): Code shape (`stage-09-code-shape`). Fixes D2, D3, D4, D5, S10
- Derived types, typed controller input, no try/catch boilerplate, a smaller appointment service, escaped `ILIKE` searches.
- **Owner's choices (2026-12-02):** split the appointment service but keep the folders (no `modules/` layout), and `handle(schema, controller)` instead of `validate()`.

### Stage 10: Third-pass review fixes (`stage-10-review`). Fixes B21–B28, S12, S15–S19, R11, R12, D8–D11, T6–T8
Like Stage 7b, it also touches the admin and booking scripts where a fix needs it (B24, B25, S17, D10). Every behavior change gets a test first. In this order:
1. **The two verified bugs:** B21 (MRN truncation after patient 9999) and B22 (ids out of range → 500). Small, and B21 is the one that breaks bookings.
2. **Hardening that needs no decision:** B23 (export runs the sweep), B27 (400 only for client-input constraints), S15 (no queries or `detail` in logs), S16 (`no-store`), S17 (profile id checked), S18 (`NODE_ENV` fails closed), R11 (DB timeouts), R12 (Node version pinned).
3. **After Q8–Q13:** B25 (name length), B26 (sweep audit rows, migration 0005), B28 (minimum notice), S12 (email kept), S19 (neutral cap message), D11 (endpoints).
4. **B24:** appointment notes shown in the admin pages.
5. **Clean-up:** D8, D9, D10, T6, T7 (Q14), T8.

Not in this stage: S13, S14 and R13 go to **Stage 0b** (they're about the VPS setup). B29 (holidays and closures), R14, R15, R16 and S20 wait for **v2**.

### Stage 11: Fourth-pass clean-up (`stage-11-hygiene`). Fixes S24, D12, T10, T12
Small, after Stage 0b. S24 (login input limits, with a test), D12 (comments without audit IDs), T10 (Dependabot, actions pinned to commit hashes), T12 (shorter progress rows, a decision on the build guide).

Other fourth-pass items: **B30, S22, S23** go to the **frontend pass** with the collaborator (their files), together with the rest of T7. **T9, T11** are the owner's (GitHub settings, a license). **S25, S26** wait for **v2**. T13 is a won't-fix for history, and a rule for future stages.

### Stage 12: Black-box API tests (`stage-12-api-tests`). Fixes T14
Tests that use the API only the way the browser does: plain HTTP to a running server, never importing its code. Planned 2026-12-04, about 1–2 days. **Tests only:** no change to the backend, frontend, database or deploy.
- **Where:** a top-level `api-tests/` folder with its own `package.json` (TypeScript, Vitest, `fetch`), outside `backend/` so it outlives any backend. The server's address comes from one setting (`API_TEST_URL`), e.g. the local production stack.
- **What:** the contract the frontend depends on, endpoint by endpoint: status codes, the `{ success, message, data }` shape, the messages the pages show. Booking (201, the 409 on a taken slot, validation 400s, the 2-booking cap), slots, login (success, 401, the S24 limits), admin auth (401 without a token), status changes and their 409s, patients, export, audit log, the JSON 404, and through the gateway: the security headers on pages and 404s, the empty 502 the pages must survive.
- **The hard part, time:** the server's clock can't be frozen from outside (the white-box tests use `setNow`), so tests book real dates: the next weekday with free slots, past the 1-hour notice, never a weekend. What needs a finished day (the sweep, complete, no-show, past history) comes from fixtures written into the database.
- **Data:** `run.sh` owns a throwaway stack (project `harmonysmiles-apitest`, empty database, removed after every run). Arrange through the database, act and check through HTTP: `fixtures.sql` (psql) adds the test admin and past appointments; each test makes its own patients (unique phones), so the order doesn't matter.
- **The contract:** one strict zod schema per answer (`contract.ts`, unknown fields rejected), checked on every answer: the written-down contract a C# port must meet. An OpenAPI spec would also document it, but it's a bigger job, left for the Stage 13 decision.
- **Negative controls:** three deliberate breaks, each turning the right tests red: the Caddyfile from before S28, `TRUST_PROXY_HOPS=1`, one answer changed by hand.
- **CI:** one step in the `stack` job, after the smoke test.
- **Why now:** it tests the real chain (gateway → API → database), which today's tests don't; it would have caught S28 and B32. And it's step 2 of Stage 13: a C# backend is done when it passes the same tests.

### Stage 13: the API in C# / ASP.NET Core, route by route (`stage-13a-…` to `stage-13h-…`). Decided (Q15)
**Why:** the owner's own goal (learning C#, .NET jobs). It adds nothing for patients: the Node API works, is tested and is live. It goes against the original assignment ("Node.js, Express, raw SQL through Node"), so 13a adds a note to `.agents/workflows/harmonysmiles.md`, as for the other places where `docs/` wins. **Raw SQL, no ORM, stays** (Npgsql with the same statements).
**How (option A):** a second API, `backend-dotnet/` (.NET 10 LTS), runs next to the Node API on the same database, and the gateway sends each moved route to it. One route group per sub-stage, one branch and PR each, each deployed and checked live before the next. Both can serve at once because the data, the sessions (same JWT secret and payload) and the sweep's locks are shared through Postgres. A rollback is a deploy of the previous commit, which puts the route back on Node. The routing, the traps (tokens that Node accepts, snake_case and `Z` timestamps, strict input with the same messages, rate limits and proxy hops, time-zone data in the image) and the tests per step are in **[DOTNET_PORT.md](DOTNET_PORT.md)**.
**What stays:** the database and its migrations, the business rules and the audit findings behind them, the frontend, the gateway, backups and `deploy.sh` (extended for two images), and the black-box suite, which is the finish line: `run.sh` green on the mixed stack in every PR, and with every route on C# at the end.
1. **13a groundwork** (`stage-13a-dotnet-groundwork`, 3–5 days): the project, settings, logging, error handler, health checks, Dockerfile; `api-dotnet` in compose and the gateway sending `/api/health` to it; `deploy.sh` and its rollback for two images; a `dotnet` CI job; the migrations as `.sql` files (Q16); the assignment note. Negative control: a route sent to the wrong backend turns its tests red.
2. **13b slots** (`stage-13b-dotnet-slots`, 2–3 days): `GET /api/available-slots`: clinic time with `TimeProvider`, slot generation, validation, the first rate limit.
3. **13c booking** (`stage-13c-dotnet-booking`, 4–6 days): `POST /api/appointments`: the transaction, advisory lock, patient upsert, the cap, database errors mapped to 400/409/503.
4. **13d login** (`stage-13d-dotnet-login`, 2–3 days): `POST /api/admin/login`: bcrypt, tokens Node accepts (`adminId` a number), the failures-only limit. The admin routes still on Node prove the tokens work across both.
5. **13e admin reads** (`stage-13e-dotnet-admin-reads`, 3–5 days): the appointment list, patients, profile and audit log: the auth check, the sweep, dynamic `WHERE`, escaped `ILIKE`.
6. **13f admin writes** (`stage-13f-dotnet-admin-writes`, 3–5 days): status changes (the transition table inside one `UPDATE`), delete, export, each with its audit row.
7. **13g cutover** (`stage-13g-dotnet-cutover`, 1 day): every other `/api/*` (the JSON 404) goes to C#. Node stays deployed, unused, for one release as a rollback target.
8. **13h remove Node** (`stage-13h-remove-node`, 3–5 days): the migrator, the app role's grants and the seed in C#; `backend/` deleted; ARCHITECTURE, DEPLOYMENT, CLAUDE.md and the build guide rewritten for .NET.

**Size:** 5–9 weeks part-time while learning C# (option A is about 1.5× a one-time switch, for running two backends). **Done when** every `/api/*` route has served from C# in production for a week with `run.sh` green, and `backend/` is gone.

## 4. Ground rules for every stage
1. `git fetch origin`, then branch `stage-XX-name` from `origin/dev`. Keep the PR small. Merge only when lint, typecheck, test and build pass (from Stage 1 on).
2. **No secrets in git.** Commit `backend/.env.example` and never `.env`.
3. Commits are authored as **A.Elshafey**, with no AI attribution lines (same as UrConnection).
4. **Docs checklist, every stage, before its commit:**
   - [ ] **MASTER_PLAN.md**: tick the stage and add a short note on what changed from the plan
   - [ ] **CODE_AUDIT.md**: mark the fixed items `[x]` / `[~]`
   - [ ] **ARCHITECTURE.md**: file map (from `git ls-files`), flow, schema
   - [ ] **CLAUDE.md**: commands or conventions, if they changed

## Progress

One or two lines per stage: the details are in the commits, CODE_AUDIT (by ID) and the build guide (by part).

| Stage | Status | What changed |
|---|---|---|
| 0 Docs and conventions | done (2026-12-02), `stage-00-docs` | This audit and plan, CLAUDE.md, ARCHITECTURE, DEPLOYMENT, `.agents/rules/`; `dist/` untracked. |
| 0b Move to the VPS | live (2026-12-03), `stage-00b-vps` | Dockerfile, `compose.prod.yml` behind the server's edge, gateway with CSP, backups to R2, `deploy.sh`, CI `stack` job (B31, S13, S14, S21, R13, R17, R18, D13). Part 25. |
| 0b review | done (2026-12-04), `stage-00b-review` | Safe deploys: backup always, migrate first, undo on failure, rollback across migrations; off-site retention; 404 headers (B32, S28, R19–R25, D14). Part 26. |
| 0b backup alert | done (2026-12-04), `stage-00b-backup-alert` | healthchecks.io ping after every dump (R26); R2 bucket lock set and checked by the owner (S27). |
| 1 Safety net | done (2026-12-02), `stage-01-tooling` | ESLint, Vitest + Supertest, typecheck, Docker test DB, CI; known bugs as `it.fails` (T1, T2, T4, S2, D7). Part 14. |
| 2 Config and reliability | done (2026-12-02), `stage-02-config` | `env.ts` validated with zod, pino logs with request ids, `/health/db`, graceful shutdown (R1, R2, R4–R6, B14, S9). Part 15. |
| 3 Migrations | done (2026-12-02), `stage-03-migrations` | Own migrator: ordered list, advisory lock, a transaction each, checksums; DB constraints (R3, B15, B16). Part 16. |
| 4 Booking correctness | done (2026-12-02), `stage-04-booking` | Real dates and slots only, normalized phones, patient identity, column-sized limits (B1–B4, B8, B9, B11, B13, S7, D1, D6). Part 17. |
| 5 Admin workflow rules | done (2026-12-02), `stage-05-admin-rules` | `STATUS_TRANSITIONS` inside one `UPDATE`, end-of-day sweep (B5–B7, B10, B12). Part 18. |
| 6 Abuse protection | done (2026-12-02), `stage-06-limits` | Per-IP limits, 2 upcoming bookings per phone with an advisory lock, CORS, helmet (S1, S3, S8). Part 19. |
| 7 Admin auth | done (2026-12-02), `stage-07-auth` | 8 h tokens, admin checked in the DB on every request, zod-parsed payload (S5 partly). Part 20. |
| 7b QA review fixes | done (2026-12-02), `stage-07b-review` | Sweep before status changes, `withTransaction` error handling, real client IP in logs (B17–B20, S11, R8–R10, T5). Part 21. |
| 8 Production data | done (2026-12-02), `stage-08-data` | Append-only audit log written in the same statement, patient export (S6 partly). Part 22. |
| 9 Code shape | done (2026-12-02), `stage-09-code-shape` | `handle(schema, controller)`, types derived from schemas, services split, `LIKE` escaping (D2–D5, S10). Part 23. |
| 10 Third-pass review fixes | done (2026-12-03), `stage-10-review` | MRN past 9999, id range, sweep audit rows, DB timeouts, logs without patient data (B21–B28, S12, S15–S19, R11, R12, D8–D11, T6–T8). Part 24. |
| 11 Fourth-pass clean-up | done (2026-12-04), `stage-11-hygiene` | Login limits, no audit IDs in comments, pinned actions + Dependabot, build guide kept as history, shorter rows; backup/offsite stop at once (S24, D12, T10, T12). |
| 12 Black-box API tests | done (2026-12-04), `stage-12-api-tests` | 45 HTTP-only tests in `api-tests/` on a throwaway stack `run.sh` owns: SQL fixtures for the past, a strict answer contract, DB and API outages; three negative controls (T14). Part 27. |
| 13 API in C# / ASP.NET Core | planned (2026-12-05), Q15 | Route by route behind the gateway, sub-stages 13a–13h; details in DOTNET_PORT.md. Q16–Q20 decided. |
