import type { z } from 'zod';
import type { ALLOWED_APPOINTMENT_STATUSES } from '../constants/appointment.constants.js';
import type { createAppointmentSchema } from '../middlewares/validators/appointment.validator.js';
import type { Patient } from './patient.types.js';

// D2: derived from the list, so adding a status means changing one place (plus a migration for the CHECK).
export type AppointmentStatus = (typeof ALLOWED_APPOINTMENT_STATUSES)[number];

export interface Appointment {
  id: number;
  patient_id: number;
  appointment_date: string;
  appointment_time: string;
  visit_reason: string | null;
  status: AppointmentStatus;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

// What admin.controller.ts actually gets back: an appointment joined with its patient's info.
export interface AppointmentWithPatient
  extends Appointment,
    Pick<Patient, 'first_name' | 'last_name' | 'phone' | 'medical_record_number'> {}

// GET /admin/patients/:id — a patient's full info plus their appointment history, split by date.
export interface PatientProfile {
  patient: Patient;
  upcomingAppointments: Appointment[];
  pastAppointments: Appointment[];
}

// The booking as the validator hands it over (trimmed, phone normalized, '' email -> undefined).
// Derived from the schema (D2/D4): a hand-written copy had already drifted (email?: string vs
// string | undefined), and handle() refused to compile until they matched.
export type CreateAppointmentDTO = z.output<typeof createAppointmentSchema>['body'];

// POST /api/appointments returns only this (S7): no internal ids.
export type BookingConfirmation = Pick<Appointment, 'appointment_date' | 'appointment_time' | 'status'>;
