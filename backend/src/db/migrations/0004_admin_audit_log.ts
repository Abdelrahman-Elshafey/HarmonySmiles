// Stage 8 (S6): a record of which admin did what to which appointment or patient, and when.
// Patient data includes health-related text (visit_reason, notes): under Swiss nFADP the clinic
// must be able to say who changed or exported it.
export const up = /* sql */ `
CREATE TABLE admin_audit_log (
  id SERIAL PRIMARY KEY, -- not BIGSERIAL: pg returns bigint as a string, and 2 billion rows is plenty
  -- No foreign keys on purpose: the log is history and must outlive the admin, appointment or
  -- patient it mentions (a deleted appointment's log rows are exactly the ones you'll want).
  -- The username is copied for the same reason: it still says who, after the admin is gone.
  admin_id INTEGER NOT NULL,
  admin_username VARCHAR(50) NOT NULL,
  action VARCHAR(30) NOT NULL,
  appointment_id INTEGER,
  patient_id INTEGER,
  from_status VARCHAR(20),
  to_status VARCHAR(20),
  -- An instant, not a business rule, so the DB clock is fine here (like created_at elsewhere).
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT check_audit_action CHECK (action IN (
    'appointment.confirm', 'appointment.cancel', 'appointment.complete', 'appointment.no-show',
    'appointment.delete', 'patient.export'
  )),
  -- Every action is about something: an appointment action names the appointment, an export the patient.
  CONSTRAINT check_audit_target CHECK (
    (action LIKE 'appointment.%' AND appointment_id IS NOT NULL AND patient_id IS NOT NULL)
    OR (action = 'patient.export' AND patient_id IS NOT NULL)
  )
);

-- Newest first is how the log is read; per-patient and per-appointment history too.
CREATE INDEX idx_audit_created_at ON admin_audit_log (created_at DESC);
CREATE INDEX idx_audit_patient ON admin_audit_log (patient_id);
CREATE INDEX idx_audit_appointment ON admin_audit_log (appointment_id);

-- Append-only: a log that can be edited proves nothing. This stops the API (or a mistaken query)
-- from changing history; someone with the DB owner's rights could still drop the trigger, which is
-- why real tamper-proofing would need a separate DB role (v2).
CREATE FUNCTION forbid_audit_log_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_log is append-only: % is not allowed', TG_OP;
END;
$$;

CREATE TRIGGER admin_audit_log_append_only BEFORE UPDATE OR DELETE ON admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_audit_log_change();
`;
