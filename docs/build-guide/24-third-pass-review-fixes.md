# Part 24: Third-Pass Review Fixes (Stage 10)

A third review of the whole repository, after Stage 9, found 29 bugs and 20 security, reliability and clean-up items. Most were small. Two were verified on a real Postgres before anything was changed, and one of them would have stopped bookings after about two and a half years. This part goes through the fixes grouped by the idea each one teaches, not by audit ID. As in every stage, each behavior change got a test first.

## 1. A function that does more than its name says: `lpad` (B21)

The medical record number was built in SQL:
```sql
'HS-' || $7 || '-' || lpad(currval('patients_id_seq')::text, 4, '0')
```
`lpad(text, 4, '0')` pads `'42'` to `'0042'`. What the name doesn't say is that it also **cuts** text that is *longer* than 4 characters: `lpad('10000', 4, '0')` is `'1000'`. So patients 10000 to 10009 all got `HS-2026-1000`. The second of them broke the `UNIQUE` constraint on the MRN, an error nobody had mapped, so the booking failed with a 500. After that, about 9 in 10 new patients couldn't book.

The fix pads to *at least* 4 digits, but never fewer than the id has:
```sql
lpad(id::text, greatest(4, length(id::text)), '0')
```
The test sets the sequence to 9999 with `setval` and books two new patients. Without the fix, the second booking is a 500.

**Why it hid so long:** every booking that reaches the upsert uses a sequence value, even a returning patient's or one that later fails. At about 4,000 bookings a year that's two and a half years. A spammer could get there in days. Three documents had even said `HS-2026-10000` "can exist". Nobody had tried it.

**Lesson:** when a value can grow past a limit, write the test at the limit. `setval` makes "two and a half years from now" a one-line test.

## 2. Validate against the real type, not "a positive number" (B22)

Ids came from `z.coerce.number().int().positive()`. Postgres `SERIAL` is an `integer`: at most 2,147,483,647. `/admin/appointments/99999999999` passed validation, reached Postgres, and failed with `22003 integer out of range`: a 500, logged as a server error. `z.coerce.number()` also accepts `'1e3'`, `'0x10'` and `'+5'`, because it calls `Number()`.

One shared schema in `validators/common.ts` now checks the *text* first, then the range:
```ts
export const dbId = (name: string) =>
  z.string()
    .regex(/^[1-9][0-9]*$/, `${name} must be a positive whole number`)
    .transform(Number)
    .pipe(z.number().max(MAX_DB_ID, `${name} must be at most ${MAX_DB_ID}`));
```
**Why regex first:** a URL segment is text. Deciding what text you accept, and only then converting it, is stricter than converting whatever arrives and checking the number. `.pipe()` hands the transformed value to a second schema.

## 3. One statement, many writers: the sweep's audit rows (B26)

The end-of-day sweep (Part 18) turns yesterday's Confirmed into NoShow and Pending into Cancelled. It changed statuses without an `admin_audit_log` row, so the log couldn't explain those changes. The table couldn't even hold such a row: `admin_id` and `admin_username` were `NOT NULL`, and no admin did this.

**Migration 0005** makes both columns nullable, adds the action `appointment.auto-close`, and adds a CHECK that keeps NULL for that one action only:
```sql
CHECK (CASE WHEN action = 'appointment.auto-close'
         THEN admin_id IS NULL AND admin_username IS NULL
         ELSE admin_id IS NOT NULL AND admin_username IS NOT NULL END)
```
Dropping `NOT NULL` alone would have let a buggy admin action lose its "who". The CHECK keeps that guarantee for everything else.

The sweep itself became a data-modifying CTE (Part 22), so the change and its log rows are one statement:
```sql
WITH finished AS (
  SELECT id, status FROM appointments
  WHERE status = ANY($2) AND appointment_date < $1
  FOR UPDATE
), closed AS (
  UPDATE appointments a SET status = CASE finished.status WHEN 'Confirmed' THEN 'NoShow' ELSE 'Cancelled' END
  FROM finished WHERE a.id = finished.id
  RETURNING a.id, a.patient_id, finished.status AS from_status, a.status AS to_status
)
INSERT INTO admin_audit_log (action, appointment_id, patient_id, from_status, to_status)
SELECT $3, id, patient_id, from_status, to_status FROM closed
```
**Why `FOR UPDATE`:** two dashboards loading at the same moment both run the sweep. Without the lock, both could read the same stale rows and log each change twice. With it, the second statement waits for the first, then Postgres re-checks the `WHERE` on the new row versions. The rows are no longer Pending or Confirmed, so the second sweep changes and logs nothing. The test fires two requests with `Promise.all` and expects exactly one row per appointment.

**Why `finished.status` and not `a.status` for `from_status`:** in `RETURNING`, `a.status` is already the *new* value.

The export now runs the sweep first too (B23), so the file a patient receives says the same as the screen.

## 4. Time limits on the database (R11)

Nothing limited how long a query, a lock wait or an open transaction could last. One stuck statement would hold its connection and its locks, and every request behind it would wait, including bookings waiting on a phone's advisory lock (Part 19). `pg` passes these options to Postgres for each new connection:
```ts
statement_timeout: 10_000,
lock_timeout: 5_000,
idle_in_transaction_session_timeout: 10_000,
```
A timeout raises `57014` (statement) or `55P03` (lock). `errorMiddleware` answers both with **503 "try again"**: nothing is broken, the server was busy. The migration CLI turns the first two off for its own session, because a migration may legitimately run long, and a second migrator should *wait* for the first one's lock.

**Why the client side doesn't do this:** a timer in Node only stops *waiting*. The query keeps running in Postgres and keeps its locks. A server-side timeout really ends it.

## 5. Who gets the blame: 400 or 500 (B27)

Stage 3 turned every CHECK violation (`23514`) into a 400, "a value is not allowed". That was right for CHECKs on what a client sends (the slot grid, the phone format), and wrong for CHECKs on what the *server* writes. If someone added a status action without the migration that extends `check_audit_action`, the admin would see a 400 blaming them, logged only as a warning. Now only constraints listed in `CLIENT_INPUT_CHECKS` are a 400; any other CHECK is a 500 and an error in the log.

The compiler helps too: the action string is typed as `AuditAction`, so `` `appointment.${action}` `` for an action missing from `AUDIT_ACTIONS` doesn't compile.

## 6. What the logs and the browser keep (S15, S16)

Logs are copied, shipped and kept for a long time, so personal data doesn't belong in them. Two leaks:
- The request line logged the full URL, including `?search=Meier` or a phone number. Now it logs only the path.
- An unexpected `DatabaseError` was logged whole, and its `detail` repeats the row: `Key (phone)=(+41791234567) already exists`. Now the log gets `code`, `constraint`, `table`, the message and the stack. That's enough to find the bug without the data.

Admin responses had no `Cache-Control`, so a browser could keep patient data on disk, for example on a shared computer at reception. `Cache-Control: no-store` is now set on every `/api/admin/*` response, login included (it returns a token).

## 7. Fail closed (S18) and pin what you depend on (R12)

`NODE_ENV` defaulted to `development`. A production server that forgot to set it would allow any CORS origin and let `db:reset` run. That is *failing open*: a forgotten setting gives the least safe behavior. Now `NODE_ENV` is required, and startup stops with a clear message without it. `.env.example` sets `development`, and the test configs set `test`.

The Node version wasn't pinned anywhere, although `process.loadEnvFile` needs Node 20.12+. Now `package.json` has `"engines": { "node": ">=24" }` and `backend/.nvmrc` says `24`, and CI reads its Node version from that same file (`node-version-file`), so there's one place to change it.

## 8. Decisions the owner made (Q8–Q13)

- **Names (Q8):** at least 1 character after trimming, not 3. "At least 3" refused real names such as Li, Wu and Ng. The DB already refused blank names. Validators should encode real rules, not guesses about what looks plausible.
- **The stored email stays (Q11, S12):** phone, name and birth year are not secrets. With `DO UPDATE SET email = EXCLUDED.email`, anyone who knew them could replace a patient's email with a public booking, and in v2 the notifications would go to them. The upsert now does a **no-op update**, `DO UPDATE SET email = patients.email`. **Why not `DO NOTHING`?** Because `DO NOTHING` returns no row from `RETURNING`, and the booking needs the patient's id. The cost: the no-op update still writes a row version, so the trigger bumps `updated_at`.
- **Neutral cap message (Q12, S19):** "this phone already has 2 upcoming appointments" told anyone whether a phone belongs to a patient with visits coming up. Now: "We could not book this appointment online. Please call the clinic to book it." Like the login's single "invalid username or password", an answer shouldn't reveal more than the person asking needs.
- **1 hour of notice (Q10, B28):** the 10:00 slot could be booked at 09:59:59. One constant, `MIN_BOOKING_NOTICE_MINUTES`, and one function, `isTooLateToBook()`, used by both the slot list and the booking validator. They can't disagree, so the form never offers a slot the API would refuse.
- **Endpoints (Q13, D11):** `GET /admin/appointments/:id` had no caller, so it's gone. `GET /admin/audit-log` stays: it's the clinic's tool for nFADP questions, and v2 gives it a page.

## 9. The frontend, where a fix needed it (B24, S17, D10)

- **Notes (B24):** patients could write up to 1,000 characters of notes, possibly health information, and no admin page showed them. Collecting data nobody reads goes against data minimization (nFADP). The dashboard and the profile now show them under the visit reason, escaped like every other patient-typed text.
- **The profile's id (S17):** `patient-profile.html?id=5/export` put `5/export` into the API path, so whoever opened such a link would call the export endpoint and write an audit row they never chose. The page now accepts only `/^[1-9][0-9]*$/`. A value that goes into a URL path needs the same care as a value that goes into SQL.
- **One copy of everything (D10):** `API_BASE_URL` lives in `page/config.js`, and the badges, date formatting and error box helpers live in `admin-common.js`. Each page has one `#pageError` box, so one `showError()` serves all of them.

## 10. Clean-up: derive, delete, rewrite (D8, D9, T6–T8)

- **Derived, not repeated (D9):** `LoginInput` and `AdminIdentity` come from their zod schemas, like `CreateAppointmentDTO` in Part 23. The active statuses are one `ACTIVE_STATUSES` constant. The login's dummy hash was a hard-coded `$2b$10$…`, whose cost (10) silently had to match the seed's. If they differed, an unknown username would answer at a different speed, and the timing protection from Part 08 would stop working. Now both use `BCRYPT_ROUNDS`, and the dummy is hashed at startup.
- **Deleted (D8):** a `redact` rule for headers the serializers never log, `AppError`'s default status, an unused `isProduction`, a migration hint for databases that no longer exist, an alias type, and the HTTP response shape that `loginService` built (a service returns data; the controller decides the HTTP answer).
- **Docs (T6, T8):** the review found documents that disagreed with the code. The cause was structural: about 360 KB of Markdown for about 2,100 lines of TypeScript, with every stage editing four or five documents. The fixes: ARCHITECTURE's file map is now folder-level (single files change too often), the outdated build-guide parts start with a one-line "Since Part NN" note, and code comments explain *why* instead of telling history ("before Stage 5 this…"). Unused frontend files and five unused images (about 7.7 MB) were deleted (Q14). Renaming the misspelled files waits for the frontend pass, because they're a collaborator's files.

## What's left

S13, S14 and R13 belong to the VPS setup (Stage 0b): the proxy hop count, separate DB roles for migrations and the API, and a seed built into the production image. B29 (public holidays and closures), R14–R16 and S20 wait for v2.

Result: 81 fast tests and 74 DB tests, lint and typecheck clean.
