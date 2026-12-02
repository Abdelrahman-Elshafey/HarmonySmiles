import { describe, expect, it } from 'vitest';
import { PHONE_PATTERN, normalizePhone } from './phone.js';

describe('normalizePhone', () => {
  it('removes spaces, dashes, dots and brackets', () => {
    expect(normalizePhone(' +41 79-123.45 67 ')).toBe('+41791234567');
  });

  it("turns the international '00' prefix into '+'", () => {
    expect(normalizePhone('0041 79 123 45 67')).toBe('+41791234567');
  });

  it("drops a '(0)' trunk prefix written after the country code", () => {
    expect(normalizePhone('+41 (0)79 123 45 67')).toBe('+41791234567');
  });

  it('leaves a local number alone, so the validator can reject it', () => {
    expect(normalizePhone('079 123 45 67')).toBe('0791234567');
    expect(PHONE_PATTERN.test('0791234567')).toBe(false);
  });
});
