import { Router } from 'express';
import { login } from '../controllers/auth.controller.js';
import {
  listAppointments,
  getAppointmentById,
  confirmAppointment,
  cancelAppointment,
  completeAppointment,
  noShowAppointment,
  deleteAppointment,
  listPatients,
  getPatientProfile,
  exportPatientData,
  listAuditLog,
} from '../controllers/admin.controller.js';
import { validate } from '../middlewares/validate.middleware.js';
import { loginSchema } from '../middlewares/validators/login.validator.js';
import {
  listAppointmentsSchema,
  appointmentIdParamSchema,
  listPatientsSchema,
  patientIdParamSchema,
  listAuditLogSchema,
} from '../middlewares/validators/admin.validator.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { MINUTE, limitRequests } from '../middlewares/rateLimit.middleware.js';

// A factory, not a module-level router: each app gets its own rate-limit counters (see createApp).
export const createAdminRouter = (): Router => {
  const router = Router();

  // SECURITY (S1): slows down password guessing. Only failed attempts count, so an admin
  // who logs in correctly is never locked out; 10 wrong passwords per 15 minutes per IP.
  const loginLimit = limitRequests({
    limit: 10,
    windowMs: 15 * MINUTE,
    message: 'Too many failed login attempts. Please wait 15 minutes and try again.',
    onlyFailures: true,
  });

  router.post('/login', loginLimit, validate(loginSchema), login);

  // Routes below this line are protected automatically — no per-route check needed.
  router.use(authMiddleware);

  router.get('/appointments', validate(listAppointmentsSchema), listAppointments);
  router.get('/appointments/:id', validate(appointmentIdParamSchema), getAppointmentById);
  router.patch('/appointments/:id/confirm', validate(appointmentIdParamSchema), confirmAppointment);
  router.patch('/appointments/:id/cancel', validate(appointmentIdParamSchema), cancelAppointment);
  router.patch('/appointments/:id/complete', validate(appointmentIdParamSchema), completeAppointment);
  router.patch('/appointments/:id/no-show', validate(appointmentIdParamSchema), noShowAppointment);
  router.delete('/appointments/:id', validate(appointmentIdParamSchema), deleteAppointment);
  router.get('/patients', validate(listPatientsSchema), listPatients);
  router.get('/patients/:id', validate(patientIdParamSchema), getPatientProfile);
  router.get('/patients/:id/export', validate(patientIdParamSchema), exportPatientData);
  router.get('/audit-log', validate(listAuditLogSchema), listAuditLog);

  return router;
};
