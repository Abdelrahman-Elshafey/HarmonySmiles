import type { Handler } from '../middlewares/handle.js';
import type { createAppointmentSchema } from '../middlewares/validators/appointment.validator.js';
import type { availableSlotsSchema } from '../middlewares/validators/general.validator.js';
import { createAppointmentService, getAvailableSlotsService } from '../services/booking.service.js';

// Controllers only translate HTTP: validated input in (handle()), a service call, JSON out.
// Errors need no try/catch: Express 5 forwards a rejected promise to errorMiddleware.

/** Create a new appointment (patient-facing) */
export const createAppointment: Handler<typeof createAppointmentSchema> = async ({ body }, _req, res) => {
  const booking = await createAppointmentService(body);

  res.status(201).json({
    success: true,
    message: 'Appointment booked successfully',
    data: booking,
  });
};

/** List free 30-minute slots for a given date (patient-facing) */
export const getAvailableSlots: Handler<typeof availableSlotsSchema> = async ({ query }, _req, res) => {
  const slots = await getAvailableSlotsService(query.date);

  res.status(200).json({
    success: true,
    data: slots,
  });
};
