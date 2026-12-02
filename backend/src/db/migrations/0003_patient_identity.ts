// Stage 4. Q1: a patient is "same phone + first name + last name + birth year", not just the phone,
// so family members who share a phone are separate patients (audit B4).
// B8: every stored phone is '+' and digits, so one number can't become two patients.
export const up = /* sql */ `
ALTER TABLE patients DROP CONSTRAINT patients_phone_key;

-- Rows written before this migration may lack the '+': convert them, so the stricter CHECK below holds.
UPDATE patients SET phone = '+' || substr(phone, 3) WHERE phone LIKE '00%';
UPDATE patients SET phone = '+' || phone WHERE phone NOT LIKE '+%';

ALTER TABLE patients DROP CONSTRAINT check_phone_format;
ALTER TABLE patients ADD CONSTRAINT check_phone_format CHECK (phone ~ '^\\+[0-9]{10,15}$');

-- lower(): 'anna meier' and 'Anna Meier' are the same person. The booking's ON CONFLICT names exactly
-- these four expressions. phone comes first, so this index also serves lookups by phone alone.
CREATE UNIQUE INDEX unique_patient_identity
  ON patients (phone, lower(first_name), lower(last_name), birth_year);
`;
