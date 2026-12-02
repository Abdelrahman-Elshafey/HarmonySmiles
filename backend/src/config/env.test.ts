import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const valid = {
  DB_HOST: 'localhost',
  DB_USER: 'harmonysmiles',
  DB_PASSWORD: 'secret',
  DB_NAME: 'harmonysmiles',
  JWT_SECRET: 'x'.repeat(32),
};

const errors = (env: NodeJS.ProcessEnv): string[] =>
  parseEnv(env).error?.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`) ?? [];

describe('parseEnv', () => {
  it('fills defaults and converts types', () => {
    const result = parseEnv(valid);

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ NODE_ENV: 'development', PORT: 3000, DB_PORT: 5432, DB_SSL: false, LOG_LEVEL: 'info' });
  });

  it('turns "3001", "6543" and "true" into a number, a number and a boolean', () => {
    const result = parseEnv({ ...valid, PORT: '3001', DB_PORT: '6543', DB_SSL: 'true' });
    expect(result.data).toMatchObject({ PORT: 3001, DB_PORT: 6543, DB_SSL: true });
  });

  it('S9: refuses a missing or short JWT_SECRET', () => {
    expect(errors({ ...valid, JWT_SECRET: undefined })).toHaveLength(1);
    expect(errors({ ...valid, JWT_SECRET: 'short' })).toEqual([
      'JWT_SECRET: JWT_SECRET must be at least 32 characters (e.g. openssl rand -hex 32)',
    ]);
  });

  it('R2: reports every missing DB setting at once', () => {
    const missing = errors({ JWT_SECRET: valid.JWT_SECRET }).map((line) => line.split(':')[0]);
    expect(missing).toEqual(expect.arrayContaining(['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']));
  });

  it('refuses a typo in DB_SSL or NODE_ENV instead of guessing', () => {
    expect(parseEnv({ ...valid, DB_SSL: 'yes' }).success).toBe(false);
    expect(parseEnv({ ...valid, NODE_ENV: 'prod' }).success).toBe(false);
  });
});
