export const ALLOWED_APPOINTMENT_STATUSES = ['Pending', 'Confirmed', 'Cancelled', 'Completed', 'NoShow'] as const;

// D9: the statuses that hold a slot (the same two as the partial index unique_active_appointment,
// migration 0001). Free slots, the per-phone cap, the end-of-day sweep and cancelling all mean these.
export const ACTIVE_STATUSES = ['Pending', 'Confirmed'] as const satisfies readonly (typeof ALLOWED_APPOINTMENT_STATUSES)[number][];

// S11 (standing rule 4): the appointment columns sent to the dashboard, named instead of `*`, so a
// column added later (an internal flag, an audit field) can't leak into responses without anyone deciding it.
export const APPOINTMENT_FIELDS = [
  'id', 'patient_id', 'appointment_date', 'appointment_time', 'visit_reason', 'notes', 'status', 'created_at', 'updated_at',
] as const;
export const APPOINTMENT_COLUMNS = APPOINTMENT_FIELDS.join(', ');
/** The same list prefixed with the `a.` alias, for queries that join patients. */
export const APPOINTMENT_COLUMNS_A = APPOINTMENT_FIELDS.map((field) => `a.${field}`).join(', ');

// Everything that ends up in admin_audit_log (matches its check_audit_action): the admin actions, plus
// 'appointment.auto-close', the end-of-day sweep's system rows (no admin, B26).
export const AUDIT_ACTIONS = [
  'appointment.confirm', 'appointment.cancel', 'appointment.complete', 'appointment.no-show',
  'appointment.delete', 'appointment.auto-close', 'patient.export',
] as const;
