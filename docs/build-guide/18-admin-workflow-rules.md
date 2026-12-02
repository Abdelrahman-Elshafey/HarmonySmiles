# Part 18 — Admin Workflow Rules (Stage 5)

Part 10 gave the admin four buttons: confirm, cancel, complete, no-show. Each one set a status, from **any** status. The dashboard greyed out the nonsense options (you couldn't click Cancel on a Completed appointment), but the API itself would do it for anyone who sent the `PATCH` by hand (audit B6). This part moves the rules into the server, makes them impossible to race, and fixes when the automatic NoShow fires.

## 1. The frontend is not a security boundary

A disabled `<option>` is a hint to a well-behaved browser. Anyone can open the browser's dev tools, or use `curl`, and send:
```
PATCH /api/admin/appointments/42/cancel
```
The API must assume the client is compromised, and enforce every rule itself. That's already the rule for input validation (zod), and it applies just as much to *business* rules like "a completed visit can't be cancelled". The dashboard keeps its disabled options, but only to save the admin a pointless click.

## 2. A state machine, written as a table

An appointment's status is a small **state machine**: a fixed set of states, and a fixed set of allowed moves between them. The clearest way to write one down is as data, not as a pile of `if`s scattered over four functions:
```ts
export const STATUS_TRANSITIONS: Record<StatusAction, Transition> = {
  confirm:   { to: 'Confirmed', from: ['Pending'],                         when: 'dayNotOver', verb: 'confirm' },
  cancel:    { to: 'Cancelled', from: ['Pending', 'Confirmed'],                                verb: 'cancel' },
  complete:  { to: 'Completed', from: ['Pending', 'Confirmed', 'NoShow'],  when: 'started',    verb: 'complete' },
  'no-show': { to: 'NoShow',    from: ['Pending', 'Confirmed', 'Completed'], when: 'started',  verb: 'mark as no-show' },
};
```
Read it as a sentence per row: *"complete moves an appointment to Completed, from Pending, Confirmed or NoShow, once it has started."* Some choices worth seeing:
- **Cancelled is final.** It appears in no `from` list. A cancelled slot may already belong to someone else.
- **complete ↔ no-show** may replace each other, so an admin can fix a wrong click without a database console.
- **Pending can be completed.** If the clinic forgot to confirm and the patient came anyway, the visit still happened.
- **Confirm only while the day lasts.** Confirming last week's appointment is meaningless.

Adding a rule later means editing one row, and the table doubles as documentation: ARCHITECTURE.md describes it, and the dashboard mirrors it.

## 3. Check-then-write is a race; put the rule in the `WHERE`

The old `complete` did three steps:
```ts
const appt = await query('SELECT * FROM appointments WHERE id = $1', [id]);   // 1. read
if (!hasAppointmentDateTimePassed(appt.date, appt.time)) throw …;            // 2. check in JS
await query(`UPDATE appointments SET status = 'Completed' WHERE id = $1`, [id]); // 3. write
```
Between 1 and 3, another request can change the row: a second admin cancels it, and your `UPDATE` then overwrites the cancellation with "Completed". This is a **TOCTOU** bug (*time of check to time of use*), and it's audit B7.

The fix is to let the database check and write in **one statement**. An `UPDATE` with the rules in its `WHERE` only touches a row that passes them, at the moment it writes:
```sql
UPDATE appointments SET status = $2
WHERE id = $1
  AND status = ANY($3::text[])                                         -- the allowed "from" list
  AND (appointment_date < $4 OR (appointment_date = $4 AND appointment_time <= $5))  -- has started
RETURNING *
```
Postgres locks the row while it updates it, so two of these can't interleave: the second one sees the first one's result and simply matches nothing. `ANY($3::text[])` passes the whole `from` list as **one** parameter: pg sends a JavaScript array as a Postgres array, so the SQL stays fully parameterized.

**404 or 409?** When no row came back, we don't yet know why. So *only on that failure path* we read the row once, and explain:
```ts
if (!appointment)                       → 404 'Appointment not found'
if (!rule.from.includes(status))        → 409 'Cannot cancel an appointment that is Completed'
if (rule.when === 'started')            → 409 '… before its scheduled date and time'
otherwise                               → 409 '… whose day has already passed'
```
That read can't cause a wrong *write*, because nothing is written after it; at worst the message describes a status that changed a millisecond later. The success path is still a single round trip.

**A catch that became dead code.** Part 10's `confirm` caught `unique_active_appointment`, because re-confirming an old Cancelled appointment moved it back into the index's `WHERE status IN ('Pending', 'Confirmed')`, where its slot might be taken. Now confirm starts only from Pending, which is already inside the index, so the row never enters it and can't collide. The catch was removed rather than left "just in case": code that can't run misleads the next reader about what can happen.

## 4. When does an appointment become NoShow? (Q2)

The old sweep flipped Pending and Confirmed appointments to NoShow as soon as their **start** time passed. At 10:01 the 10:00 patient, sitting in the chair, was a NoShow (B5). It also called unconfirmed Pending appointments "no-shows", although the clinic never promised them anything. The owner decided:

> **After the appointment's day has ended: Confirmed → NoShow, Pending → Cancelled.**

One `UPDATE` with a `CASE` does both:
```sql
UPDATE appointments
SET status = CASE status WHEN 'Confirmed' THEN 'NoShow' ELSE 'Cancelled' END
WHERE status IN ('Pending', 'Confirmed') AND appointment_date < $1   -- $1 = clinic "today"
```
During the day, the admin closes appointments by hand (complete or no-show). The sweep only tidies what was left open when the day is over.

**Why still lazy (no cron)?** The sweep runs right before each admin read. The admin is the only one who sees statuses, so the result is always there when someone looks, with no scheduler process to deploy and monitor. Because of the `WHERE`, it changes rows only once per finished day; on most reads it matches nothing. If a report or a reminder email ever needs the statuses without an admin read, that's when a scheduled job earns its place.

## 5. Two small ones

- **Past or upcoming? Use date *and* time (B12).** The patient profile split on date only, so at 15:00 today's 09:00 appointment was "upcoming". It now uses `hasAppointmentDateTimePassed(date, time)`, the same helper the time rules use: one definition of "has started" across the app.
- **Sort by what you mean (B10).** Patients were ordered by `medical_record_number`, a **text** column. Text sorts character by character, so `HS-2026-10000` comes before `HS-2026-9999` (`1` < `9`). The intent was "registration order", and that is simply `ORDER BY id`. The test inserts exactly those two MRNs to prove it.

## The last `it.fails`

B6 was the last known-bug test from Part 14. It's a normal `it` now, joined by tests for every row of the table: Cancelled is final, confirm only from Pending and not after the day, complete ↔ no-show corrections, 404 vs 409, the sweep's two outcomes, and that the sweep leaves a status the clinic set alone. The suite now has no expected failures: every known bug in the plan's first five stages is fixed and guarded by a test.
