# Architecture — HarmonySmiles

How the code works **today**. Planned changes live in [MASTER_PLAN.md](MASTER_PLAN.md), and known bugs in [CODE_AUDIT.md](CODE_AUDIT.md) (IDs like `B1` are linked where today's behavior is a known problem).
Rule: when a stage changes the code, rewrite the matching section here. Regenerate the file map from `git ls-files`, not from memory.

## 1. Overview

```mermaid
flowchart LR
  P[Patient browser] -->|fetch| S[Render Static Site<br/>frontend/]
  A[Admin browser] -->|fetch + Bearer JWT| S
  S -.->|HTML/JS only| P
  P -->|/api/available-slots<br/>/api/appointments| B[Render Web Service<br/>backend/ Express 5]
  A -->|/api/admin/*| B
  B -->|pg Pool, SSL| D[(Render Postgres<br/>free plan, expires)]
```

The frontend and backend are two separate Render services on two `*.onrender.com` origins, so the API needs CORS. Admin auth is a JWT in the `Authorization` header, and the frontend keeps it in `localStorage`.

## 2. File map

```
.github/workflows/ci.yml        # CI: npm ci, audit, lint, typecheck, test, test:db (Postgres service), build
backend/
  package.json                  # ESM ("type": "module"); scripts: dev, build, test, test:db, lint, typecheck, db:*
  tsconfig.json                 # type-check only (noEmit): src + tests + seed.ts + configs; module nodenext, strict
  tsconfig.build.json           # production build: src minus tests -> dist/
  eslint.config.js              # flat config: @eslint/js + typescript-eslint
  vitest.config.ts              # fast tests (*.test.ts), DB pointed at port 1 so it can't be reached by mistake
  vitest.db.config.ts           # DB tests (*.db.test.ts), TEST_DB_* only, one file at a time
  docker-compose.yml            # dev Postgres 18 on 127.0.0.1:5434 (empty: `npm run db:migrate` builds the schema)
  .env.example                  # local env matching docker-compose.yml
  seed.ts                       # npm run seed: first admin (bcrypt), ON CONFLICT DO NOTHING; not in the build
  src/
    server.ts                   # app.listen(PORT, '0.0.0.0'), graceful shutdown on SIGTERM/SIGINT
    app.ts                      # createApp({ corsOrigins, trustProxyHops, logger }): trust proxy, helmet, pino-http (logs req.ip), cors (allowlist), express.json, /health + /health/db, routers, notFound, errorMiddleware
    config/env.ts               # the only reader of process.env: loads .env, validates with zod, exits listing every problem
    config/db.ts                # pg Pool, query(), getClient(), withTransaction(), closePool(), checkDatabase(), DATE parser override
    routes/public.routes.ts     # createPublicRouter(): POST /appointments (10/h per IP), GET /available-slots (120/15 min)
    routes/admin.routes.ts      # createAdminRouter(): POST /login (10 failures/15 min per IP), then authMiddleware, then every protected admin route
    controllers/                # appointments (public), admin, auth: Handler<typeof schema> functions: typed input in, a service call, JSON out (no try/catch)
    services/
      booking.service.ts        # public: booking transaction (patient upsert, 2-booking cap with an advisory lock), free slots
      appointmentAdmin.service.ts  # admin: end-of-day sweep (closeFinishedDays), list/get, STATUS_TRANSITIONS + changeAppointmentStatus(), delete (both audit-logged)
      patient.service.ts        # patient list + one patient (age derived from birth_year); exportPatientService (logged)
      audit.service.ts          # listAuditLogService: admin_audit_log, newest first, filters
      auth.service.ts           # login: bcrypt compare (dummy hash when the user doesn't exist), sign JWT; find admin by id
    middlewares/
      handle.ts                 # handle(schema, fn): parses {body, query, params} with the schema, calls fn(input, req, res); Handler<S> type
      error.middleware.ts       # notFoundMiddleware (JSON 404); errorMiddleware: ZodError→400, AppError→statusCode, body-parser 4xx kept (bad JSON 400, too large 413), else 500 + req.log.error
      auth.middleware.ts        # Bearer token + admin still in the DB → req.admin, or 401
      rateLimit.middleware.ts   # limitRequests({ limit, windowMs, message, onlyFailures }): per-IP limit, 429 via errorMiddleware
      validators/               # zod schemas: appointment, general (slots), login, admin; common.ts = isoDate(), phone
    utils/
      clinicTime.ts             # Europe/Zurich "now", parseISODate() (the only date parser), closed days, booking window, date-range presets
      generateSlots.ts          # CLINIC_SLOT_TIMES (every bookable time) + pure: free slots for a date, given the booked times
      phone.ts                  # normalizePhone(): '0041 79…' / '+41 (0)79…' → '+4179…'; PHONE_PATTERN
      sql.ts                    # containsPattern(): an ILIKE "contains" pattern with % and _ escaped
      jwt.ts                    # signToken / verifyToken, HS256, 8 hours, payload checked with zod
      logger.ts                 # pino: JSON in production, pino-pretty in development, silent in tests
      shutdown.ts               # createShutdown(): close server, then pool, then exit; forced exit after 10 s
      AppError.ts               # Error + statusCode
    types/                      # interfaces per domain; list- and schema-shaped types derived (AppointmentStatus, CreateAppointmentDTO); express.d.ts adds req.admin
    constants/appointment.constants.ts  # ALLOWED_APPOINTMENT_STATUSES, APPOINTMENT_FIELDS (+ column strings), AUDIT_ACTIONS
    db/migrations/              # 0001_initial (the original schema), 0002_constraints, 0003_patient_identity, 0004_admin_audit_log; index.ts = the ordered list
    db/migrator.ts              # runMigrations(client): advisory lock, one transaction each, checksums in schema_migrations
    db/migrate.ts               # CLI: npm run db:migrate / db:reset (dist/db/migrate.js in production)
    test/globalSetup.ts         # DB tests: create harmonysmiles_test if needed, rebuild it from the migrations (refuses non-*_test names)
    test/helpers.ts             # setNow() (frozen clinic time), bookingBody(), adminAuth(), createTestAdmin() (the admin adminAuth's token belongs to), resetTables()
    app.test.ts, utils/*.test.ts, middlewares/handle.test.ts, middlewares/validators/validators.test.ts   # fast tests
    routes/public.routes.db.test.ts, routes/admin.routes.db.test.ts           # DB tests through the real routes
    routes/audit.routes.db.test.ts                                            # audit log rows, export, GET /admin/audit-log
    db/migrator.db.test.ts, db/schema.db.test.ts, db/migrations/migrations.test.ts  # migrator safety, constraints, list order
    config/db.db.test.ts                                                       # withTransaction when the connection dies
frontend/
  index.html, page/*.html, style/*.css   # marketing site (static, not wired)
  page/bookappointment.{html,js}         # public booking form → API
  page/countryCodes.js                   # COUNTRY_CODES for the phone prefix <select>
  page/admin/                            # login, dashboard, patients, patient-profile (+ admin-api.js, admin-common.js)
docs/                           # ARCHITECTURE (this), CODE_AUDIT, MASTER_PLAN, DEPLOYMENT, build-guide/ (learning guide)
.agents/                        # rules/ (owner's standing rules), workflows/harmonysmiles.md (original assignment)
```

## 3. Request flow

`helmet` (security headers) → `pino-http` (request id + one log line) → `cors` (allowlist) → `route` → rate limit (public routes and login) → `authMiddleware` (protected admin routes: token, then the admin-exists DB lookup) → `handle(schema, controller)` → `service` → `db.ts` → Postgres. Any error (thrown, or a rejected promise, which Express 5 forwards by itself) reaches `errorMiddleware`. A request that matches no route reaches `notFoundMiddleware` (JSON 404).

- **Validation**: `handle(schema, controller)` runs `schema.parse({ body, query, params })` and calls `controller(input, req, res)` with the **parsed output**, so coercions (`z.coerce.number()`) and defaults have taken effect. A controller is typed `Handler<typeof schema>`, so its input type comes from the schema that checked it; pairing a controller with the wrong schema in a route doesn't compile. A `ZodError` becomes a 400 in `errorMiddleware`. `req.body/query/params` are left untouched (no `Object.defineProperty` around Express 5's getter-only `req.query` needed any more). Every schema is `.strict()`, so unknown keys are rejected (the booking form therefore leaves out empty optional fields).
- **Errors**: services throw `AppError(message, status)` for expected failures (404 not found, 409 slot taken, booking cap reached or a status rule broken, 429 rate limit). `errorMiddleware` is the only place that sets error statuses. Response: `{ success: false, message, errors? }` (`errors` = per-field zod issues `{ path, message }`).
- **Success responses**: `{ success: true, message?, data? }`. Login is the exception: it returns `{ success, message, token, admin }` at the top level.
- **Auth**: `admin.routes.ts` registers `POST /login` first, then `adminRouter.use(authMiddleware)`. **Every route added below that line is protected by default.** The JWT payload is `{ adminId, username }`, HS256, valid for 8 hours, and checked with zod. On every request `authMiddleware` also looks the admin up by id: a deleted admin's token gets a 401 at once, and `req.admin` comes from the DB row. A DB error there is a 500, not a 401. A password change doesn't end existing sessions (S5, v2).
- **Transactions**: `withTransaction(fn)` runs `BEGIN`, then `fn(client)`, then `COMMIT`, or `ROLLBACK` and rethrows, and always releases the client. Use it for any multi-statement write.

## 4. API

Base path `/api`. ✔ = needs `Authorization: Bearer <token>`.

| Method | Path | Auth | Validator | Does |
|---|---|---|---|---|
| GET | `/health` (no `/api` prefix) | – | – | Liveness: `{ status: 'ok' }`. Doesn't touch the DB, so it's cheap for a platform's health check. Not logged. |
| GET | `/health/db` | – | – | Readiness: `SELECT 1`, then `{ status: 'ok', db: 'up' }`, or 503 `{ status: 'error', db: 'down' }`. |
| GET | `/available-slots?date=YYYY-MM-DD` | – | `availableSlotsSchema` | Free 30-min slots (`'HH:MM:SS'[]`). The date must be today up to 1 month ahead. |
| POST | `/appointments` | – | `createAppointmentSchema` | Book: find or create the patient (phone + name + birth year), then insert the appointment (transaction). 201 with only `{ appointment_date, appointment_time, status }`. 400 for invalid input, 409 if the slot was just taken or the phone already has 2 upcoming bookings, 429 over the rate limit. |
| POST | `/admin/login` | – | `loginSchema` | `{ token, admin }`, or 401 with the same message for an unknown user and a wrong password. |
| GET | `/admin/appointments?status=&search=&date_range=` | ✔ | `listAppointmentsSchema` | Appointments joined with patient name/phone/MRN, ordered by date and time. `date_range` ∈ today, tomorrow, week (Mon–Sun), month, upcoming, previous. |
| GET | `/admin/appointments/:id` | ✔ | `appointmentIdParamSchema` | One appointment with its patient, or 404. |
| PATCH | `/admin/appointments/:id/confirm` | ✔ | same | Pending → Confirmed, while the appointment's day hasn't ended. Otherwise 409. |
| PATCH | `/admin/appointments/:id/cancel` | ✔ | same | Pending or Confirmed → Cancelled. Otherwise 409. |
| PATCH | `/admin/appointments/:id/complete` | ✔ | same | Pending, Confirmed or NoShow → Completed, once the appointment has started. Otherwise 409. |
| PATCH | `/admin/appointments/:id/no-show` | ✔ | same | Pending, Confirmed or Completed → NoShow, once the appointment has started. Otherwise 409. |
| DELETE | `/admin/appointments/:id` | ✔ | same | Hard delete. |
| GET | `/admin/patients?search=` | ✔ | `listPatientsSchema` | Patients in registration order (`ORDER BY id`), `age` instead of `birth_year`, search over name, phone and MRN. |
| GET | `/admin/patients/:id` | ✔ | `patientIdParamSchema` | `{ patient, upcomingAppointments, pastAppointments }`. |
| GET | `/admin/patients/:id/export` | ✔ | `patientIdParamSchema` | `{ exported_at, patient, appointments }`: the patient as stored (`birth_year`, not `age`) and every appointment, for a data-access request. Logged as `patient.export`. 404 (nothing logged) for an unknown id. |
| GET | `/admin/audit-log?patient_id=&appointment_id=&limit=` | ✔ | `listAuditLogSchema` | `admin_audit_log`, newest first. `limit` 1–500, default 100. |

The status actions follow `STATUS_TRANSITIONS` in `appointmentAdmin.service.ts` (one table: target status, allowed `from` statuses, time rule). `changeAppointmentStatus()` first runs the end-of-day sweep (so the answer never depends on an earlier read), then applies the table inside one `UPDATE … WHERE id = $1 AND status = ANY($3) [AND time rule] RETURNING *`; when no row matches, it reads the row only to answer 404 (no such id) or 409 (with the reason). **Cancelled is final.** Every successful status change and delete writes an `admin_audit_log` row in the same statement; a refused one (404/409) writes nothing. The dashboard disables the same options, as UX only. Admin responses name their columns (`APPOINTMENT_FIELDS` in `constants/appointment.constants.ts`), never `*`, so a new column is only sent once someone adds it there.

## 5. Database (`backend/src/db/migrations/`)

The schema is the sum of the migrations, applied in order by `runMigrations` and recorded in `schema_migrations (name, checksum, applied_at)`. Forward-only: undo something by writing a new migration.

| Table | Columns | Notes |
|---|---|---|
| `admins` | id, username (unique), password_hash (bcrypt), created_at, updated_at | Created only by `seed.ts`. |
| `patients` | id, medical_record_number (unique), first_name, last_name, phone, birth_year, gender (`Male`/`Female`), email?, created_at, updated_at | **`unique_patient_identity`** on (phone, lower(first_name), lower(last_name), birth_year): one phone can hold a whole family, but the same person only once. CHECKs: phone `^\+[0-9]{10,15}$`, birth_year 1900–2100, names not blank, email not `''`. |
| `admin_audit_log` | id, admin_id, admin_username (copied), action, appointment_id?, patient_id?, from_status?, to_status?, created_at | **No foreign keys**: history outlives the admin, appointment or patient it mentions. CHECKs: `check_audit_action` (the six `AUDIT_ACTIONS`), `check_audit_target` (appointment actions name the appointment and patient, an export the patient). **Append-only**: a trigger makes `UPDATE`/`DELETE` raise `P0001` (`TRUNCATE`, used by the tests, doesn't fire row triggers). |
| `appointments` | id, patient_id → patients (**ON DELETE RESTRICT**), appointment_date `DATE`, appointment_time `TIME`, visit_reason? (max 255), notes?, status (Pending, Confirmed, Completed, Cancelled, NoShow; default Pending, NOT NULL), created_at, updated_at | CHECK `check_appointment_slot`: time 10:00–17:30 on :00 or :30. |

All `created_at`/`updated_at` are `NOT NULL`, and `updated_at` is set by the `set_updated_at()` trigger on every UPDATE (the services don't touch it).

- **`unique_active_appointment`**: a partial unique index on `appointments (appointment_date, appointment_time) WHERE status IN ('Pending', 'Confirmed')`. This is the double-booking guard. A slot frees up again once its appointment is Cancelled, Completed or NoShow. Services catch it by constraint name and return 409.
- **MRN** = `'HS-' || clinic year || '-' || lpad(id, 4, '0')`, built in the same `INSERT` from the row's own `nextval`/`currval`, so it can't race or drift from the id. The year is passed in from `getClinicNow()`, not the DB's `now()`. A returning patient's booking still uses up a sequence value, so MRNs can have gaps (cosmetic).
- **Indexes**: `idx_appointments_date`, `idx_appointments_patient`. `medical_record_number` is indexed through its `UNIQUE` constraint, and lookups by phone use `unique_patient_identity` (phone is its first column).
- **DATE handling**: `db.ts` sets the pg type parser for OID 1082 to return the raw `'YYYY-MM-DD'` text. pg's default builds a JS `Date` at server-local midnight, which serialized a day early on a UTC+ machine. `TIME` already comes back as `'HH:MM:SS'`. Timestamps are `TIMESTAMPTZ` (real instants).
- The date and time are stored as clinic-local wall-clock values without a zone, which is fine for a single clinic.

## 6. Business rules

| Rule | Where |
|---|---|
| Open 10:00–18:00, 30-min slots (last one 17:30). A booking must use one of these times | `CLINIC_SLOT_TIMES` in `generateSlots.ts`, used by the slots and the booking validator; DB `check_appointment_slot` as the backstop |
| Closed Saturday and Sunday | `clinicTime.ts` `CLOSED_WEEKDAYS`, used by the slots and the booking validator |
| Book only in the future, and at most "same day next month" (clamped to the month's last day: 31 Jan → 28/29 Feb) | `appointment.validator.ts`, `general.validator.ts`, `clinicTime.getMaxBookableDate()` |
| Today's slots exclude times that have passed | `generateAvailableSlots` |
| Slots count as taken only while their appointment is Pending or Confirmed | slot query + the partial index |
| Same patient = same phone + first name + last name (case-insensitive) + birth year (Q1); anything else is a new patient. A returning patient's new email replaces the old one; an empty email keeps it | `createAppointmentService` (`INSERT … ON CONFLICT … DO UPDATE`) + `unique_patient_identity` |
| At most **2 upcoming** (Pending/Confirmed, not started) bookings per phone, counted over every patient on it (Q3). An advisory lock per phone makes the count race-safe | `assertBookingCapNotReached` in `booking.service.ts` |
| Per-IP limits: booking 10/hour, slots 120/15 min, failed logins 10/15 min | `routes/*.routes.ts` + `limitRequests` |
| Phones are stored as `+` and 10–15 digits: `00` becomes `+`, spaces, dashes, dots and `(0)` are dropped, a number without a country code is rejected | `utils/phone.ts`, `validators/common.ts`, DB `check_phone_format` |
| After an appointment's **day** has ended: Confirmed → NoShow, Pending → Cancelled (Q2). Applied lazily before each admin read and each status change (no cron), so a patient in the chair is never flagged | `closeFinishedDays` |
| Allowed status changes, incl. "complete/no-show only once started" and "confirm only while the day lasts" | `STATUS_TRANSITIONS` |
| Age = clinic's current year − `birth_year`, computed per query and never stored | `patient.service.ts` |
| Every admin status change, delete and patient export is logged (who, what, from/to status, when), atomically with the change itself | `changeAppointmentStatus`, `deleteAppointmentService` (one statement each, data-modifying CTE), `exportPatientService` (transaction) |
| Patient profile split by date **and** time: past = the start time has arrived | `listAppointmentsByPatientIdService` (`hasAppointmentDateTimePassed`) |

**Clinic time.** `getClinicNow()` returns a `Date` whose *local* fields equal the current Zurich wall-clock time (made with `toLocaleString` and parsed back). Compare it only with dates built from local fields (`new Date(y, m-1, d)`). The trick can misread during the *server's own* DST change; Render runs in UTC, so it isn't affected.

## 7. Frontend ↔ API

- `bookappointment.js` loads `GET /available-slots` whenever the date changes, then sends `POST /appointments` with only the fields the schema accepts. Phone: `buildFullPhone()` mirrors `normalizePhone()` (spaces, dashes and `(0)` allowed; a number typed with `+` or `00` is taken as is, otherwise the country-code `<select>` from `countryCodes.js` goes in front). The date window is computed in **clinic time** (`Intl.DateTimeFormat` with `Europe/Zurich`), never with `toISOString()` (UTC). Its client-side checks (names ≥ 3 chars, phone `+` and 10–15 digits, weekday, today up to the same day next month) mirror the API and are UX only.
- `page/admin/`: `login.js` stores the JWT in `localStorage`. `admin-api.js` adds the Bearer header and redirects to login on 401; its `getToken()` drops a token whose `exp` has passed (read without verifying: only the API verifies), so an expired token never bounces between login and dashboard. `admin-common.js` holds the token guard, `escapeHtml()` and logout. The dashboard defaults to the **Upcoming** filter, and changing Status resets the Time filter to All. Row actions are a `<select>`, with options disabled by the current status. The patient profile's **Export data** button downloads `GET …/export` as `patient-<MRN>-export.json`.
- `API_BASE_URL` is hard-coded twice (`admin-api.js`, `bookappointment.js`) to `https://harmonysmiles.onrender.com/api`. Renaming the Render service means changing both.
- Every "Book an Appointment" nav link points to `bookappointment.html`. `contactus.html` is a non-functional form. `frontend/README.md`'s file list is stale; trust `git ls-files`.

## 8. Testing

| Suite | Files | Needs | What it covers |
|---|---|---|---|
| `npm test` | `src/**/*.test.ts` | nothing | slots, clinic time, zod schemas, config, HTTP answers that never reach a service (validation, auth, bad JSON, health, security headers, CORS, rate limits incl. proxy IPs, the client IP in the request log), `handle()` on a mini app, `containsPattern()` |
| `npm run test:db` | `src/**/*.db.test.ts` | Docker Postgres (`db:up`) | booking transaction, 409 on a taken slot, rebooking a cancelled slot, patient identity (Q1: family on one phone, case-insensitive names, normalized phones, email update), the clinic-year MRN, the trimmed booking response, the 2-booking cap (incl. family and a lock-proven race test), login, admin sessions (a deleted admin's token is refused, 8-hour expiry, a validly signed token with a bad payload), admin list/delete, every status-transition rule (incl. 404 vs 409), the end-of-day sweep (Q2, also before a status change), the exact fields of admin responses, `%`/`_` searched literally, the audit log (a row per change/delete/export, none for a refused one, survives the admin, append-only, its CHECKs, the list endpoint), the patient export, `withTransaction` on a dead connection (no crash, no listener left behind), patient profile split by time, patient order, the migrator (re-run, edited/deleted/failing migrations), every DB constraint |

- Time is frozen with `setNow(isoUtc)`, which fakes `Date` only. The default is `MONDAY_9AM_ZURICH` (Mon 2 March 2026, 09:00 Zurich).
- Known audit bugs are `it.fails('B…: <correct behavior>')`. They pass while the bug exists; after the fix, turn them into `it`. Currently: none.
- The DB suite resets with `TRUNCATE … RESTART IDENTITY` before each test, so ids and MRNs start at 1.
- Every test file builds a fresh app (`app = createApp()` in `beforeEach`), so rate-limit counters never leak between tests. `createApp({ corsOrigins, trustProxyHops, logger })` overrides `env` (and the silent logger) for tests.
- Why the suite looks like this: [build-guide Part 14](build-guide/14-tests-lint-and-ci.md).

## 9. Conventions and gotchas
- ESM + `nodenext`: relative imports end in `.js`. Run with `tsx` (dev) or `node dist` (prod), never `ts-node`.
- `app.ts` exports `createApp()` and `server.ts` calls it once and listens. Keep that split so tests can build apps without opening a port. Routers are factories too: rate-limit counters live inside them.
- `TRUST_PROXY_HOPS` must equal the real number of proxies (1 behind Caddy). Too low: every visitor shares Caddy's IP and one rate limit. Too high: anyone can fake `X-Forwarded-For` and reset their limit.
- Rate-limit counters are in memory: correct for one API process. Several processes would need a shared store (e.g. Redis).
- `server.ts` binds to `'0.0.0.0'` explicitly. Without it, Render's port probe failed and the deploy timed out after ~15 min while the logs looked fine.
- Configuration is validated once, at import of `config/env.ts`, before anything else runs. A missing or short `JWT_SECRET` (or any missing `DB_*`) stops the server at startup with a list of every problem, never later inside a request.
- An idle DB connection that breaks is logged and replaced by the pool. The API keeps running (it used to `process.exit(1)`).
- Graceful shutdown: `SIGTERM`/`SIGINT` stops new connections, waits for in-flight requests, closes the pool, and exits. If that takes over 10 s, it exits with 1. (Windows can't deliver SIGTERM to a process, so the logic is covered by `shutdown.test.ts` with fakes; Ctrl+C in `npm run dev` exercises it for real.)
- `seed.ts` is outside `src/`, so it's never compiled or deployed. It and `migrate.ts` call `closePool()` so they can exit; graceful shutdown and the DB tests use it too.
- `withTransaction` rethrows the error that caused the rollback. If the `ROLLBACK` itself fails (a dead connection), the client is destroyed with `release(err)` instead of going back into the pool. While it holds a client it also listens for the client's `'error'` event: the pool doesn't for checked-out clients, and an unheard `'error'` crashes the process. Any new code that uses `getClient()` directly in the API needs the same listener.
- Admin login credentials (the `admins` table, created by the seed) are **not** the DB credentials (`DB_USER`). "Invalid username or password" against a working DB means the seed hasn't run against *that* DB.
- `auth.service` always runs `bcrypt.compare`, against a dummy hash for unknown users, so response timing doesn't reveal which usernames exist.
