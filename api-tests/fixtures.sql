-- The black-box tests' starting data, written straight into Postgres by run.sh (psql, as the owner)
-- on the throwaway stack's empty database. Arrange through the database, act and check through
-- HTTP: SQL needs no backend, so the same file sets up the tests for any backend that uses this schema.
-- The API can't create these itself: an admin account, and appointments in the past (it only books
-- the future). src/fixtures.ts names the same admin and phones for the tests: change both together.
\set ON_ERROR_STOP on

BEGIN;

-- The test admin. Password 'api-tests-password', hashed with bcrypt (cost 10, like the seed).
INSERT INTO admins (username, password_hash)
VALUES ('api-tests', '$2b$10$wY7QFDoJ7BM1UWXocZfB9.1YFuC2XebEk.uwBMhGGgi73asFJJFJS');

-- Helpers for this session only (pg_temp): they leave nothing behind in the schema.
-- The clinic's date, not the database's (UTC): the two differ for an hour around midnight.
CREATE FUNCTION pg_temp.clinic_today() RETURNS date
LANGUAGE sql AS $$ SELECT (now() AT TIME ZONE 'Europe/Zurich')::date $$;

-- A patient with a medical record number in the API's own format (HS-<year>-<id, 4+ digits>).
CREATE FUNCTION pg_temp.add_patient(first_name text, last_name text, phone text, birth_year int, email text)
RETURNS int LANGUAGE sql AS $$
  INSERT INTO patients (id, medical_record_number, first_name, last_name, phone, birth_year, gender, email)
  VALUES (
    nextval('patients_id_seq'),
    'HS-' || to_char(pg_temp.clinic_today(), 'YYYY') || '-' || lpad(currval('patients_id_seq')::text, 4, '0'),
    first_name, last_name, phone, birth_year, 'Female', email
  )
  RETURNING id
$$;

-- Appointments `days_ago` days before today. Statuses as written here: the API's end-of-day sweep
-- turns a past Pending into Cancelled and a past Confirmed into NoShow on the first admin read.
CREATE FUNCTION pg_temp.add_appointments(patient_id int, days_ago int, slots text[], statuses text[])
RETURNS void LANGUAGE sql AS $$
  INSERT INTO appointments (patient_id, appointment_date, appointment_time, status, visit_reason)
  SELECT patient_id, pg_temp.clinic_today() - days_ago, slot::time, status, 'Fixture'
  FROM unnest(slots, statuses) AS s(slot, status)
$$;

-- The sweep: one Pending and one Confirmed from last week, never closed by anyone.
SELECT pg_temp.add_appointments(pg_temp.add_patient('Sweep', 'Fixture', '+41790000001', 1980, NULL),
  7, ARRAY['10:00', '10:30'], ARRAY['Pending', 'Confirmed']);

-- Completing and marking no-show: a Confirmed visit that has happened, and a Pending one.
SELECT pg_temp.add_appointments(pg_temp.add_patient('Visit', 'Fixture', '+41790000002', 1981, NULL),
  14, ARRAY['10:00', '10:30'], ARRAY['Confirmed', 'Pending']);

-- History: a patient with an email and one past appointment in each status (export, profile, filters).
SELECT pg_temp.add_appointments(pg_temp.add_patient('History', 'Fixture', '+41790000003', 1970, 'history@example.com'),
  21, ARRAY['10:00', '10:30', '11:00', '11:30'], ARRAY['Completed', 'NoShow', 'Cancelled', 'Pending']);

-- The per-phone cap counts only upcoming bookings: two past active ones must not use it up.
SELECT pg_temp.add_appointments(pg_temp.add_patient('Cap', 'Fixture', '+41790000004', 1982, NULL),
  28, ARRAY['10:00', '10:30'], ARRAY['Pending', 'Confirmed']);

COMMIT;
