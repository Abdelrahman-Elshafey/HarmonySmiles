# Part 17 — Booking Correctness (Stage 4)

Part 06 built the booking endpoint, and it worked for the happy path. The audit found what happens off that path: an impossible date becomes a 500, a 10:15 booking overlaps two patients, a mother who books for her son with the family phone gets the son's appointment filed under her name. This part fixes all of that. The common thread: **every rule needs exactly one home, and the API must check it before the database has to.**

## 1. Real dates only: the round-trip check

JavaScript's `Date` never says "that date doesn't exist". It quietly moves the extra days forward:
```ts
new Date(2026, 1, 31) // month 1 = February → Tue 3 March 2026
```
The old validator only checked the *shape* (`\d{4}-\d{2}-\d{2}`), so `2026-02-31` passed. Postgres then refused it, and the patient got a 500 (audit B2).

The fix is a **round-trip**: build the date, then read it back. If the year, month and day you get out aren't the ones you put in, the input was impossible:
```ts
export const parseISODate = (value: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  const roundTrips = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  return roundTrips ? date : null;
};
```
This handles leap years for free (2024-02-29 is real, 2025-02-29 isn't) with no calendar logic of our own.

**Why one helper (audit D1).** "Split on `-` and call `new Date`" was written four times: two validators, the slot generator and `hasAppointmentDateTimePassed`. Four copies means four places to forget the round-trip. Now `parseISODate()` in `clinicTime.ts` is the only date parser, and the zod piece that uses it lives in `validators/common.ts`:
```ts
export const isoDate = (requiredMessage: string) =>
  z.string({ error: requiredMessage })
    .refine((value) => parseISODate(value) !== null, 'Date must be a real date in YYYY-MM-DD format');
```
The value stays a `'YYYY-MM-DD'` **string** (the project rule): we parse it only to *check* it and to compare days, never to store it.

## 2. Real slots only: one source of truth

The validator accepted any `HH:MM:SS` (B1). A 10:15 booking overlaps the 10:00 and 10:30 patients, and `unique_active_appointment` can't see that, because it only compares *equal* times.

The slot generator already knew the right list. So instead of writing the rule a second time (a regex for "10:00–17:30 on :00 or :30" that could drift from the generator), the generator now **exports** its list, and the validator accepts only those values:
```ts
// generateSlots.ts
export const CLINIC_SLOT_TIMES: readonly string[] = SLOT_START_MINUTES.map(toTime); // '10:00:00' … '17:30:00'

// appointment.validator.ts
appointment_time: z.string({ error: 'Appointment time is required' })
  .refine((time) => CLINIC_SLOT_TIMES.includes(time), {
    message: 'Time must be a clinic slot: 10:00:00 to 17:30:00, every 30 minutes',
  }),
```
If the clinic ever opens at 09:00, you change `CLINIC_OPEN_HOUR` once, and the slots, the validator and the tests all follow. (The DB `CHECK` from Part 16 would need a new migration too: that's the price of a backstop, and worth it.)

## 3. Limits that match the columns

`visit_reason` allowed 500 characters in zod but the column is `VARCHAR(255)`; `email` had no limit at all against `VARCHAR(100)` (B3). Since Part 16 the DB turns "too long" into a 400, but the message ("A value is too long") doesn't say *which* value. Now each `max()` equals its column, with a comment saying so, and the HTML form's `maxlength`s match as well, so the patient can't even type the 256th character.

Two layers, two jobs: **the validator gives the good message; the database guarantees the data.**

## 4. One phone, one spelling: normalization

To a computer, `+41 79 123 45 67`, `0041791234567` and `+41791234567` are three different strings, so they used to be three different patients (B8). The cure is a **canonical form**: decide one way to write the value, and convert everything to it *before* you store or compare it.

```ts
export const normalizePhone = (raw: string): string => {
  const compact = raw
    .trim()
    .replace(/\(0\)/g, '')      // '+41 (0)79…': the trunk 0 is only dialled inside the country
    .replace(/[\s().-]/g, '');  // spaces, brackets, dots, dashes
  return compact.startsWith('00') ? `+${compact.slice(2)}` : compact;
};
```
The canonical form is `+` and digits: the shape of **E.164**, the international phone format. In zod, normalization runs first and the check second, with `transform` and `pipe`:
```ts
export const phone = z.string({ error: 'Phone number is required' })
  .transform(normalizePhone)
  .pipe(z.string().regex(PHONE_PATTERN, 'Phone must include the country code, e.g. +41 79 123 45 67'));
```
A number without a country code (`079 123 45 67`) is now **rejected** instead of guessed at. Is it Swiss? Italian? Guessing wrong attaches a booking to a stranger. The frontend always sends `+<country code><number>`, so only hand-made API calls see that message.

**Honest limits.** This is shape normalization, not real phone parsing. It can't know that `+41 079…` (a local 0 typed after the country code) is the same as `+41 79…`, because some countries keep that 0. A library like `libphonenumber-js` knows every country's rules; it's a good candidate for the real-clinic v2.

## 5. Who is the patient? Identity, decided by the owner (Q1)

The first version said *same phone = same patient* and threw away everything else the second booker typed (B4). That merges families, and it lets anyone who knows your number book under your name. The owner decided:

> **Same phone + same first name + same last name + same birth year = the same patient. Anything else is a new patient.**

Turning that sentence into a database rule takes three new ideas.

**An expression index.** A unique index doesn't have to be on plain columns; it can be on *expressions*:
```sql
CREATE UNIQUE INDEX unique_patient_identity
  ON patients (phone, lower(first_name), lower(last_name), birth_year);
```
`lower()` makes `ANNA MEIER` and `Anna Meier` the same person, while the row still stores whatever spelling the first booking used. Because `phone` is the index's first column, Postgres can also use it for a lookup by phone alone, so the old `UNIQUE(phone)` index isn't missed.

**A migration that changes data, not just structure.** `0003_patient_identity` drops `UNIQUE(phone)`, then converts old rows (`0041…` → `+41…`) *before* it tightens the phone `CHECK` to require the `+`. Order matters: adding the `CHECK` first would fail on the old rows, and the whole migration would roll back (Part 16's one-transaction rule doing its job).

**`ON CONFLICT … DO UPDATE` instead of `DO NOTHING` + `SELECT`.** The old code was:
```sql
INSERT … ON CONFLICT (phone) DO NOTHING RETURNING id   -- returns no row if the patient exists
-- then, in JS: if no row came back, SELECT id FROM patients WHERE phone = $1
```
Two statements, and a subtle trap: `DO NOTHING` makes `RETURNING` return **nothing** for an existing row. `DO UPDATE` always touches the row, so `RETURNING id` always has one:
```sql
INSERT INTO patients (…) VALUES (…)
ON CONFLICT (phone, lower(first_name), lower(last_name), birth_year)
DO UPDATE SET email = COALESCE(EXCLUDED.email, patients.email)
RETURNING id
```
- The `ON CONFLICT (…)` target must list **exactly** the expressions of a unique index. That's how Postgres knows which index you mean (it's called *index inference*).
- `EXCLUDED` is the row you *tried* to insert. `COALESCE(EXCLUDED.email, patients.email)` means: a returning patient who gives an email updates it; one who leaves it empty keeps the old one. Name, birth year and phone can't change here, because they *are* the identity; gender stays as first given.
- One statement is also **race-safe**: two simultaneous first bookings by the same new patient can't create two rows, because the second one hits the unique index and turns into the update.

## 6. Values that depend on "now" must be computed now

```ts
const currentYear = new Date().getFullYear(); // at the top of the validator file
```
This runs **once, when the module is imported**, so a server started in December 2026 rejects babies born in 2027 until somebody restarts it (B9). It also used the server's clock, not the clinic's. Anything that depends on the current time belongs inside the function that runs per request:
```ts
birth_year: z.coerce.number().int().min(1900, …)
  .superRefine((year, ctx) => {
    const currentYear = getClinicNow().getFullYear();
    if (year > currentYear) ctx.addIssue({ code: 'custom', message: `Birth year cannot be after ${currentYear}` });
  }),
```
The same mistake hid in SQL: the MRN's year came from the DB's `now()`, which is UTC. At 00:30 on 1 January in Zurich it's still 31 December in UTC, so the patient got last year's prefix (B11). The year is now a query parameter from `getClinicNow()`: **business time comes from one place, `clinicTime.ts`, never from a server or database clock.**

The test for this one is worth a look, because it freezes the clock on exactly that half hour:
```ts
setNow('2026-12-31T23:30:00Z'); // Friday 1 January 2027, 00:30 in Zurich
// … book …
expect(rows[0]?.medical_record_number).toBe('HS-2027-0001');
```

## 7. Smaller things that matter

- **Say what actually happened (B13).** A 409 used to say "failed to book the appointment try again later." Trying again later fails the same way: someone else took the slot between loading the list and pressing Book. Now: *"This time was just booked by someone else. Please pick another slot."* An error message is an instruction to the user; make it one they can follow.
- **Return less (S7).** The booking response was `RETURNING *`: the whole row, including `id` and `patient_id`. Sequential ids leak business data (book twice a week apart and subtract, and you know how many bookings the clinic gets). The confirmation needs only `{ appointment_date, appointment_time, status }`, so that's all `RETURNING` asks for, typed as `BookingConfirmation`. The rule: **a public response contains what the screen shows, nothing more.**
- **zod 4 spelling (D6).** `z.ZodIssueCode.custom` becomes `code: 'custom'`, and `z.string().email()` becomes `z.email()`. The old forms still work, but they're deprecated, and they'll go away in a future major version.

## The tests flipped

Part 14 wrote the known bugs as `it.fails` tests that describe the correct behavior. B1, B2, B3 and B4 are now plain `it` tests: they failed before this stage and pass after it, which is the proof that the fix fixes *that* bug. The DB "backstop" tests from Part 16 changed too: those bad values no longer reach the database, so the route tests now expect the validator's clear messages, and `schema.db.test.ts` still checks the constraints directly with raw SQL.
