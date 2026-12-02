/**
 * One canonical form per phone number: '+' and digits only (the E.164 shape), so the same
 * number typed three ways is still one patient (audit B8):
 *   '+41 79 123 45 67', '0041791234567', '+41 (0)79 123-45-67'  →  '+41791234567'
 * It doesn't check the result: the validator does that afterwards.
 */
export const normalizePhone = (raw: string): string => {
  const compact = raw
    .trim()
    .replace(/\(0\)/g, '') // '+41 (0)79…': the trunk 0 is only dialled inside the country
    .replace(/[\s().-]/g, '');
  return compact.startsWith('00') ? `+${compact.slice(2)}` : compact;
};

// What every stored phone looks like: '+', then 10-15 digits including the country code.
export const PHONE_PATTERN = /^\+[0-9]{10,15}$/;
