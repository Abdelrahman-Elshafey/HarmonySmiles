// Stage 3: the database enforces its own rules (audit B15, plus a backstop for B1), so bad data
// can't get in even if a bug or a future endpoint skips the API's validation.
// On a DB that already holds rows, a new CHECK fails if an existing row breaks it: query for such
// rows and fix them first (there was no production data when this ran).
export const up = /* sql */ `
-- B15: a CHECK passes on NULL, so a NULL status slipped past check_status. Timestamps must exist too.
ALTER TABLE appointments
  ALTER COLUMN status SET NOT NULL,
  ALTER COLUMN created_at SET NOT NULL,
  ALTER COLUMN updated_at SET NOT NULL;
ALTER TABLE patients
  ALTER COLUMN created_at SET NOT NULL,
  ALTER COLUMN updated_at SET NOT NULL;
ALTER TABLE admins
  ALTER COLUMN created_at SET NOT NULL,
  ALTER COLUMN updated_at SET NOT NULL;

-- B15: updated_at is maintained by the database on every UPDATE, so no query can forget it
-- (patients.updated_at was never updated before).
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER admins_set_updated_at BEFORE UPDATE ON admins
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER patients_set_updated_at BEFORE UPDATE ON patients
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER appointments_set_updated_at BEFORE UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- B1 backstop: only real clinic slots, 10:00 to 17:30 on the half hour. (Opening days and the
-- booking window depend on "today", which a CHECK can't use: those stay in the API.)
ALTER TABLE appointments ADD CONSTRAINT check_appointment_slot CHECK (
  appointment_time BETWEEN TIME '10:00' AND TIME '17:30'
  AND date_part('minute', appointment_time) IN (0, 30)
  AND date_part('second', appointment_time) = 0
);

-- Patient data shapes the API already validates, now guaranteed by the database as well.
ALTER TABLE patients
  ADD CONSTRAINT check_phone_format CHECK (phone ~ '^\\+?[0-9]{10,15}$'),
  ADD CONSTRAINT check_birth_year CHECK (birth_year BETWEEN 1900 AND 2100),
  ADD CONSTRAINT check_names_not_blank CHECK (btrim(first_name) <> '' AND btrim(last_name) <> ''),
  ADD CONSTRAINT check_email_not_empty CHECK (email <> '');
`;
