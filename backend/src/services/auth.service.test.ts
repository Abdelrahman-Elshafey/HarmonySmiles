import { describe, expect, it } from 'vitest';
import { adminPasswordProblem } from './auth.service.js';

describe('adminPasswordProblem', () => {
  it('accepts 12 characters up to 72 bytes', () => {
    expect(adminPasswordProblem('a'.repeat(12))).toBeUndefined();
    expect(adminPasswordProblem('a'.repeat(72))).toBeUndefined();
  });

  it('refuses a short password', () => {
    expect(adminPasswordProblem('a'.repeat(11))).toBe('ADMIN_PASSWORD must be at least 12 characters');
  });

  it('counts bytes, not characters: bcrypt would silently ignore the rest', () => {
    expect(adminPasswordProblem('é'.repeat(37))).toMatch(/at most 72 bytes/); // 37 characters, 74 bytes
  });
});
