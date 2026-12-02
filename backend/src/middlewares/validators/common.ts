import { z } from 'zod';
import { parseISODate } from '../../utils/clinicTime.js';
import { PHONE_PATTERN, normalizePhone } from '../../utils/phone.js';

// A 'YYYY-MM-DD' string that is also a real calendar day (no 31 February). It stays a string.
export const isoDate = (requiredMessage: string) =>
  z
    .string({ error: requiredMessage })
    .refine((value) => parseISODate(value) !== null, 'Date must be a real date in YYYY-MM-DD format');

// Normalized first ('0041 79…' → '+4179…'), then checked, so only the canonical form gets stored.
export const phone = z
  .string({ error: 'Phone number is required' })
  .transform(normalizePhone)
  .pipe(z.string().regex(PHONE_PATTERN, 'Phone must include the country code, e.g. +41 79 123 45 67'));
