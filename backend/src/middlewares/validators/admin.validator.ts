import { z } from 'zod';
import { ALLOWED_APPOINTMENT_STATUSES } from '../../constants/appointment.constants.js';
import { DATE_RANGE_PRESETS } from '../../utils/clinicTime.js';
import { dbId } from './common.js';

export const listAppointmentsSchema = z.object({
  query: z
    .object({
      status: z.enum(ALLOWED_APPOINTMENT_STATUSES).optional(),
      search: z.string().trim().min(1).optional(),
      date_range: z.enum(DATE_RANGE_PRESETS).optional(),
    })
    .strict(),
});

export const listPatientsSchema = z.object({
  query: z
    .object({
      search: z.string().trim().min(1).optional(),
    })
    .strict(),
});

export const appointmentIdParamSchema = z.object({
  params: z.object({ id: dbId('Appointment id') }).strict(),
});

export const patientIdParamSchema = z.object({
  params: z.object({ id: dbId('Patient id') }).strict(),
});

export const listAuditLogSchema = z.object({
  query: z
    .object({
      patient_id: dbId('patient_id').optional(),
      appointment_id: dbId('appointment_id').optional(),
      // Newest first; a cap so one request can't pull the whole history at once.
      limit: z.coerce.number().int().min(1).max(500, 'limit must be at most 500').default(100),
    })
    .strict(),
});
