import { query } from '../config/db.js';
import type { AuditLogEntry } from '../types/audit.types.js';

export interface ListAuditLogFilters {
  patientId?: number;
  appointmentId?: number;
  limit: number;
}

/** The audit log, newest first, optionally for one patient or one appointment. */
export const listAuditLogService = async (filters: ListAuditLogFilters): Promise<AuditLogEntry[]> => {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.patientId !== undefined) {
    params.push(filters.patientId);
    conditions.push(`patient_id = $${params.length}`);
  }
  if (filters.appointmentId !== undefined) {
    params.push(filters.appointmentId);
    conditions.push(`appointment_id = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(filters.limit);

  const result = await query<AuditLogEntry>(
    `SELECT id, admin_id, admin_username, action, appointment_id, patient_id, from_status, to_status, created_at
     FROM admin_audit_log
     ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length}`, // id breaks ties: rows written in the same transaction share created_at
    params
  );

  return result.rows;
};
