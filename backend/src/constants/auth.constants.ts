// Admin account limits, shared by the login validator and the seed (auth.service.ts).

/** The `admins.username` column is VARCHAR(50). */
export const ADMIN_USERNAME_MAX_LENGTH = 50;

export const ADMIN_PASSWORD_MIN_LENGTH = 12;
/** bcrypt only uses the first 72 bytes of a password and silently ignores the rest. */
export const ADMIN_PASSWORD_MAX_BYTES = 72;
