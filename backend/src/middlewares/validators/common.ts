import { z } from 'zod';
import { parseISODate } from '../../utils/clinicTime.js';
import { PHONE_PATTERN, normalizePhone } from '../../utils/phone.js';

// A 'YYYY-MM-DD' string that is also a real calendar day (no 31 February). It stays a string.
export const isoDate = (requiredMessage: string) =>
  z
    .string({ error: requiredMessage })
    .refine((value) => parseISODate(value) !== null, 'Date must be a real date in YYYY-MM-DD format');

// B22: ids are SERIAL, a Postgres `integer`. A larger number would reach the DB and fail there ("integer
// out of range", a 500). Plain digits only: z.coerce.number() also took '1e3', '0x10' and '+5'.
export const MAX_DB_ID = 2_147_483_647;
export const dbId = (name: string) =>
  z
    .string({ error: `${name} is required` })
    .regex(/^[1-9][0-9]*$/, `${name} must be a positive whole number`)
    .transform(Number)
    .pipe(z.number().max(MAX_DB_ID, `${name} must be at most ${MAX_DB_ID}`));

// Normalized first ('0041 79…' → '+4179…'), then checked, so only the canonical form gets stored.
export const phone = z
  .string({ error: 'Phone number is required' })
  .transform(normalizePhone)
  .pipe(z.string().regex(PHONE_PATTERN, 'Phone must include the country code, e.g. +41 79 123 45 67'));
