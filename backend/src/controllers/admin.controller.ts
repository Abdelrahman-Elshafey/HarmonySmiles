import type { Request, Response } from 'express';
import type { Handler } from '../middlewares/handle.js';
import type {
  appointmentIdParamSchema,
  listAppointmentsSchema,
  listAuditLogSchema,
  listPatientsSchema,
  patientIdParamSchema,
} from '../middlewares/validators/admin.validator.js';
import {
  changeAppointmentStatus,
  deleteAppointmentService,
  getAppointmentByIdService,
  listAppointmentsByPatientIdService,
  listAppointmentsService,
  type StatusAction,
} from '../services/appointmentAdmin.service.js';
import { listAuditLogService } from '../services/audit.service.js';
import { exportPatientService, getPatientByIdService, listPatientsService } from '../services/patient.service.js';
import type { PatientProfile } from '../types/appointment.types.js';
import type { AdminActor } from '../types/audit.types.js';

// Controllers only translate HTTP: validated input in (handle()), a service call, JSON out.
// Errors need no try/catch: Express 5 forwards a rejected promise to errorMiddleware.

// Who is acting, for the audit log. authMiddleware always sets req.admin on these routes, so a
// missing one is a server bug (500), not the client's fault.
const actorOf = (req: Request): AdminActor => {
  if (!req.admin) throw new Error('req.admin missing on a protected route');
  return req.admin;
};

/** List all appointments, ordered by date/time, optionally filtered (admin-facing) */
export const listAppointments: Handler<typeof listAppointmentsSchema> = async ({ query }, _req, res) => {
  const appointments = await listAppointmentsService({
    ...(query.status && { status: query.status }),
    ...(query.search && { search: query.search }),
    ...(query.date_range && { dateRange: query.date_range }),
  });

  res.status(200).json({ success: true, data: appointments });
};

/** List all patients, optionally filtered by name/phone/MRN search (admin-facing) */
export const listPatients: Handler<typeof listPatientsSchema> = async ({ query }, _req, res) => {
  const patients = await listPatientsService({ ...(query.search && { search: query.search }) });

  res.status(200).json({ success: true, data: patients });
};

/** A patient's info plus their appointment history, split upcoming/past (admin-facing) */
export const getPatientProfile: Handler<typeof patientIdParamSchema> = async ({ params }, _req, res) => {
  const patient = await getPatientByIdService(params.id);
  const { upcoming, past } = await listAppointmentsByPatientIdService(params.id);
  const profile: PatientProfile = { patient, upcomingAppointments: upcoming, pastAppointments: past };

  res.status(200).json({ success: true, data: profile });
};

/** Get a single appointment by id (admin-facing) */
export const getAppointmentById: Handler<typeof appointmentIdParamSchema> = async ({ params }, _req, res) => {
  const appointment = await getAppointmentByIdService(params.id);

  res.status(200).json({ success: true, data: appointment });
};

// The four status actions differ only in the action and the message: one factory builds them.
const statusAction =
  (action: StatusAction, message: string): Handler<typeof appointmentIdParamSchema> =>
  async ({ params }, req: Request, res: Response) => {
    const appointment = await changeAppointmentStatus(params.id, action, actorOf(req));

    res.status(200).json({ success: true, message, data: appointment });
  };

/** Status changes (admin-facing); the rules are in STATUS_TRANSITIONS, each change is audit-logged */
export const confirmAppointment = statusAction('confirm', 'Appointment confirmed');
export const cancelAppointment = statusAction('cancel', 'Appointment cancelled');
export const completeAppointment = statusAction('complete', 'Appointment completed');
export const noShowAppointment = statusAction('no-show', 'Appointment marked as no-show');

/** Permanently delete an appointment (admin-facing, audit-logged) */
export const deleteAppointment: Handler<typeof appointmentIdParamSchema> = async ({ params }, req, res) => {
  await deleteAppointmentService(params.id, actorOf(req));

  res.status(200).json({ success: true, message: 'Appointment deleted' });
};

/** Everything stored about one patient, as JSON for a data-access request (logged as patient.export) */
export const exportPatientData: Handler<typeof patientIdParamSchema> = async ({ params }, req, res) => {
  const data = await exportPatientService(params.id, actorOf(req));

  res.status(200).json({ success: true, data });
};

/** The admin audit log, newest first, optionally for one patient or appointment */
export const listAuditLog: Handler<typeof listAuditLogSchema> = async ({ query }, _req, res) => {
  const entries = await listAuditLogService({
    ...(query.patient_id !== undefined && { patientId: query.patient_id }),
    ...(query.appointment_id !== undefined && { appointmentId: query.appointment_id }),
    limit: query.limit,
  });

  res.status(200).json({ success: true, data: entries });
};
