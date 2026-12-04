# Master Plan — HarmonySmiles backend + database

**Goal:** bring the backend and database to the standard of the UrConnection project, which means tests, CI, migrations, validated config and one branch per stage, and fix everything in [CODE_AUDIT.md](CODE_AUDIT.md) along the way.
**Scope:** `backend/` and the database. The frontend stays as it is until a later pass, so every stage below keeps the current API responses (`{ success, message, data }`) and routes working for the existing pages.
**How to use this file:** do the stages **in order**, with **one branch and one PR per stage** (`stage-01-tooling`, …). Each stage ends in something you can run and see working. When a stage is done, tick it in the [progress table](#progress) and note anything surprising.

**Status (2026-12-02):** the owner has answered Q1–Q7. Q8–Q14 come from the third audit pass; the owner took the recommended answer for each. **This is a portfolio project for now.** A real-clinic **v2** is planned in a few months and will revisit hosting location, the domain and data protection. Hosting moves to the owner's VPS at `harmonysmiles.aelshafey.com` (Q6). The Render free DB expired; since Stage 0b (2026-12-03) the demo is live on the VPS.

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
| Q7 | Git flow? | `origin` = **`Abdelrahman-Elshafey/HarmonySmiles`** (the owner's account, renamed from BoudiHamed). Branch from `origin/dev`; every PR goes **only into `dev` of the owner's repo**. Push only the stage branch, and ask first. Leave `main` and the collaborator's repo (`upstream`, GiovannaMagistrati) alone until the end of the plan. |
| Q8 | Minimum length of a first or last name (B25)? | **Decided (2026-12-02):** 1 character after trimming (the DB already refuses blank names), in the API and the form. |
| Q9 | Should the end-of-day sweep write audit rows (B26)? | **Decided (2026-12-02):** yes, one system row per changed appointment (`admin_id` NULL, action `appointment.auto-close`), migration 0005. |
| Q10 | Minimum notice between booking and the appointment (B28)? | **Decided (2026-12-02):** 1 hour, one constant used by the slots and the validator. |
| Q11 | A returning patient books with a different email (S12)? | **Decided (2026-12-02):** keep the stored email (an admin edit comes in v2). This reverses Stage 4's "a new email updates the old one". |
| Q12 | The message when a phone has reached its 2 bookings (S19)? | **Decided (2026-12-02):** a neutral "Please call the clinic to book another appointment." |
| Q13 | Endpoints no page uses (D11)? | **Decided (2026-12-02):** keep `GET /admin/audit-log` (an nFADP tool; a page in v2), remove `GET /admin/appointments/:id`. |
| Q14 | Unused and misnamed frontend files (T7)? | **Decided (2026-12-02):** delete `nav-bar.html`, `footer.html` and the 5 unused images now, and rewrite `frontend/README.md`. Renames and image compression wait for the frontend pass (they're the collaborator's files). |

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

### Possible later stage: the API in C# / ASP.NET Core (`stage-12-dotnet`). Not decided
Recorded 2026-12-04 at the owner's request, as an option, not a plan. **The reason to do it would be the owner's own goal** (learning C#, .NET jobs): it adds nothing for patients, and the Node API works, is tested and is live. **It goes against the original assignment** (`.agents/workflows/harmonysmiles.md`: "Backend: Node.js, Typescript, Express.js", "raw PostgreSQL queries through Node.js"), so the owner decides that first; if it happens, the assignment's file gets a note, like the other places where `docs/` wins.
- **A port, not a rewrite from scratch.** The expensive part is language-independent and stays: the database (the migrations are SQL, constraints, triggers, audit log, app role), the business rules and the ≈100 audit findings behind them (ARCHITECTURE, CODE_AUDIT, the tests), the frontend (same JSON: `{ success, message, data }`, snake_case), and the whole deploy (gateway, backups, off-site, `deploy.sh`, CI; only the API's Dockerfile changes). What's rewritten is ≈2,300 lines of app code and ≈1,800 of tests.
- **Mapping:** Express → minimal APIs; zod → FluentValidation; `pg` → Npgsql with the **same SQL** (still no ORM); JWT → JwtBearer; bcrypt → BCrypt.Net (existing hashes keep working); express-rate-limit → the built-in rate limiter; pino → Serilog / `ILogger`; Vitest → xUnit against the same Docker Postgres.
- **Known traps:** `appointment_date` stays a date (`DateOnly`), never a timestamp; clinic time through `TimeZoneInfo` `Europe/Zurich`; Postgres errors mapped by SQLSTATE (`PostgresException.SqlState`) to the same 400/409/503; the same status codes and messages the frontend shows; the same rate-limit and proxy-hop rules.
- **Order, so the site is never without a working API:** (1) finish Stage 11; (2) black-box API tests (plain HTTP against a running server, any language), passing on the Node API first; (3) `backend-dotnet/` until it passes them, plus its own unit tests; (4) the gateway sends `/api/*` to it on the local stack, then on the server (a rollback = pointing back); (5) delete `backend/`.
- **Size (an estimate):** about 1–2 weeks for someone who knows C#, about 3–6 weeks part-time while learning it.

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

| Stage | Status | Notes |
|---|---|---|
| 0 Docs and conventions | done (2026-12-02), on `stage-00-docs` | Audit, plan, CLAUDE.md, docs/ARCHITECTURE.md, docs/DEPLOYMENT.md, `.agents/rules/`; `dist/` untracked. Dropped Kysely from the plan (the spec says no ORM). |
| 0b Move to the VPS | live (2026-12-03): built on `stage-00b-vps`, first deploy `4bcbe17` from `dev` | `backend/Dockerfile` (two stages, user `node`, `HEALTHCHECK`), root `compose.prod.yml` (`harmonysmiles-prod`: gateway, api, migrate, postgres, backup, offsite, local-edge; no published ports; `edge-harmonysmiles` + alias `harmonysmiles-gateway`), `docker/` (gateway Caddyfile, local-edge, backup + offsite to R2 `harmonysmiles-backups`), `.env.prod.example`, `scripts/deploy.sh` (by hand on the server, builds there; GHCR + Actions CD left for later). B31: `/api/health(/db)`. S21: CSP + headers in the gateway, every page checked in a browser with a negative control. S13: 2 hops, tested with a forged header and through the local stack (live check left). S14: `harmonysmiles_app` granted by `migrate.ts` (`db/appRole.ts`), tested by connecting as it. R13: seed in `src/db/` with `--reset-password`. R17: `mem_limit` from `docker stats`. R18 (decided here, owner to confirm): `CORS_ORIGINS` optional, none in production. D13: DEPLOYMENT rewritten. `config.js` → `/api`. CI job `stack` (shellcheck, caddy validate, the stack up + smoke test). `.gitattributes` keeps scripts LF. Verified locally: booking, confirm, audit row, seed and reset in the container, a restored backup. 89 fast + 82 DB tests. Build-guide Part 25. On the server: DNS, edge site + network, R2 bucket, first deploy, live HTTPS/HSTS/CSP and `/api/health/db` checked from outside. After the first deploy: `deploy.sh` copies its pre-deploy dump to R2 at once, and DEPLOYMENT records the `.env.prod` and certificate traps it hit. |
| 0b review | done (2026-12-04), on `stage-00b-review` | Fifth audit pass (code review of the live stack). `deploy.sh`: backup whenever a database exists (R22), `migrate` before the API is replaced (R19), a `trap` that goes back to the old release on any failure (R20). Migrator accepts a database that is only ahead, rule "expand, then contract" (R21). `stop_grace_period` (R23). Off-site: newest 10 dumps always kept (R24), full start check (R25), bucket lock documented (S27: owner sets it). 404 security headers + CI check (S28). `readApiJson()` (B32), `src/test/testDb.ts` (D14). Tried on the local stack with releases that add a migration, fail one, and crash the API, then a rollback across a migration. 89 fast + 85 DB tests. Build-guide Part 26. Deployed (`7b7e4f9`, 2026-12-04): every new step ran; the 404 headers checked live. |
| 0b backup alert | done (2026-12-04), on `stage-00b-backup-alert` | R26 (the owner chose "now"): `backup.sh` pings a healthchecks.io check (`BACKUP_PING_URL`) after each good dump and `/fail` after a failed one, so a failed or missing backup emails the owner. S27 done by the owner: the R2 bucket lock refuses deletes (checked from the server). |
| 1 Safety net | done (2026-12-02), on `stage-01-tooling` | `npm audit fix` (zod 4.6.7, body-parser, qs, proxy-addr: 0 vulnerabilities). ESLint 10, Vitest 5 + Supertest, `typecheck` / `test` / `test:db` / `db:*` scripts, `tsconfig.build.json` (tests stay out of `dist/`; declaration files dropped, nothing used them), Docker Postgres on **5434**, CI workflow. 29 fast + 16 DB tests; the known bugs are `it.fails` tests (B1–B4, B6, B14), and they flip when fixed. Tests freeze clinic time and pass in UTC, Los Angeles and Tokyo time zones. npm 11 skips install scripts: bcrypt (prebuilt binaries) and esbuild work anyway. New build-guide Part 14. |
| 2 Config and reliability | done (2026-12-02), on `stage-02-config` | `config/env.ts` validates every var at startup and lists every problem (JWT_SECRET ≥ 32 characters; dotenv removed in favor of `process.loadEnvFile`). pino + pino-http: one line per request with an `X-Request-Id`, trimmed serializers (no headers or tokens), pretty in dev, silent in tests, health checks not logged. Pool errors are logged instead of exiting. `/health/db` (503 when the DB is down). `createShutdown()` with a 10 s forced exit; its test caught the timer not being cancelled after a clean exit. JSON 404 + body-parser 4xx kept (B14). `seed.ts`: admin password 12+ characters and at most 72 bytes. 42 fast + 17 DB tests. Build-guide Part 15. |
| 3 Migrations | done (2026-12-02), on `stage-03-migrations` | Our own ~60-line migrator in raw SQL (no Kysely: the spec says no ORM): `.ts` migrations in an explicit ordered list (so they build into `dist/`), advisory lock, one transaction each, **sha256 checksums** that refuse edited or deleted migrations. `0001_initial` = the old schema.sql (deleted), `0002_constraints` = NOT NULLs, `updated_at` trigger, slot/phone/birth-year/name/email CHECKs. `db:migrate` / `db:reset` (refuses in production) / `node dist/db/migrate.js`. Postgres "rejected value" errors (23514, 22001, 22007, 22008) are now a 400, so B1–B3 can no longer cause a 500 or bad data; the API-side fixes stay in Stage 4. Booking with `email: ''` stores NULL. 45 fast + 28 DB tests. Build-guide Part 16. |
| 4 Booking correctness | done (2026-12-02), on `stage-04-booking` | One date helper `parseISODate()` (round-trip check, so 31 February is rejected) used by both validators, the slots and the time checks. The booking accepts only the times in `CLINIC_SLOT_TIMES`, the same list the slots come from. Zod limits match the columns (visit reason 255, email 100), and the form's `maxlength`s too. Phones are normalized to `+digits` (`00` → `+`, spaces, dashes and `(0)` removed); a number without a country code is rejected. Migration `0003_patient_identity`: `UNIQUE(phone)` dropped, `unique_patient_identity` on (phone, lower(first), lower(last), birth_year), phone CHECK requires the `+` (old rows converted). One `INSERT … ON CONFLICT … DO UPDATE` finds or creates the patient (a new email updates the old one, an empty one keeps it). MRN year = clinic year. Birth-year limit checked per request. 409 says "pick another slot"; the booking returns only date, time and status. 58 fast + 35 DB tests (only B6 is still `it.fails`). Build-guide Part 17. |
| 5 Admin workflow rules | done (2026-12-02), on `stage-05-admin-rules` | `STATUS_TRANSITIONS`: one table of allowed status changes (confirm from Pending while the day lasts; cancel from Pending/Confirmed; complete and no-show once started, and from each other to fix a wrong click; Cancelled is final). `changeAppointmentStatus()` puts the rules in the `UPDATE`'s `WHERE` (one statement, no race) and only reads the row afterwards to tell 404 from 409. The lazy sweep (`closeFinishedDays`) now runs only for finished days: Confirmed → NoShow, Pending → Cancelled (Q2). Patient profile split by date and time; patients ordered by id. The dashboard's Complete/No Show options are disabled for Cancelled, like the API. The confirm-time `unique_active_appointment` catch was removed: Pending → Confirmed stays inside the index, so it can't collide. 58 fast + 43 DB tests, no `it.fails` left. Build-guide Part 18. |
| 6 Abuse protection | done (2026-12-02), on `stage-06-limits` | `express-rate-limit` per IP through `limitRequests()` (429 in the usual shape, `RateLimit` header): login 10 failures / 15 min, booking 10 / hour, slots 120 / 15 min. `TRUST_PROXY_HOPS` (0 locally, 1 behind Caddy) so `req.ip` is the real client. Q3: at most 2 upcoming bookings per phone (whole family), made race-safe with `pg_advisory_xact_lock(1, hashtext(phone))`; its test holds the lock and proves a second booking waits. `CORS_ORIGINS` allowlist (required in production; empty = any origin locally), `helmet` (HSTS left to Caddy). `createApp()` factory with routers as factories, so each test gets fresh rate-limit counters. 67 fast + 47 DB tests. Build-guide Part 19. |
| 7 Admin auth | done (2026-12-02), on `stage-07-auth` | Token life 8 h (`TOKEN_LIFETIME`). `authMiddleware` is async: after the signature check it looks the admin up by id (`findAdminByIdService`), so a deleted admin's token is refused at once; a DB error stays a 500, not a fake 401; `req.admin` comes from the DB row. `verifyToken` parses the payload with zod instead of `as jwtPayload`. Not done (v2): a password change doesn't end existing sessions, and the token stays in `localStorage`. The two fast tests that used a token moved to the DB suite (`createTestAdmin()`). 65 fast + 51 DB tests. Build-guide Part 20. |
| 7b QA review fixes | done (2026-12-02), on `stage-07b-review` | B18: status changes run the end-of-day sweep first (a PATCH answered 200 or 409 depending on an earlier read). R9: `withTransaction` keeps the real error when `ROLLBACK` fails and destroys the dead client. R10: R9's test failed in CI (Linux only) and exposed a crash: a connection dropping mid-transaction emitted an unheard `'error'` and killed the process; `withTransaction` now listens while it holds the client (verified on Linux in a `node:24` container). R8: request logs show `req.ip`, not the proxy's address (`createApp({ logger })` lets a test read the lines). S11: admin responses name their columns. Frontend: the date window in clinic time instead of `toISOString()` (B17: the last bookable day couldn't be picked), the phone normalized like the API (B19), expired tokens dropped (B20). T5: stale docs. Stage 7's doc commit (`487cd61`) missed PR #13 and is cherry-picked here. 66 fast + 55 DB tests. Build-guide Part 21. |
| 8 Production data | done (2026-12-02), on `stage-08-data` | Scope chosen by the owner: audit log + export (deletion, S4, backups, EU hosting → v2). Migration `0004_admin_audit_log`: no foreign keys (the log outlives what it mentions), username copied, `check_audit_action` + `check_audit_target`, an append-only trigger (`UPDATE`/`DELETE` raise `P0001`; `TRUNCATE` still works for tests). Status changes and deletes write their log row in **one statement** (data-modifying CTE: `previous` with `FOR UPDATE` for the from-status, `updated`, `logged`), so a change can't happen without its record and a refused one logs nothing. Export: one transaction (patient as stored with `birth_year`, every appointment, the log row; `exported_at` = the log row's time). `GET /admin/audit-log` (newest first, `patient_id`/`appointment_id` filters, `limit` ≤ 500). `APPOINTMENT_FIELDS` moved to `constants/`. Frontend: Export data button (downloads JSON). 66 fast + 65 DB tests. Build-guide Part 22. |
| 9 Code shape | done (2026-12-02), on `stage-09-code-shape` | `handle(schema, fn)` + `Handler<typeof schema>` replace `validate()`: controllers get the parsed input as an argument, with no casts and no try/catch; a wrong schema/controller pairing doesn't compile (checked). It caught real drift: the hand-written `CreateAppointmentDTO` (`email?: string`) didn't match the schema's output, so it's now derived from the schema. The four status controllers come from one `statusAction()` factory. `appointment.service.ts` split into `booking.service.ts` and `appointmentAdmin.service.ts` (`git mv` keeps the history). `AppointmentStatus`/`DateRangePreset` derived from their lists; unused DTOs deleted. S10: `containsPattern()` escapes `%`, `_` and `\` (test first: `%` used to return every patient). 71 fast + 66 DB tests. Build-guide Part 23. |
| 10 Third-pass review fixes | done (2026-12-03), on `stage-10-review` | A third audit pass after Stage 9 found B21–B29, S12–S20, R11–R16, D8–D11 and T6–T8; B21 and B22 were reproduced on Postgres first. Fixed in the planned order, with the owner's Q8–Q14. B21: MRN padded to at least 4 digits (`lpad` cut ids ≥ 10000, so bookings would have failed). B22: `dbId()`. Migration `0005_audit_system_rows`: nullable actor only for `appointment.auto-close` (`check_audit_actor`); the sweep is one CTE with `FOR UPDATE`, so two dashboards at once log each change once (tested with `Promise.all`). R11: pool timeouts, a timeout is a 503 (`migrate.ts` opts out). B27: 400 only for `CLIENT_INPUT_CHECKS`. S15–S19, R12, B23–B25, B28 (1 h notice, one `isTooLateToBook()`), S12 (no-op `DO UPDATE`, not `DO NOTHING`, which returns no id). D11: `GET /admin/appointments/:id` removed. Frontend: notes shown, `config.js`, shared helpers, profile id checked, unused files deleted (T7 partly: renames wait for the frontend pass). Docs: folder-level file map, "Since Part NN" notes. 81 fast + 74 DB tests. Build-guide Part 24. |
| 11 Fourth-pass clean-up | planned (2026-12-03) | A fourth review (2026-12-03) found B30–B31, S21–S26, R17–R18, D12–D13 and T9–T13; no critical or high security finding. Stage 0b takes B31, S21, R17, R18, D13; Stage 11 takes S24, D12, T10, T12; the rest go to the frontend pass, the owner or v2 (see Stage 11). |
| 12 API in C# / ASP.NET Core | an option, not decided (2026-12-04) | Recorded at the owner's request: a port that keeps the database, rules, frontend and deploy; against the original assignment (Node.js), so the owner decides first. See the stage above. |
