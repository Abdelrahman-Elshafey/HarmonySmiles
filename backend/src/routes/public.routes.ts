import { Router } from 'express';
import { createAppointment, getAvailableSlots } from '../controllers/appointments.controller.js';
import { HOUR, MINUTE, limitRequests } from '../middlewares/rateLimit.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import { createAppointmentSchema } from '../middlewares/validators/appointment.validator.js';
import { availableSlotsSchema } from '../middlewares/validators/general.validator.js';

// A factory, not a module-level router: each app gets its own rate-limit counters (see createApp).
export const createPublicRouter = (): Router => {
  const router = Router();

  // SECURITY (S1): without a limit, a script could fill every slot of the next month with fake
  // patients (~350 requests). 10 an hour is plenty for a family; the per-phone cap
  // (2 upcoming bookings, Q3) is checked in the booking service.
  const bookingLimit = limitRequests({
    limit: 10,
    windowMs: HOUR,
    message: 'Too many bookings from your network. Please try again later or call the clinic.',
  });
  // Each date the patient clicks is one request: generous, but a scraper still gets stopped.
  const slotsLimit = limitRequests({
    limit: 120,
    windowMs: 15 * MINUTE,
    message: 'Too many requests. Please wait a few minutes and try again.',
  });

  router.post('/appointments', bookingLimit, validate(createAppointmentSchema), createAppointment);
  router.get('/available-slots', slotsLimit, validate(availableSlotsSchema), getAvailableSlots);

  return router;
};
