import { describe, expect, it } from 'vitest';
import { migrations } from './index.js';

describe('migration list', () => {
  const names = migrations.map((m) => m.name);

  it('names follow NNNN_snake_case', () => {
    for (const name of names) expect(name).toMatch(/^\d{4}_[a-z0-9_]+$/);
  });

  it('is in order, with unique, consecutive numbers starting at 0001', () => {
    expect(names).toEqual([...names].sort());
    expect(new Set(names).size).toBe(names.length);
    expect(names.map((name) => Number(name.slice(0, 4)))).toEqual(names.map((_, i) => i + 1));
  });

  it('every migration has SQL', () => {
    for (const migration of migrations) expect(migration.up.trim().length).toBeGreaterThan(0);
  });
});
