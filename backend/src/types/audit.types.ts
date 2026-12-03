import type { AUDIT_ACTIONS } from '../constants/appointment.constants.js';

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditLogEntry {
  id: number;
  /** NULL only for 'appointment.auto-close': the end-of-day sweep, which no admin did. */
  admin_id: number | null;
  admin_username: string | null;
  action: AuditAction;
  appointment_id: number | null;
  patient_id: number | null;
  from_status: string | null;
  to_status: string | null;
  created_at: Date;
}
