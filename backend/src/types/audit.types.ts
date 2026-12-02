import type { AUDIT_ACTIONS } from '../constants/appointment.constants.js';
import type { jwtPayload } from './auth.types.js';

/** The admin performing an action: req.admin, which authMiddleware fills from the admins row. */
export type AdminActor = jwtPayload;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditLogEntry {
  id: number;
  admin_id: number;
  admin_username: string;
  action: AuditAction;
  appointment_id: number | null;
  patient_id: number | null;
  from_status: string | null;
  to_status: string | null;
  created_at: Date;
}
