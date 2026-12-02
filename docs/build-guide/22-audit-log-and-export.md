# Part 22: Audit Log and Patient Export (Stage 8)

The clinic stores health-related text: why someone is coming (`visit_reason`) and their notes. Under Swiss data protection law (nFADP) that's *sensitive* personal data, which brings two duties this part covers:

1. **Accountability:** be able to say *who* changed or handed out a patient's data, and *when*.
2. **Right of access:** a patient may ask for everything stored about them, and the clinic must be able to hand it over.

Stage 8 was scoped by the owner: the **audit log** and the **export** now; deleting a patient, verified DB TLS, backups and EU hosting wait for v2 (the real clinic). There are no real patients yet, so nothing is lost by waiting.

## 1. The table: what a log row needs

```sql
CREATE TABLE admin_audit_log (
  id SERIAL PRIMARY KEY,
  admin_id INTEGER NOT NULL,
  admin_username VARCHAR(50) NOT NULL,
  action VARCHAR(30) NOT NULL,          -- 'appointment.confirm', 'patient.export', ...
  appointment_id INTEGER,
  patient_id INTEGER,
  from_status VARCHAR(20),
  to_status VARCHAR(20),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ...
);
```
Three decisions that look odd until you see the reason:

**No foreign keys.** Everywhere else, a foreign key protects you: an appointment can't point at a patient who doesn't exist. A log is different: it's **history**, and history must outlive what it describes. With `appointment_id REFERENCES appointments`, deleting an appointment would either be refused (`RESTRICT`) or delete its log rows (`CASCADE`). The rows you most need after a deletion ("who deleted it, and what state was it in?") would be the ones you lose.

**The username is copied.** For the same reason, `admin_username` is a copy, not a lookup. If the admin account is later deleted, the log still says who acted.

**`created_at` uses the DB's `now()`.** The project rule is "no DB `now()` for business rules", because those need *clinic-local* time. A log timestamp isn't a rule; it's an instant (`TIMESTAMPTZ`), and the database clock is the right one for it, like `created_at` everywhere else.

`SERIAL`, not `BIGSERIAL`: pg returns `bigint` values as **strings** in JavaScript (a JS number can't hold every 64-bit integer exactly), and two billion log rows is more than this clinic will ever write.

Two CHECKs keep the rows meaningful: `check_audit_action` allows only the six known actions, and `check_audit_target` makes every action name what it was about (an appointment action needs the appointment and the patient; an export needs the patient).

## 2. Append-only, enforced by the database

A log that can be edited proves nothing. So the database itself refuses changes:
```sql
CREATE FUNCTION forbid_audit_log_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_log is append-only: % is not allowed', TG_OP;
END;
$$;

CREATE TRIGGER admin_audit_log_append_only BEFORE UPDATE OR DELETE ON admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_audit_log_change();
```
A `BEFORE` trigger runs before each row is changed. Raising an exception aborts the whole statement, so the change never happens (error code `P0001`, `raise_exception`). `TG_OP` says which operation was tried.

Two honest limits:
- `TRUNCATE` doesn't fire *row* triggers, so the tests can still empty the table between runs. A `BEFORE TRUNCATE` statement trigger would close that too.
- The API connects as the table's **owner**, and an owner can drop the trigger. Real tamper-proofing means the API connects as a second role that may only `INSERT` and `SELECT` on this table. That's on the v2 list.

## 3. The change and its log row in ONE statement

The important property: **a change can't happen without its log row, and a refused change leaves no row.** Two separate statements could break that: the `UPDATE` succeeds, then the process crashes before the `INSERT`. A transaction would fix it. But Postgres can do it in a single statement, with a **data-modifying CTE** (Common Table Expression, the `WITH … AS (…)` syntax):

```sql
WITH previous AS (
  SELECT id, status FROM appointments WHERE id = $1 FOR UPDATE
), updated AS (
  UPDATE appointments a SET status = $2
  FROM previous
  WHERE a.id = previous.id AND a.status = ANY($3::text[]) AND <time rule>
  RETURNING a.id, a.patient_id, ..., a.status, previous.status AS from_status
), logged AS (
  INSERT INTO admin_audit_log (admin_id, admin_username, action, appointment_id, patient_id, from_status, to_status)
  SELECT $4::int, $5::text, $6::text, id, patient_id, from_status, status FROM updated
)
SELECT <appointment columns> FROM updated
```
Read it top to bottom, like a pipeline:
- **`previous`** reads the current status, which the log needs as `from_status`. `RETURNING` in an `UPDATE` only sees the *new* values, so the old one must be read first. `FOR UPDATE` locks the row: a concurrent request for the same appointment waits, so the status read here is the one this `UPDATE` actually changes.
- **`updated`** is the same rule-checked `UPDATE` as in Part 18 (the rules are in the `WHERE`). If a rule is broken, it returns **zero rows**.
- **`logged`** inserts one log row *per row `updated` returned*. Zero rows updated means zero rows logged, with no `if` needed anywhere.
- The final `SELECT` returns the appointment to the API, exactly as before.

A statement is always atomic in Postgres: all of it happens, or none of it. Note that `logged` is never referenced by the final `SELECT`. Postgres runs data-modifying CTEs **anyway**, which is exactly what we want here.

`$4::int, $5::text`: inside `INSERT … SELECT`, Postgres can't always guess a parameter's type from where it ends up, so the casts state it.

The delete uses the same idea in its simplest form:
```sql
WITH deleted AS (DELETE FROM appointments WHERE id = $1 RETURNING id, patient_id, status)
INSERT INTO admin_audit_log (...) SELECT $2::int, $3::text, 'appointment.delete', id, patient_id, status FROM deleted
RETURNING appointment_id
```
No row returned means no such appointment, so the API answers 404, and nothing was logged.

## 4. The export: right of access

`GET /admin/patients/:id/export` returns everything stored about one patient:
```json
{ "exported_at": "…", "patient": { "birth_year": 1990, … }, "appointments": [ … ] }
```
- **The stored values, not the dashboard's view.** The dashboard shows `age`; the database stores `birth_year`. A data-access answer must show what is *stored*.
- **Exporting is logged too.** Reading isn't harmless when the data leaves the system: an export is exactly the event you'd want on record. It runs in a transaction (Part 06's `withTransaction`): read the patient (404 rolls everything back, so nothing is logged), read the appointments, insert the log row. `exported_at` is that log row's own `created_at`, so the file and the log agree to the microsecond.
- The patient profile has an **Export data** button. The browser turns the JSON into a file with a `Blob` and a temporary download link (`URL.createObjectURL`), named after the patient's MRN.

## 5. Reading the log

`GET /admin/audit-log` lists rows newest first, optionally for one `patient_id` or `appointment_id`, at most `limit` (default 100, maximum 500, so one request can't pull years of history). It's ordered by `created_at DESC, id DESC`: the `id` breaks ties between rows written in the same transaction, which share the same `now()`.

## 6. Who is "the admin"? (`actorOf`)

The services need to know who's acting. `authMiddleware` (Part 20) already puts the admin, as the database knows them, on `req.admin`. The controllers pass it on:
```ts
const actorOf = (req: Request): AdminActor => {
  if (!req.admin) throw new Error('req.admin missing on a protected route');
  return req.admin;
};
```
On a protected route this can't be missing, so if it ever is, that's a server bug: a plain `Error` (500), not an `AppError` that blames the client.

**Takeaway:** an audit log is only worth something if it's *complete* (every change, atomically, including the refused ones that must leave no trace) and *unchangeable* (append-only, no foreign keys to cascade away). Both properties are enforced by the database, not by the API remembering to be careful.
