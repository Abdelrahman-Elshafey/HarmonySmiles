// Stage 10, B26 (Q9): the end-of-day sweep (Confirmed -> NoShow, Pending -> Cancelled) is logged too.
// No admin did it, so its rows have no admin: admin_id and admin_username become nullable, and a
// CHECK keeps NULL for that one action only, so an admin action can never lose its "who".
export const up = /* sql */ `
ALTER TABLE admin_audit_log
  ALTER COLUMN admin_id DROP NOT NULL,
  ALTER COLUMN admin_username DROP NOT NULL;

ALTER TABLE admin_audit_log DROP CONSTRAINT check_audit_action;
ALTER TABLE admin_audit_log ADD CONSTRAINT check_audit_action CHECK (action IN (
  'appointment.confirm', 'appointment.cancel', 'appointment.complete', 'appointment.no-show',
  'appointment.delete', 'appointment.auto-close', 'patient.export'
));

-- appointment.auto-close names the appointment and patient already (check_audit_target's 'appointment.%').
ALTER TABLE admin_audit_log ADD CONSTRAINT check_audit_actor CHECK (
  CASE WHEN action = 'appointment.auto-close'
    THEN admin_id IS NULL AND admin_username IS NULL
    ELSE admin_id IS NOT NULL AND admin_username IS NOT NULL
  END
);
`;
