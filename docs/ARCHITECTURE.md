# Architecture — HarmonySmiles

How the code works **today**. Planned changes live in [MASTER_PLAN.md](MASTER_PLAN.md), and known bugs in [CODE_AUDIT.md](CODE_AUDIT.md) (IDs like `B1` are linked where today's behavior is a known problem).
Rule: when a stage changes the code, rewrite the matching section here. Regenerate the file map from `git ls-files`, not from memory.

## 1. Overview

```mermaid
flowchart LR
  P[Patient browser] -->|HTML/CSS/JS| S[Static site<br/>frontend/]
  A[Admin browser] -->|HTML/CSS/JS| S
  P -->|/api/available-slots<br/>/api/appointments| B[API<br/>backend/ Express 5]
  A -->|/api/admin/* + Bearer JWT| B
  B -->|pg Pool| D[(PostgreSQL)]
```

Two independent parts: a static site with no build step, and an Express API in front of PostgreSQL. The pages call the API at `API_BASE_URL` (`frontend/page/config.js`). Admin auth is a JWT in the `Authorization` header, and the frontend keeps it in `localStorage`.

**In production** (Stage 0b, [DEPLOYMENT.md](DEPLOYMENT.md)) both run in one Docker stack on the owner's VPS, behind the server's shared edge, on **one origin**:

```
visitor ──https──▶ edge (aelshafey-server: certificates, HSTS) ──http──▶ gateway (docker/gateway/Caddyfile: CSP and headers)
                                                                            ├─ /api/*   ─▶ api:3000 (DB role harmonysmiles_app) ─▶ postgres
                                                                            └─ the rest ─▶ frontend/ (static files)
```

Same origin means no CORS in production (`CORS_ORIGINS` unset: the API sends no CORS headers at all, R18). Locally the pages come from a static server on another port and call the dev API on `localhost:3000`, which allows any origin.

## 2. File map

Folder level. For single files, `git ls-files` is the truth.

```
.github/workflows/ci.yml   # CI job backend: npm ci, audit, lint, typecheck, test, test:db, build; job stack: shellcheck, caddy validate, compose.prod.yml up + smoke test
compose.prod.yml           # production stack: gateway, api, migrate, postgres, backup, offsite (+ local-edge on your computer); no published ports
.env.prod.example          # template for .env.prod (gitignored): DB owner + app role, JWT_SECRET, TRUST_PROXY_HOPS=2, R2 bucket
docker/                    # gateway/Caddyfile (routes, CSP, headers), local-edge/Caddyfile, backup/backup.sh + offsite.sh
api-tests/                 # black-box API tests (Stage 12): HTTP only, through the gateway; run.sh starts a throwaway stack, fixtures.sql, src/contract.ts (strict answer schemas)
scripts/deploy.sh          # on the server: sh scripts/deploy.sh <commit> (backup, build, migrate, up --wait, reload, own images only, smoke test; goes back by itself on failure)
.gitattributes             # *.sh and Caddyfiles keep LF in a Windows checkout
backend/
  package.json, .nvmrc     # ESM ("type": "module"), Node >= 24 (engines + .nvmrc); scripts: dev, build, test, test:db, lint, typecheck, db:*, seed, seed:reset-password
  Dockerfile, .dockerignore # production image: multi-stage, dist/ + prod dependencies, user node, HEALTHCHECK on /health
  tsconfig*.json           # tsconfig.json = type-check everything (noEmit); tsconfig.build.json = src minus tests -> dist/
  vitest*.config.ts        # fast tests (DB unreachable on purpose) / DB tests (TEST_DB_* only, one file at a time)
  docker-compose.yml       # dev Postgres 18 on 127.0.0.1:5435; .env.example matches it
  src/
    server.ts, app.ts      # listen + graceful shutdown / createApp(): helmet, pino-http, cors, json, /health and /api/health (+ /db), routers, 404, errors
    config/                # env.ts (the only reader of process.env, zod-validated), db.ts (pool + timeouts, query, withTransaction, DATE parser)
    routes/                # createPublicRouter(), createAdminRouter() (no-store, login, then authMiddleware for everything below)
    controllers/           # Handler<typeof schema> functions: typed input in, one service call, JSON out
    services/              # booking (public), appointmentAdmin (sweep, lists, STATUS_TRANSITIONS, delete), patient (+ export), audit, auth
    middlewares/           # handle(schema, fn), errorMiddleware + notFound, authMiddleware, limitRequests; validators/ (zod schemas, common.ts)
    utils/                 # clinicTime (Zurich time, parseISODate, notice), generateSlots, phone, sql, jwt, logger, shutdown, AppError
    types/, constants/     # derived types; statuses, ACTIVE_STATUSES, APPOINTMENT_FIELDS, AUDIT_ACTIONS, admin username/password limits
    db/                    # migrations/ (0001-0005 + index.ts, the ordered list), migrator.ts, migrate.ts (CLI), appRole.ts (S14), seed.ts (admin CLI)
    test/                  # globalSetup (rebuilds harmonysmiles_test), testDb (its connection, from TEST_DB_*), helpers (setNow, bookingBody, adminAuth, createTestAdmin, resetTables)
    **/*.test.ts, **/*.db.test.ts   # fast tests / DB tests, next to the code they test
frontend/
  index.html, page/*.html, style/*.css   # marketing site (static, not wired to the API)
  page/config.js                         # API_BASE_URL + readApiJson, loaded by every page that calls the API
  page/bookappointment.{html,js}, page/countryCodes.js   # public booking form
  page/admin/                            # login, dashboard, patients, patient-profile; admin-api.js (token + fetch), admin-common.js (shared helpers)
docs/                      # ARCHITECTURE (this), CODE_AUDIT, MASTER_PLAN, DEPLOYMENT, build-guide/ (learning record)
.agents/                   # rules/ (owner's standing rules), workflows/harmonysmiles.md (original assignment)
```

## 3. Request flow

In production the gateway comes first (`/api/*` only; it adds the page headers, see §7). Then in the API: `helmet` (security headers) → `pino-http` (request id + one log line) → `cors` (an allowlist; none in production without `CORS_ORIGINS`, any origin locally) → `route` → rate limit (public routes and login) → `authMiddleware` (protected admin routes: token, then the admin-exists DB lookup) → `handle(schema, controller)` → `service` → `db.ts` → Postgres. Any error (thrown, or a rejected promise, which Express 5 forwards by itself) reaches `errorMiddleware`. A request that matches no route reaches `notFoundMiddleware` (JSON 404).

- **Validation**: `handle(schema, controller)` runs `schema.parse({ body, query, params })` and calls `controller(input, req, res)` with the **parsed output**, so coercions (`z.coerce.number()`) and defaults have taken effect. A controller is typed `Handler<typeof schema>`, so its input type comes from the schema that checked it; pairing a controller with the wrong schema in a route doesn't compile. A `ZodError` becomes a 400 in `errorMiddleware`. `req.body/query/params` are left untouched (no `Object.defineProperty` around Express 5's getter-only `req.query` needed any more). Every schema is `.strict()`, so unknown keys are rejected (the booking form therefore leaves out empty optional fields).
- **Errors**: services throw `AppError(message, status)` for expected failures (404 not found, 409 slot taken, booking cap reached or a status rule broken, 429 rate limit). `errorMiddleware` is the only place that turns errors into statuses (`/health/db`'s 503 is a health answer, not an error). Postgres errors: a value the DB rejects is a 400 (too long `22001`, bad date `22007`/`22008`, and a CHECK `23514` only if it guards client input: `CLIENT_INPUT_CHECKS`; a broken CHECK on values the server writes, e.g. `check_audit_action`, is a 500), a statement or lock timeout (`57014`, `55P03`) is a 503 "try again", anything else a 500. Unexpected errors are logged without the `DatabaseError`'s `detail`, which repeats row values. Response: `{ success: false, message, errors? }` (`errors` = per-field zod issues `{ path, message }`).
- **Success responses**: `{ success: true, message?, data? }`. Login is the exception: it returns `{ success, message, token, admin }` at the top level.
- **Auth**: `admin.routes.ts` registers `POST /login` first, then `adminRouter.use(authMiddleware)`. **Every route added below that line is protected by default.** The JWT payload is `{ adminId, username }`, HS256, valid for 8 hours, and checked with zod. On every request `authMiddleware` also looks the admin up by id: a deleted admin's token gets a 401 at once, and `req.admin` comes from the DB row. A DB error there is a 500, not a 401. A password change doesn't end existing sessions (S5, v2).
- **Transactions**: `withTransaction(fn)` runs `BEGIN`, then `fn(client)`, then `COMMIT`, or `ROLLBACK` and rethrows, and always releases the client. Use it for any multi-statement write.
- **DB timeouts**: every pool connection has `statement_timeout` 10 s, `lock_timeout` 5 s (incl. the booking's per-phone advisory lock) and `idle_in_transaction_session_timeout` 10 s, so one stuck query can't hold locks forever. `migrate.ts` turns the first two off for its own session.
- **Logs**: one line per request with method, path (**without the query string**: admin searches are names and phone numbers), status, `req.ip` and the request id.

## 4. API

Base path `/api`. ✔ = needs `Authorization: Bearer <token>`. Every `/api/admin/*` answer (login included) has `Cache-Control: no-store`. Ids in paths and filters are plain digits up to 2147483647 (Postgres `integer`); anything else is a 400.

| Method | Path | Auth | Validator | Does |
|---|---|---|---|---|
| GET | `/health` and `/api/health` | – | – | Liveness: `{ status: 'ok' }`. Doesn't touch the DB. `/health` is for the container's own health check (Docker calls the API directly); `/api/health` is what the outside world can reach through the gateway (B31). Not logged. |
| GET | `/health/db` and `/api/health/db` | – | – | Readiness: `SELECT 1`, then `{ status: 'ok', db: 'up' }`, or 503 `{ status: 'error', db: 'down' }`. The external monitor and `deploy.sh`'s smoke test use `/api/health/db`. |
| GET | `/available-slots?date=YYYY-MM-DD` | – | `availableSlotsSchema` | Free 30-min slots (`'HH:MM:SS'[]`). The date must be today up to 1 month ahead. |
| POST | `/appointments` | – | `createAppointmentSchema` | Book: find or create the patient (phone + name + birth year), then insert the appointment (transaction). 201 with only `{ appointment_date, appointment_time, status }`. 400 for invalid input, 409 if the slot was just taken or the phone already has 2 upcoming bookings (a neutral "please call the clinic" message that doesn't reveal the cap), 429 over the rate limit. |
| POST | `/admin/login` | – | `loginSchema` (username ≤ 50 characters, password ≤ 72 bytes, like the seed) | `{ token, admin }`, or 401 with the same message for an unknown user and a wrong password. |
| GET | `/admin/appointments?status=&search=&date_range=` | ✔ | `listAppointmentsSchema` | Appointments joined with patient name/phone/MRN, ordered by date and time. `date_range` ∈ today, tomorrow, week (Mon–Sun), month, upcoming, previous. |
| PATCH | `/admin/appointments/:id/confirm` | ✔ | `appointmentIdParamSchema` | Pending → Confirmed, while the appointment's day hasn't ended. Otherwise 409. |
| PATCH | `/admin/appointments/:id/cancel` | ✔ | same | Pending or Confirmed → Cancelled. Otherwise 409. |
| PATCH | `/admin/appointments/:id/complete` | ✔ | same | Pending, Confirmed or NoShow → Completed, once the appointment has started. Otherwise 409. |
| PATCH | `/admin/appointments/:id/no-show` | ✔ | same | Pending, Confirmed or Completed → NoShow, once the appointment has started. Otherwise 409. |
| DELETE | `/admin/appointments/:id` | ✔ | same | Hard delete. |
| GET | `/admin/patients?search=` | ✔ | `listPatientsSchema` | Patients in registration order (`ORDER BY id`), `age` instead of `birth_year`, search over name, phone and MRN. |
| GET | `/admin/patients/:id` | ✔ | `patientIdParamSchema` | `{ patient, upcomingAppointments, pastAppointments }`. |
| GET | `/admin/patients/:id/export` | ✔ | `patientIdParamSchema` | `{ exported_at, patient, appointments }`: the patient as stored (`birth_year`, not `age`) and every appointment, for a data-access request. Runs the end-of-day sweep first, so its statuses match the profile. Logged as `patient.export`. 404 (nothing logged) for an unknown id. |
| GET | `/admin/audit-log?patient_id=&appointment_id=&limit=` | ✔ | `listAuditLogSchema` | `admin_audit_log`, newest first. `limit` 1–500, default 100. No page uses it yet (an nFADP tool; a page in v2). |

The status actions follow `STATUS_TRANSITIONS` in `appointmentAdmin.service.ts` (one table: target status, allowed `from` statuses, time rule). `changeAppointmentStatus()` first runs the end-of-day sweep (so the answer never depends on an earlier read), then applies the table inside one `UPDATE … WHERE id = $1 AND status = ANY($3) [AND time rule] RETURNING <named columns>`; when no row matches, it reads the row only to answer 404 (no such id) or 409 (with the reason). **Cancelled is final.** Every successful status change and delete writes an `admin_audit_log` row in the same statement; a refused one (404/409) writes nothing. The end-of-day sweep logs each change it makes as a system row (`appointment.auto-close`, no admin), also in its own statement. The dashboard disables the same options, as UX only. Admin responses name their columns (`APPOINTMENT_FIELDS` in `constants/appointment.constants.ts`), never `*`, so a new column is only sent once someone adds it there.

## 5. Database (`backend/src/db/migrations/`)

The schema is the sum of the migrations, applied in order by `runMigrations` and recorded in `schema_migrations (name, checksum, applied_at)`. Forward-only: undo something by writing a new migration. **Expand, then contract**: every migration keeps the previous release working (add in one release, remove what it replaces in a later one), because a deploy runs `migrate` while the old API still serves and a rollback runs older code on the newer schema. So `runMigrations` accepts a database that is only *ahead* of the code (every migration of the code applied, the unknown ones all newer), returns them as `ahead` and `migrate.ts` logs a warning; a migration missing from the middle, or a database ahead while the code has pending ones (another branch), is refused.

| Table | Columns | Notes |
|---|---|---|
| `admins` | id, username (unique), password_hash (bcrypt), created_at, updated_at | Created and given new passwords only by `db/seed.ts`. |
| `patients` | id, medical_record_number (unique), first_name, last_name, phone, birth_year, gender (`Male`/`Female`), email?, created_at, updated_at | **`unique_patient_identity`** on (phone, lower(first_name), lower(last_name), birth_year): one phone can hold a whole family, but the same person only once. CHECKs: phone `^\+[0-9]{10,15}$`, birth_year 1900–2100, names not blank, email not `''`. |
| `admin_audit_log` | id, admin_id?, admin_username? (copied), action, appointment_id?, patient_id?, from_status?, to_status?, created_at | **No foreign keys**: history outlives the admin, appointment or patient it mentions. CHECKs: `check_audit_action` (the seven `AUDIT_ACTIONS`), `check_audit_target` (appointment actions name the appointment and patient, an export the patient), `check_audit_actor` (admin id and username are NULL for `appointment.auto-close` and only for it). **Append-only**: a trigger makes `UPDATE`/`DELETE` raise `P0001` (`TRUNCATE`, used by the tests, doesn't fire row triggers). |
| `appointments` | id, patient_id → patients (**ON DELETE RESTRICT**), appointment_date `DATE`, appointment_time `TIME`, visit_reason? (max 255), notes?, status (Pending, Confirmed, Completed, Cancelled, NoShow; default Pending, NOT NULL), created_at, updated_at | CHECK `check_appointment_slot`: time 10:00–17:30 on :00 or :30. |

All `created_at`/`updated_at` are `NOT NULL`, and `updated_at` is set by the `set_updated_at()` trigger on every UPDATE (the services don't touch it).

**Roles (S14, production).** The owner role (`POSTGRES_USER`) owns the schema, runs the migrations and takes the backups. The API connects as `harmonysmiles_app`, which `migrate.ts` creates or updates after every run (`db/appRole.ts`): `SELECT, INSERT, UPDATE, DELETE` on every table and `USAGE` on the sequences, but only `SELECT, INSERT` on `admin_audit_log` and nothing on `schema_migrations`. So the API can't change or delete the log, `TRUNCATE`, drop the append-only trigger or change the schema. The grants are re-applied each time, so a new table is covered on the next deploy. Locally and in tests there is one role for everything (`DB_APP_USER` unset).

- **`unique_active_appointment`**: a partial unique index on `appointments (appointment_date, appointment_time) WHERE status IN ('Pending', 'Confirmed')` (the TS side calls these two `ACTIVE_STATUSES`). This is the double-booking guard. A slot frees up again once its appointment is Cancelled, Completed or NoShow. Services catch it by constraint name and return 409.
- **MRN** = `'HS-' || clinic year || '-' || id padded to at least 4 digits` (`HS-2026-0042`, then `HS-2026-10000` after 9999: plain `lpad(…, 4)` would *cut* longer ids, B21). Built in the same `INSERT` from the row's own `nextval`/`currval`, so it can't race or drift from the id. The year is passed in from `getClinicNow()`, not the DB's `now()`. A returning patient's booking still uses up a sequence value, so MRNs have gaps; they're unique all the same.
- **Indexes**: `idx_appointments_date`, `idx_appointments_patient`. `medical_record_number` is indexed through its `UNIQUE` constraint, and lookups by phone use `unique_patient_identity` (phone is its first column).
- **DATE handling**: `db.ts` sets the pg type parser for OID 1082 to return the raw `'YYYY-MM-DD'` text. pg's default builds a JS `Date` at server-local midnight, which serialized a day early on a UTC+ machine. `TIME` already comes back as `'HH:MM:SS'`. Timestamps are `TIMESTAMPTZ` (real instants).
- The date and time are stored as clinic-local wall-clock values without a zone, which is fine for a single clinic.

## 6. Business rules

| Rule | Where |
|---|---|
| Open 10:00–18:00, 30-min slots (last one 17:30). A booking must use one of these times | `CLINIC_SLOT_TIMES` in `generateSlots.ts`, used by the slots and the booking validator; DB `check_appointment_slot` as the backstop |
| Closed Saturday and Sunday | `clinicTime.ts` `CLOSED_WEEKDAYS`, used by the slots and the booking validator |
| Book at least **1 hour** ahead (`MIN_BOOKING_NOTICE_MINUTES`, Q10), and at most "same day next month" (clamped to the month's last day: 31 Jan → 28/29 Feb) | `clinicTime.isTooLateToBook()` and `getMaxBookableDate()`, used by `appointment.validator.ts` and `general.validator.ts` |
| Free slots leave out times less than 1 hour away, with the same `isTooLateToBook()` the validator uses | `generateAvailableSlots` |
| Slots count as taken only while their appointment is Pending or Confirmed | slot query + the partial index |
| Same patient = same phone + first name + last name (case-insensitive) + birth year (Q1); anything else is a new patient. A booking never changes a returning patient's stored data, email included (Q11: the identity isn't a secret) | `createAppointmentService` (`INSERT … ON CONFLICT … DO UPDATE`) + `unique_patient_identity` |
| At most **2 upcoming** (Pending/Confirmed, not started) bookings per phone, counted over every patient on it (Q3). An advisory lock per phone makes the count race-safe | `assertBookingCapNotReached` in `booking.service.ts` |
| Per-IP limits: booking 10/hour, slots 120/15 min, failed logins 10/15 min | `routes/*.routes.ts` + `limitRequests` |
| First and last name: 1–50 characters after trimming (Q8) | `appointment.validator.ts`, DB `check_names_not_blank` |
| Phones are stored as `+` and 10–15 digits: `00` becomes `+`, spaces, dashes, dots and `(0)` are dropped, a number without a country code is rejected | `utils/phone.ts`, `validators/common.ts`, DB `check_phone_format` |
| After an appointment's **day** has ended: Confirmed → NoShow, Pending → Cancelled (Q2). Applied lazily before each admin read, status change and export (no cron), so a patient in the chair is never flagged. Each change gets an `appointment.auto-close` audit row | `closeFinishedDays` |
| Allowed status changes, incl. "complete/no-show only once started" and "confirm only while the day lasts" | `STATUS_TRANSITIONS` |
| Age = clinic's current year − `birth_year`, computed per query and never stored | `patient.service.ts` |
| Every status change (the sweep's too), delete and patient export is logged (who, what, from/to status, when), atomically with the change itself | `changeAppointmentStatus`, `deleteAppointmentService` (one statement each, data-modifying CTE), `exportPatientService` (transaction) |
| Patient profile split by date **and** time: past = the start time has arrived | `listAppointmentsByPatientIdService` (`hasAppointmentDateTimePassed`) |

**Clinic time.** `getClinicNow()` returns a `Date` whose *local* fields equal the current Zurich wall-clock time (made with `toLocaleString` and parsed back). Compare it only with dates built from local fields (`new Date(y, m-1, d)`). The trick can misread during the *server's own* DST change; a server in UTC (the usual for hosts and containers) isn't affected.

## 7. Frontend ↔ API

- `page/config.js` holds `API_BASE_URL`, loaded before the page's own script: `/api` (same origin, through the gateway), or `http://localhost:3000/api` when a page is opened from a plain local static server (`http://localhost:<port>`). Every API answer is read with its `readApiJson()`: a reply that isn't JSON (the gateway's empty 502 while a deploy replaces the API) becomes `{}`, and the page shows `SERVER_UNAVAILABLE` instead of a parser error.
- **Headers for the pages come from the gateway** (S21, `docker/gateway/Caddyfile`), not from helmet: a CSP (scripts only from this site and the pinned Bootstrap CDN, styles also from the Font Awesome CDN, `style-src-attr 'unsafe-inline'` for a few `style="…"` attributes, `img-src https:` until S22 moves the hotlinked images into `assets/`, `frame-src` only Google Maps, `connect-src 'self'`, no framing), plus `nosniff`, `X-Frame-Options`, `Referrer-Policy` and `Permissions-Policy`. **A new external script, style, font, frame or fetch target needs a CSP change**, or the browser blocks it. HTML, JS and CSS are `no-cache` (no hashed file names, so every visit re-checks; images are cached a day). An unknown path gets `page/404error.html` with status 404, through `handle_errors`, a separate route: the headers are one `(security_headers)` snippet imported by both, and the black-box tests check that a 404 carries them.
- `bookappointment.js` loads `GET /available-slots` whenever the date changes, then sends `POST /appointments` with only the fields the schema accepts. Phone: `buildFullPhone()` mirrors `normalizePhone()` (spaces, dashes and `(0)` allowed; a number typed with `+` or `00` is taken as is, otherwise the country-code `<select>` from `countryCodes.js` goes in front). The date window is computed in **clinic time** (`Intl.DateTimeFormat` with `Europe/Zurich`), never with `toISOString()` (UTC). Its client-side checks (names not blank, phone `+` and 10–15 digits, weekday, today up to the same day next month) mirror the API and are UX only.
- `page/admin/`: `login.js` stores the JWT in `localStorage`. `admin-api.js` adds the Bearer header and redirects to login on 401; its `getToken()` drops a token whose `exp` has passed (read without verifying: only the API verifies), so an expired token never bounces between login and dashboard. `admin-common.js` holds what the logged-in pages share: the token guard, `escapeHtml()`, `showError()`/`hideError()` (each page has one `#pageError` box), status badges, date/time formatting, `visitDetails()` (visit reason with the patient's notes under it) and logout. The dashboard defaults to the **Upcoming** filter, and changing Status resets the Time filter to All. Row actions are a `<select>`, with options disabled by the current status. The patient profile accepts only a digits-only `?id=` (so a crafted link can't call another endpoint), and its **Export data** button downloads `GET …/export` as `patient-<MRN>-export.json`.
- Every "Book an Appointment" nav link points to `bookappointment.html`. `contactus.html` is a non-functional form.

## 8. Testing

| Suite | Files | Needs | What it covers |
|---|---|---|---|
| `npm test` | `src/**/*.test.ts` | nothing | slots and the 1-hour notice, clinic time, zod schemas (incl. ids and the login limits), config (`NODE_ENV` required, `DB_APP_*` together), admin password rules, `errorMiddleware`'s DB-error mapping (400/500/503, no `detail` in logs), HTTP answers that never reach a service (validation, auth, bad JSON, health under both paths, security headers, CORS incl. none in production, rate limits incl. proxy IPs and the 2-hop chain, the client IP and query-free path in the request log, `no-store`), `handle()` on a mini app, `containsPattern()` |
| `npm run test:db` | `src/**/*.db.test.ts` | Docker Postgres (`db:up`) | booking transaction, 409 on a taken slot, rebooking a cancelled slot, patient identity (Q1: family on one phone, case-insensitive names, normalized phones, stored email never changed by a booking), the clinic-year MRN and 5-digit MRNs after 9999, the trimmed booking response, the 2-booking cap (incl. family and a lock-proven race test), login, admin sessions (a deleted admin's token is refused, 8-hour expiry, a validly signed token with a bad payload), admin list/delete, every status-transition rule (incl. 404 vs 409), the end-of-day sweep (Q2, also before a status change and an export, logged once even when two requests sweep at once), ids out of range, the exact fields of admin responses, `%`/`_` searched literally, the audit log (a row per change/delete/export/auto-close, none for a refused one, survives the admin, append-only, its CHECKs, the list endpoint), the patient export, `withTransaction` on a dead connection (no crash, no listener left behind), the pool's timeouts, patient profile split by time, patient order, the migrator (re-run, edited/deleted/failing migrations, a database ahead of the code accepted, another branch refused), every DB constraint, the API's role (connected as it: rows yes, log changes/`TRUNCATE`/trigger/schema no, password rotation), admin create and password reset |
| CI job `stack` | `compose.prod.yml` | Docker | shellcheck, `caddy validate`, the whole production stack built and started, `gateway → api → postgres` and a page |
| `sh api-tests/run.sh` (CI job `stack`) | `api-tests/src/*.test.ts`, then `src/outage/*.test.ts` | its own throwaway production stack (`harmonysmiles-apitest`, removed afterwards) + `api-tests/fixtures.sql` | **black-box**: HTTP only, no backend imports; every answer parsed by its strict schema in `src/contract.ts`. Health, slots (and their 120/15 min limit), booking (every 400 the page shows, 409 taken slot, the 2-booking cap that ignores past bookings, 413, the 10/hour limit, no CORS), login (401, limits), sessions, the appointment list and its filters, every status change and its audit rows, the end-of-day sweep, delete, patients (families, returning patients, phone forms, MRN and literal `%`/`_` search), profile, export with every status, audit-log limits; the gateway's headers on pages, 404s and API answers, one rate-limit count per visitor; with Postgres stopped (health 503, JSON 500s) and the API stopped (empty 502, pages still served). Arrange in SQL, act and check over HTTP: the fixtures add the admin and past appointments. Each test is its own visitor (`X-Forwarded-For`, trusted by the gateway from private addresses), books its own slot from tomorrow on (real clock), and uses its own phone. |

- Time is frozen with `setNow(isoUtc)`, which fakes `Date` only. The default is `MONDAY_9AM_ZURICH` (Mon 2 March 2026, 09:00 Zurich).
- Known audit bugs are `it.fails('B…: <correct behavior>')`. They pass while the bug exists; after the fix, turn them into `it`. Currently: none.
- The DB suite resets with `TRUNCATE … RESTART IDENTITY` before each test, so ids and MRNs start at 1.
- Every test file builds a fresh app (`app = createApp()` in `beforeEach`), so rate-limit counters never leak between tests. `createApp({ corsOrigins, trustProxyHops, logger })` overrides `env` (and the silent logger) for tests.
- Why the suite looks like this: [build-guide Part 14](build-guide/14-tests-lint-and-ci.md).

## 9. Conventions and gotchas
- ESM + `nodenext`: relative imports end in `.js`. Run with `tsx` (dev) or `node dist` (prod), never `ts-node`.
- `app.ts` exports `createApp()` and `server.ts` calls it once and listens. Keep that split so tests can build apps without opening a port. Routers are factories too: rate-limit counters live inside them.
- `TRUST_PROXY_HOPS` must equal the real number of proxies (2 on the VPS: the server's edge + this project's gateway). Too low: every visitor shares a proxy's IP and one rate limit. Too high: anyone can fake `X-Forwarded-For` and reset their limit.
- Rate-limit counters are in memory: correct for one API process. Several processes would need a shared store (e.g. Redis).
- `server.ts` binds to `'0.0.0.0'` explicitly: in the container, the gateway and the health check reach the API over the container's network address.
- Configuration is validated once, at import of `config/env.ts`, before anything else runs. A missing `NODE_ENV`, a missing or short `JWT_SECRET` or any missing `DB_*` stops the server at startup with a list of every problem, never later inside a request. `NODE_ENV` has no default on purpose: a forgotten one must not mean `development` (any CORS origin, `db:reset` allowed). `CORS_ORIGINS` is optional everywhere: unset means any origin outside production and **no** cross-origin access in production.
- An idle DB connection that breaks is logged and replaced by the pool. The API keeps running.
- Graceful shutdown: `SIGTERM`/`SIGINT` stops new connections, waits for in-flight requests, closes the pool, and exits. If that takes over 10 s, it exits with 1. (Windows can't deliver SIGTERM to a process, so the logic is covered by `shutdown.test.ts` with fakes; Ctrl+C in `npm run dev` exercises it for real.)
- `db/seed.ts` and `db/migrate.ts` are CLIs built into `dist/` and the image (`node dist/db/seed.js [--reset-password]`). They call `closePool()` so they can exit; graceful shutdown and the DB tests use it too.
- `withTransaction` rethrows the error that caused the rollback. If the `ROLLBACK` itself fails (a dead connection), the client is destroyed with `release(err)` instead of going back into the pool. While it holds a client it also listens for the client's `'error'` event: the pool doesn't for checked-out clients, and an unheard `'error'` crashes the process. Any new code that uses `getClient()` directly in the API needs the same listener.
- Admin login credentials (the `admins` table, created by the seed) are **not** the DB credentials (`DB_USER`). "Invalid username or password" against a working DB means the seed hasn't run against *that* DB.
- `auth.service` always runs `bcrypt.compare`, against a dummy hash for unknown users, so response timing doesn't reveal which usernames exist. The dummy is hashed at startup with `BCRYPT_ROUNDS`, the cost the seed uses too: a different cost would take a different time.
