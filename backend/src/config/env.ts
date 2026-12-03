import { existsSync } from 'node:fs';
import { z } from 'zod';

// Locally, read backend/.env if it exists (Node's built-in loader, no library needed). Variables
// already set in the shell win over the file. Tests never read .env: their config sets everything.
if (process.env.NODE_ENV !== 'test' && existsSync('.env')) process.loadEnvFile('.env');

/**
 * Every setting the API needs, validated once at startup. If something is missing or malformed,
 * the server refuses to start and says exactly what, instead of failing later inside a request.
 * This is the only file that reads process.env.
 */
const envSchema = z.object({
  // S18: no default. A default of 'development' meant a production server that forgot it allowed
  // any CORS origin and let db:reset run: a missing NODE_ENV must stop the start instead.
  NODE_ENV: z.enum(['development', 'test', 'production'], {
    error: 'NODE_ENV is required: development, test or production',
  }),
  PORT: z.coerce.number().int().positive().default(3000), // env values are strings: "3000" -> 3000
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DB_HOST: z.string().min(1, 'DB_HOST is required'),
  DB_PORT: z.coerce.number().int().positive().default(5432),
  DB_USER: z.string().min(1, 'DB_USER is required'),
  DB_PASSWORD: z.string().min(1, 'DB_PASSWORD is required'),
  DB_NAME: z.string().min(1, 'DB_NAME is required'),
  // Managed Postgres (e.g. Neon) needs TLS. The Docker DB (local, and on the VPS inside the stack's
  // private network) has no certificate.
  DB_SSL: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),

  // SECURITY: anyone who knows the secret can sign admin tokens. 32+ characters, e.g. `openssl rand -hex 32`.
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters (e.g. openssl rand -hex 32)'),

  // SECURITY (S3): other websites allowed to call the API from a browser, comma-separated, e.g.
  // "http://localhost:5500". R18: unset = same-origin only in production (the VPS serves site and API
  // on one origin), any origin elsewhere (local dev). See createApp().
  CORS_ORIGINS: z
    .string()
    .optional()
    .transform((value) => {
      const list = value?.split(',').map((origin) => origin.trim()).filter(Boolean);
      return list?.length ? list : undefined; // 'CORS_ORIGINS=' (empty) means unset, not "block everyone"
    })
    .pipe(z.array(z.url({ protocol: /^https?$/, error: 'CORS_ORIGINS must be URLs such as https://example.com' })).optional())
    // A browser's Origin header is scheme + host (+ port), never a path or trailing slash: compare like with like.
    .transform((urls) => urls?.map((url) => new URL(url).origin)),

  // How many reverse proxies sit in front of the API (on the VPS: the server's edge + this project's
  // gateway = 2; plus 1 if Cloudflare ever proxies the domain). Express then takes the
  // client IP from X-Forwarded-For, which the rate limits count by. Never set it higher than the real
  // number: anyone could then fake that header and get a fresh limit with every request.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),

  // SECURITY (S14): read only by the migrate step, which connects as the schema's owner. When set, it
  // creates/updates this login role and grants it only what the API needs (db/appRole.ts); the API
  // itself then connects as it (its own DB_USER). Unset = one role for everything (local dev, tests).
  DB_APP_USER: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, 'DB_APP_USER must be a lowercase Postgres role name').optional(),
  DB_APP_PASSWORD: z.string().min(16, 'DB_APP_PASSWORD must be at least 16 characters').optional(),
}).superRefine((config, ctx) => {
  if (Boolean(config.DB_APP_USER) !== Boolean(config.DB_APP_PASSWORD)) {
    ctx.addIssue({ code: 'custom', path: ['DB_APP_USER'], message: 'DB_APP_USER and DB_APP_PASSWORD go together: set both or neither' });
  }
  if (config.DB_APP_USER && config.DB_APP_USER === config.DB_USER) {
    ctx.addIssue({ code: 'custom', path: ['DB_APP_USER'], message: 'DB_APP_USER must differ from DB_USER (the owner that runs migrations)' });
  }
});

export type Env = z.infer<typeof envSchema>;

/** Validates an environment object. Exported so tests can check the rules without touching process.env. */
export const parseEnv = (env: NodeJS.ProcessEnv) => envSchema.safeParse(env);

const parsed = parseEnv(process.env);

if (!parsed.success) {
  // z.prettifyError lists every problem at once, e.g. "✖ JWT_SECRET must be at least 32 characters"
  console.error(`Invalid configuration (see backend/.env.example):\n${z.prettifyError(parsed.error)}`);
  process.exit(1);
}

export const env: Env = parsed.data;
