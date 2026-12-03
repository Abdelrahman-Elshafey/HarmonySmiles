import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const valid = {
  NODE_ENV: 'development',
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

  it('S3: CORS_ORIGINS is a comma-separated list, reduced to bare origins', () => {
    const result = parseEnv({ ...valid, CORS_ORIGINS: 'https://harmonysmiles.aelshafey.com/ , http://localhost:5500' });
    expect(result.data?.CORS_ORIGINS).toEqual(['https://harmonysmiles.aelshafey.com', 'http://localhost:5500']);
    expect(parseEnv(valid).data?.CORS_ORIGINS).toBeUndefined(); // unset: see createApp() (R18)
    expect(parseEnv({ ...valid, CORS_ORIGINS: '' }).data?.CORS_ORIGINS).toBeUndefined(); // as in .env.example
    expect(errors({ ...valid, CORS_ORIGINS: 'harmonysmiles.aelshafey.com' })).toHaveLength(1); // no scheme
  });

  it('R18: production starts without CORS_ORIGINS (same-origin only, see app.test.ts)', () => {
    expect(parseEnv({ ...valid, NODE_ENV: 'production' }).success).toBe(true);
  });

  it('S14: DB_APP_USER and DB_APP_PASSWORD come together, and the app role is not the owner', () => {
    const app = { DB_APP_USER: 'harmonysmiles_app', DB_APP_PASSWORD: 'p'.repeat(16) };
    expect(parseEnv({ ...valid, ...app }).success).toBe(true);
    expect(errors({ ...valid, DB_APP_USER: app.DB_APP_USER })).toHaveLength(1);
    expect(errors({ ...valid, DB_APP_PASSWORD: app.DB_APP_PASSWORD })).toHaveLength(1);
    expect(errors({ ...valid, ...app, DB_APP_USER: valid.DB_USER })).toHaveLength(1);
    expect(errors({ ...valid, ...app, DB_APP_USER: 'App; DROP ROLE x' })).toHaveLength(1); // a name, never SQL
    expect(errors({ ...valid, ...app, DB_APP_PASSWORD: 'short' })).toHaveLength(1);
  });

  it('TRUST_PROXY_HOPS defaults to 0 (no proxy) and must be a small whole number', () => {
    expect(parseEnv(valid).data?.TRUST_PROXY_HOPS).toBe(0);
    expect(parseEnv({ ...valid, TRUST_PROXY_HOPS: '1' }).data?.TRUST_PROXY_HOPS).toBe(1);
    expect(errors({ ...valid, TRUST_PROXY_HOPS: 'yes' })).toHaveLength(1);
  });

  it('S18: NODE_ENV is required: a forgotten one must not quietly mean development', () => {
    expect(errors({ ...valid, NODE_ENV: undefined })).toEqual([
      'NODE_ENV: NODE_ENV is required: development, test or production',
    ]);
  });

  it('refuses a typo in DB_SSL or NODE_ENV instead of guessing', () => {
    expect(parseEnv({ ...valid, DB_SSL: 'yes' }).success).toBe(false);
    expect(parseEnv({ ...valid, NODE_ENV: 'prod' }).success).toBe(false);
  });
});
