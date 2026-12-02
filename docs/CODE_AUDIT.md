# Code Audit — HarmonySmiles (backend + database)

> First pass: 2026-12-02, commit `6b120bb` (branch `dev`). Stage 0 notes: R7 and T3 fixed on `stage-00-docs`. Stage 1: S2, D7, T1, T2, T4 fixed on `stage-01-tooling`. Open bugs B1–B4, B6 and B14 now have `it.fails` tests that describe the correct behavior. Stage 2: R1, R2, R4, R5, R6, B14, S9 fixed on `stage-02-config` (B14's test turned into a normal one). Stage 3: R3, B15, B16 fixed; B1, B2, B3 partly (the DB now rejects them with a 400) on `stage-03-migrations`. Stage 4: B1, B2, B3, B4 (Q1), B8, B9, B11, B13, S7, D1, D6 fixed on `stage-04-booking`; the B1–B4 `it.fails` tests are now normal tests. Stage 5: B5 (Q2), B6, B7, B10, B12 fixed on `stage-05-admin-rules`; no `it.fails` tests remain. Scope: `backend/` and `database/` only. The frontend gets its own pass later.
> Each item has an ID so plans and commits can reference it ("fixes B2"). [MASTER_PLAN.md](MASTER_PLAN.md) assigns every item to a stage.
> Status: `[ ]` open · `[~]` partly done (see note) · `[x]` done · `[—]` won't fix (owner decision). Update this file when you fix something.
> Severity: **H** = user-visible bug or security/data risk · **M** = wrong behavior in edge cases or a rule violation · **L** = cleanliness.
> Sections: **B** bugs/correctness · **S** security & privacy · **R** reliability & operations · **D** duplication & dead code · **T** tooling, tests & docs.
> "Verified" = reproduced, not just read. Everything else was found by reading the code.

## B — Bugs / correctness

| ID | Sev | Status | Where | Problem | Suggested fix |
|---|---|---|---|---|---|
| B1 | H | [x] | `appointment.validator.ts` `appointment_time` | Any `HH:MM:SS` is accepted: `03:17:00`, `23:59:59`, `10:15:00`. The API never checks that the time is a real slot (10:00–17:30, every 30 min). A `10:15` booking overlaps the `10:00` and `10:30` patients, and the unique index doesn't catch it because it only compares exact times. | Accept only times that `generateSlots.ts` produces (export the slot list), and add a DB `CHECK` as the backstop. |
| B2 | H | [x] | `appointment.validator.ts`, `general.validator.ts` | **Verified.** Impossible dates such as `2026-02-31` pass validation: JS `Date` silently rolls them over to 3 March. Postgres then rejects the value, and the patient gets `500 Internal server error`. | One `parseISODate()` helper that rejects a date unless it round-trips (year, month and day unchanged). Use it everywhere (see D1). |
| B3 | H | [x] | validator vs `schema.sql` | Length limits disagree: `visit_reason` allows 500 chars but the column is `VARCHAR(255)`, and `email` has no max but the column is `VARCHAR(100)`. A 300-char visit reason passes validation, then Postgres throws "value too long", which becomes a 500 and the booking is lost. | Make the zod limits match the columns. Map Postgres `22001`/`22008` to 400 in the error middleware as a backstop. |
| B4 | H | [x] | `createAppointmentService` (patients upsert) | When the phone number already exists, the submitted name, birth year, gender and email are **silently discarded** and the appointment is attached to the existing patient. Anyone who types someone else's number books under that person's name. Family members who share a phone get merged into one patient, and a patient can't fix a typo or update their email. | **Decided (Q1):** same phone + first name + last name + birth year = the same patient, otherwise a new one. Drop `UNIQUE(phone)`. Stage 4. |
| B5 | M | [x] | `markPastAppointmentsAsNoShow` | The automatic NoShow fires at the slot's **start** time. At 10:01 the dashboard marks the 10:00 patient, who is sitting in the chair, as NoShow. It also flips `Pending` appointments the clinic never confirmed. It runs as a write inside every admin read. | **Decided (Q2):** after the appointment's day has ended, `Confirmed` → NoShow and `Pending` → Cancelled. Stage 5. |
| B6 | M | [x] | `appointment.service.ts` status actions | The server has no status-transition rules: any action works from any status. You can Cancel a `Completed` appointment, Complete a `Cancelled` one, or Confirm one from last week (the next read then flips it to NoShow). Only the dashboard's disabled `<option>`s prevent this, and the API must assume the client is compromised. | One table of allowed transitions. `UPDATE … WHERE id = $1 AND status = ANY($allowedFrom)` returns 409 when the status is wrong and 404 when the id is missing. |
| B7 | L | [x] | `completeAppointmentService`, `noShowAppointmentService` | `SELECT`, then a JS check, then `UPDATE`: two round trips and a race window. | Put the time check into the `UPDATE`'s `WHERE` (comes with B6). |
| B8 | M | [x] | phone validator | Phone numbers aren't normalized, yet the phone is the patient's identity key. `+41791234567`, `0041791234567` and `41791234567` become three different patients. | Store one canonical form (`+` and digits, E.164), converting `00…` to `+…`. Decide this together with Q1. |
| B9 | L | [x] | `appointment.validator.ts:4` | `currentYear` is computed **once, at import time**, in server time. After New Year, a server that started in December rejects babies born in the new year until it restarts. | Compute it per request from `getClinicNow()`. |
| B10 | L | [x] | `listPatientsService` `ORDER BY medical_record_number` | This is a text sort, so `HS-2026-10000` sorts before `HS-2026-9999`. The intent ("registration order") is really `ORDER BY id`. | `ORDER BY id`. |
| B11 | L | [x] | MRN in the patients `INSERT` | The year comes from the DB's `now()`, which is UTC on Render, so patients registered between 00:00 and 01:00 Zurich time on 1 January get last year's prefix. Every booking by a *returning* patient also burns a sequence value, which leaves gaps in the MRNs. | Pass the clinic year as a parameter. Gaps are cosmetic and can stay. |
| B12 | L | [x] | `listAppointmentsByPatientIdService` | The upcoming/past split looks at the date only, so at 15:00 today's 09:00 appointment still shows as "upcoming". | Split by date and time (`hasAppointmentDateTimePassed`). |
| B13 | L | [x] | `createAppointmentService` 409 | "failed to book the appointment try again later." is misleading: the slot was just taken, and trying again later fails the same way. | "This time was just booked by someone else. Please pick another slot." |
| B14 | L | [x] | `error.middleware.ts`, `app.ts` | A body that is too large (413) or has an unsupported charset (415) becomes a 500. Unknown routes get Express's HTML "Cannot GET" page instead of JSON. | Respect `err.status` for body-parser errors, and add a JSON 404 handler before the error middleware. |
| B15 | M | [x] | `schema.sql` | `appointments.status` is nullable, and a `CHECK` *passes* on NULL. `created_at`/`updated_at` are nullable everywhere. `patients.updated_at` is never updated. An empty `email: ""` is stored as `''`, not NULL. | `NOT NULL` with defaults and an `updated_at` trigger (migration, Stage 3). Normalize `""` to `null` in the validator. |
| B16 | L | [x] | `schema.sql` | It can't be re-run: the tables use `IF NOT EXISTS` but the indexes don't, so a second run fails halfway. | This goes away with migrations (R3). |

## S — Security & privacy

| ID | Sev | Status | Where | Problem | Suggested fix |
|---|---|---|---|---|---|
| S1 | H | [ ] | `app.ts`, all routes | No rate limiting anywhere. `/admin/login` can be brute-forced. Worse for the business: `POST /appointments` can be scripted to **fill every slot for the next month** (about 16 slots × 22 weekdays ≈ 350 requests), each with a fake patient. | Per-IP limits (login: strict; booking: moderate) with `app.set('trust proxy', 1)` on Render, plus a cap of **2** active future bookings per phone (Q3). |
| S2 | H | [x] | `backend/package-lock.json` | **Verified** with `npm audit --omit=dev`: `proxy-addr` (critical: IP spoofing through trusted subnets, which becomes relevant as soon as S1 turns on `trust proxy`), `body-parser` (high, DoS), `zod` < 4.6.6 (high, memory exhaustion), `qs` (moderate). | `npm audit fix`, then run `npm audit` in CI (T2). |
| S3 | M | [ ] | `app.ts` `cors()` | Every origin is allowed. | Allow only the Static Site origin(s), read from env (`CORS_ORIGIN`). |
| S4 | M | [ ] | `db.ts` `ssl: { rejectUnauthorized: false }` | The connection is encrypted but the server isn't verified, so it's open to man-in-the-middle. This matters for external connections (e.g. seeding from home). | Verify against Render's CA certificate (or `sslmode=verify-full`). |
| S5 | M | [ ] | `jwt.ts`, `auth.middleware.ts` | The admin JWT lasts 24 h and can't be revoked: logout only deletes it in the browser. The frontend keeps it in `localStorage`, so any XSS steals a valid day-long token. A deleted admin's token keeps working. | **Decided (Q4):** keep the JWT; 8 h life, and check that the admin still exists on each request. Stage 7. |
| S6 | M | [ ] | operations / DB | Patient data includes health-related text (`visit_reason`, `notes`), which counts as *sensitive* personal data under Swiss nFADP. The free Render Postgres is time-limited, so the data is deleted. No backups are described. There is no way to delete or export one patient's data on request, and no record of which admin changed what. | No real patients yet (Q5). Move off the expiring free DB (Stage 0b, Q6), then before launch: backups, a patient delete/export path, and an admin audit log (Stage 8). |
| S7 | L | [x] | `createAppointmentService` `RETURNING *` | The public booking response returns the whole row, including the internal sequential `patient_id`, which reveals how many patients the clinic has. | Return only what the confirmation screen shows. |
| S8 | L | [ ] | `app.ts` | No security headers. This is low risk for a JSON API, but cheap to fix. | `helmet()`. |
| S9 | L | [x] | `jwt.ts`, `seed.ts` | `JWT_SECRET` is only checked for presence, not length. `seed.ts` accepts any admin password, and bcrypt silently ignores everything after 72 bytes. | Minimum lengths in `config.ts` (R2) and in the seed script. |
| S10 | L | [ ] | `listAppointmentsService`, `listPatientsService` | `%` and `_` in `search` aren't escaped for `ILIKE`. This is admin-only and harmless (only odd matches). | Escape them, or leave it and note it here. |

## R — Reliability & operations

| ID | Sev | Status | Where | Problem | Suggested fix |
|---|---|---|---|---|---|
| R1 | M | [x] | `db.ts` `pool.on('error')` | `process.exit(1)` on any error from an idle connection. A DB restart, Render maintenance or a network blip kills the whole API. | Log it. The pool discards the broken client and opens a new one. |
| R2 | M | [x] | `db.ts`, `jwt.ts`, `server.ts` | Env vars aren't validated at startup (only `JWT_SECRET` is). A missing `DB_*` var only fails at the first query, in production, as a 500. `dotenv` is loaded in two places. | A `config.ts` that parses `process.env` with zod once at startup and crashes with a clear message (UrConnection pattern). |
| R3 | M | [x] | `database/schema.sql` | There are no migrations. The schema is applied by hand, and nothing records which version the production DB has, so the schema fixes in this audit (B1, B15) have no safe way to roll out. | Numbered SQL migrations plus a `migrate` script and a `schema_migrations` table. The baseline is the current schema, marked as already applied on production. |
| R4 | L | [x] | `app.ts` `/health` | It doesn't touch the DB, so Render sees "healthy" while Postgres is down. | `/health` stays as a cheap liveness check. Add `/health/db` (`SELECT 1`) for readiness. |
| R5 | L | [x] | `server.ts` | No graceful shutdown. Render sends `SIGTERM` on every deploy, which cuts in-flight requests and leaves the pool open. | On `SIGTERM`: `server.close()`, then `pool.end()`. |
| R6 | L | [x] | everywhere | Logging is only `console.*`: no request log and no request id. `'Connected to the database'` prints for every new pool connection. | `pino` + `pino-http` (UrConnection uses the same). |
| R7 | M | [x] | `backend/dist/` | Committed to git and **already stale**: `dist/utils/generateMRN.js` exists, but its source was deleted. Render runs `npm install && npm run build` on every deploy, so the committed copy is never used and only misleads. | `git rm -r backend/dist`, and add `dist/` to `.gitignore`. |

## D — Duplication & dead code

| ID | Sev | Status | Where | Problem | Suggested fix |
|---|---|---|---|---|---|
| D1 | L | [x] | 2 validators, `generateSlots.ts`, `clinicTime.ts` | The pattern "split `YYYY-MM-DD` and build a `new Date`" appears four times. | One helper in `clinicTime.ts` (it also fixes B2). |
| D2 | L | [ ] | `appointment.constants.ts` / `appointment.types.ts`; `admin.validator.ts` / `clinicTime.ts` | The status list and the date-range presets are each written out twice: once as a constant and once as a type. | Derive the types: `type AppointmentStatus = typeof STATUSES[number]`. |
| D3 | L | [ ] | `types/` | Unused: `UpdateAppointmentDTO`, `CreatePatientDTO` (also wrong: it has `age` where the table has `birth_year`), `UpdatePatientDTO`. | Delete them. |
| D4 | L | [ ] | all controllers | `try { … } catch (e) { next(e) }` in every handler is unnecessary because Express 5 forwards rejected promises itself. `req.params as unknown as { id: number }` appears 7 times. | Drop the try/catch, and let `validate()` give handlers typed, parsed input. |
| D5 | L | [ ] | `appointment.service.ts` (277 lines) | One file mixes public booking, slots, admin CRUD and the NoShow sweep. | Optional: a module layout (`modules/appointments`, `modules/patients`, `modules/auth`) as in UrConnection. |
| D6 | L | [x] | validators | zod 4 deprecations: `z.ZodIssueCode.custom` and `z.string().email()`. | `code: 'custom'`, `z.email()`. |
| D7 | L | [x] | `package.json`, `tsconfig.json` | `@types/express` and `@types/node` are in `dependencies`. The tsconfig has `jsx: react-jsx` and commented-out template text. The package name is `back-end`. | Tidy up during Stage 1. |

## T — Tooling, tests & docs

| ID | Sev | Status | Where | Problem | Suggested fix |
|---|---|---|---|---|---|
| T1 | M | [x] | repo | No tests at all. B1, B2, B3 and B6 are exactly what a few Supertest requests would have caught. | Vitest + Supertest; DB tests against a separate `harmonysmiles_test` database. |
| T2 | M | [x] | repo | No lint, no `typecheck` script, no CI. | ESLint (flat config), and a GitHub Actions workflow that runs `npm ci`, `npm audit`, lint, typecheck, test and build on every push and PR. |
| T3 | M | [x] | `CLAUDE.md`, `ARCHITECTURE.md`, `.agents/workflows/`, `docs/build-guide/` | About 250 KB of docs that overlap. `CLAUDE.md` (29 KB) mixes rules with the history of past fixes and is loaded into every session. `ARCHITECTURE.md` (30 KB) describes each file in prose that drifts with every change. | Use UrConnection's layout: a short `CLAUDE.md` that points to `docs/ARCHITECTURE.md`, `docs/CODE_AUDIT.md` and `docs/MASTER_PLAN.md`. Keep `docs/build-guide/` as the learning record. |
| T4 | L | [x] | local setup | No reproducible local DB: it needs a hand-installed Postgres with the schema applied by hand, and there's no test DB. | `backend/docker-compose.yml` with Postgres on **5434** (5432 = the native install, 5433 = UrConnection's Docker DB), plus `db:up` / `db:down` / `db:logs`. Migrations come in Stage 3. |
