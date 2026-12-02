import { describe, expect, it } from 'vitest';
import { containsPattern } from './sql.js';

describe('containsPattern (S10)', () => {
  it('wraps plain text in % for "contains"', () => {
    expect(containsPattern('Anna')).toBe('%Anna%');
  });

  it('escapes the LIKE wildcards and the escape character itself', () => {
    expect(containsPattern('50%')).toBe('%50\\%%');
    expect(containsPattern('a_b')).toBe('%a\\_b%');
    expect(containsPattern('C:\\x')).toBe('%C:\\\\x%');
  });
});
