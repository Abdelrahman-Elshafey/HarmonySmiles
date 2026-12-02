import { Request, Response, NextFunction } from 'express';
import {
  listAppointmentsService,
  getAppointmentByIdService,
  changeAppointmentStatus,
  deleteAppointmentService,
  listAppointmentsByPatientIdService,
} from '../services/appointment.service.js';
import { listPatientsService, getPatientByIdService, exportPatientService } from '../services/patient.service.js';
import { listAuditLogService } from '../services/audit.service.js';
import type { AdminActor } from '../types/audit.types.js';
import { AppointmentStatus } from '../types/appointment.types.js';
import { DateRangePreset } from '../utils/clinicTime.js';

// Who is acting, for the audit log. authMiddleware always sets req.admin on these routes, so a
// missing one is a server bug (500), not the client's fault.
const actorOf = (req: Request): AdminActor => {
  if (!req.admin) throw new Error('req.admin missing on a protected route');
  return req.admin;
};

/** List all appointments, ordered by date/time, optionally filtered (admin-facing) */
export const listAppointments = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    // Query already validated by middleware
    const { status, search, date_range } = req.query as {
      status?: AppointmentStatus;
      search?: string;
      date_range?: DateRangePreset;
    };

    const appointments = await listAppointmentsService({
      ...(status && { status }),
      ...(search && { search }),
      ...(date_range && { dateRange: date_range }),
    });

    res.status(200).json({
      success: true,
      data: appointments,
    });

  } catch (error) {
    next(error);
  }
};

/** List all patients, optionally filtered by name/phone/MRN search (admin-facing) */
export const listPatients = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    // Query already validated by middleware
    const { search } = req.query as { search?: string };

    const patients = await listPatientsService({
      ...(search && { search }),
    });

    res.status(200).json({
      success: true,
      data: patients,
    });

  } catch (error) {
    next(error);
  }
};

/** Get a single patient's full profile: their info plus appointment history, split upcoming/past (admin-facing) */
export const getPatientProfile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params as unknown as { id: number };

    const patient = await getPatientByIdService(id);
    const { upcoming, past } = await listAppointmentsByPatientIdService(id);

    res.status(200).json({
      success: true,
      data: {
        patient,
        upcomingAppointments: upcoming,
        pastAppointments: past,
      },
    });

  } catch (error) {
    next(error);
  }
};

/** Get a single appointment by id (admin-facing) */
export const getAppointmentById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    // Params already validated (and coerced to number) by middleware
    const { id } = req.params as unknown as { id: number };

    const appointment = await getAppointmentByIdService(id);

    res.status(200).json({
      success: true,
      data: appointment,
    });

  } catch (error) {
    next(error);
  }
};

/** Set an appointment's status to Confirmed (admin-facing) */
export const confirmAppointment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params as unknown as { id: number };

    const appointment = await changeAppointmentStatus(id, 'confirm', actorOf(req));

    res.status(200).json({
      success: true,
      message: 'Appointment confirmed',
      data: appointment,
    });

  } catch (error) {
    next(error);
  }
};

/** Set an appointment's status to Cancelled (admin-facing) */
export const cancelAppointment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params as unknown as { id: number };

    const appointment = await changeAppointmentStatus(id, 'cancel', actorOf(req));

    res.status(200).json({
      success: true,
      message: 'Appointment cancelled',
      data: appointment,
    });

  } catch (error) {
    next(error);
  }
};

/** Set an appointment's status to Completed (admin-facing); rules in STATUS_TRANSITIONS */
export const completeAppointment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params as unknown as { id: number };

    const appointment = await changeAppointmentStatus(id, 'complete', actorOf(req));

    res.status(200).json({
      success: true,
      message: 'Appointment completed',
      data: appointment,
    });

  } catch (error) {
    next(error);
  }
};

/** Set an appointment's status to NoShow (admin-facing); rules in STATUS_TRANSITIONS */
export const noShowAppointment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params as unknown as { id: number };

    const appointment = await changeAppointmentStatus(id, 'no-show', actorOf(req));

    res.status(200).json({
      success: true,
      message: 'Appointment marked as no-show',
      data: appointment,
    });

  } catch (error) {
    next(error);
  }
};

/** Permanently delete an appointment (admin-facing) */
export const deleteAppointment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params as unknown as { id: number };

    await deleteAppointmentService(id, actorOf(req));

    res.status(200).json({
      success: true,
      message: 'Appointment deleted',
    });

  } catch (error) {
    next(error);
  }
};

/** Everything stored about one patient, as JSON for a data-access request (logged as patient.export) */
export const exportPatientData = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { id } = req.params as unknown as { id: number };

    const data = await exportPatientService(id, actorOf(req));

    res.status(200).json({
      success: true,
      data,
    });

  } catch (error) {
    next(error);
  }
};

/** The admin audit log, newest first, optionally for one patient or appointment */
export const listAuditLog = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    // Query already validated (and coerced, with the default limit) by middleware
    const { patient_id, appointment_id, limit } = req.query as unknown as {
      patient_id?: number;
      appointment_id?: number;
      limit: number;
    };

    const entries = await listAuditLogService({
      ...(patient_id !== undefined && { patientId: patient_id }),
      ...(appointment_id !== undefined && { appointmentId: appointment_id }),
      limit,
    });

    res.status(200).json({
      success: true,
      data: entries,
    });

  } catch (error) {
    next(error);
  }
};
