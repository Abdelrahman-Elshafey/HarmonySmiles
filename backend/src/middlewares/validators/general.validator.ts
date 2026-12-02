import { z } from 'zod';
import { getClinicToday, getMaxBookableDate, parseISODate } from '../../utils/clinicTime.js';
import { isoDate } from './common.js';

export const availableSlotsSchema = z
  .object({
    query: z.object({ date: isoDate('Date is required') }).strict(),
  })
  .superRefine(({ query }, ctx) => {
    const requestedDate = parseISODate(query.date);
    if (!requestedDate) return; // already reported by isoDate()

    const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['query', 'date'], message });

    if (requestedDate < getClinicToday()) {
      issue('Date must not be in the past');
    }
    if (requestedDate > getMaxBookableDate()) {
      issue('Date must be within 1 month from today');
    }
  });
