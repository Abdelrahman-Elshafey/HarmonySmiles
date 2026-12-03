import { Router } from 'express';
import { login } from '../controllers/auth.controller.js';
import {
  listAppointments,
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
import { handle } from '../middlewares/handle.js';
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

  // SECURITY (S16): every admin answer holds patient data or a token. no-store keeps it out of the
  // browser's cache, e.g. on a shared computer at the reception desk.
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // SECURITY (S1): slows down password guessing. Only failed attempts count, so an admin
  // who logs in correctly is never locked out; 10 wrong passwords per 15 minutes per IP.
  const loginLimit = limitRequests({
    limit: 10,
    windowMs: 15 * MINUTE,
    message: 'Too many failed login attempts. Please wait 15 minutes and try again.',
    onlyFailures: true,
  });

  router.post('/login', loginLimit, handle(loginSchema, login));

  // Routes below this line are protected automatically — no per-route check needed.
  router.use(authMiddleware);

  router.get('/appointments', handle(listAppointmentsSchema, listAppointments));
  router.patch('/appointments/:id/confirm', handle(appointmentIdParamSchema, confirmAppointment));
  router.patch('/appointments/:id/cancel', handle(appointmentIdParamSchema, cancelAppointment));
  router.patch('/appointments/:id/complete', handle(appointmentIdParamSchema, completeAppointment));
  router.patch('/appointments/:id/no-show', handle(appointmentIdParamSchema, noShowAppointment));
  router.delete('/appointments/:id', handle(appointmentIdParamSchema, deleteAppointment));
  router.get('/patients', handle(listPatientsSchema, listPatients));
  router.get('/patients/:id', handle(patientIdParamSchema, getPatientProfile));
  router.get('/patients/:id/export', handle(patientIdParamSchema, exportPatientData));
  router.get('/audit-log', handle(listAuditLogSchema, listAuditLog));

  return router;
};
