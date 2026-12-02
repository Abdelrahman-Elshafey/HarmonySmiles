# Part 20: Admin Auth (Stage 7)

Parts 08 and 09 built a login that hands out a JWT and a middleware that checks it. It worked, but the token had two weaknesses (audit item S5):

1. **It lasted 24 hours.** Anyone who copied it, from a shared computer or through a script injected into the page (the token sits in `localStorage`, readable by any JavaScript on the page), had a whole day of admin access.
2. **Nothing could stop it.** The middleware only checked the signature. Deleting an admin from the database changed nothing: their token kept working until it expired.

The owner's decision (Q4) was to **keep the JWT and harden it**, rather than switch to server-side sessions. This part explains the three changes, and why "keep the JWT" was a reasonable choice.

## 1. Why a JWT can't be "logged out"

A JWT is a **signed statement**: "admin 1, called `clinic`, valid until 17:00", plus a signature that only the server's secret can produce. To verify it, the server needs only the secret and the clock. It doesn't look anything up.

That is the JWT's strength (no session table, no lookup) and also its weakness: the server has no list of valid tokens, so it has nothing to cross a token off. "Logout" in the frontend only deletes the browser's copy. A copy taken earlier keeps working.

There are three common answers:

| Approach | How it works | Cost |
|---|---|---|
| Short expiry | A stolen token is only useful for a short time | More frequent logins |
| Check the DB on each request | The token says who you are; the DB says whether you still count | One query per admin request |
| Server-side sessions or a deny list | The server stores sessions (or revoked tokens) and checks every request | A table, cleanup of old rows, more code |

Q4 picked the first two. The third is what a real clinic with several staff accounts would want (v2); for a portfolio with one admin, it's more machinery than the risk justifies.

## 2. Eight hours instead of a day

```ts
// src/utils/jwt.ts
export const TOKEN_LIFETIME = '8h';

export function signToken(payload: jwtPayload): string {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: TOKEN_LIFETIME, algorithm: 'HS256' });
}
```
`jsonwebtoken` writes two numbers into the token: `iat` (issued at) and `exp` (expires), both in seconds since 1970. `jwt.verify` compares `exp` with the current time and throws `TokenExpiredError` once it has passed. The middleware's `catch` turns that into a 401, and the dashboard's `adminFetch` sends the admin back to the login page.

**Why 8 hours:** it covers one working day at the clinic. An admin logs in once in the morning; a token copied today is useless tomorrow.

**How the test checks it without waiting 8 hours.** `jsonwebtoken` reads the time through `Date.now()`, and `setNow()` (Part 14) fakes `Date`. So the test signs a token at 09:00, moves the clock to 16:59 (still valid), then to 17:01 (refused):
```ts
setNow(MONDAY_9AM_ZURICH);
const auth = adminAuth();
setNow('2026-03-02T15:59:00Z'); // 7 h 59 min later -> 200
setNow('2026-03-02T16:01:00Z'); // 8 h 1 min later  -> 401
```
To make sure a test really guards the change, break the code on purpose: with `TOKEN_LIFETIME` set back to `'1d'`, this test fails. A test that passes with or without your change proves nothing.

## 3. Does this admin still exist?

```ts
// src/middlewares/auth.middleware.ts (after the signature check)
try {
  const admin = await findAdminByIdService(payload.adminId);
  if (!admin) {
    next(new AppError(SESSION_ERROR, 401));
    return;
  }
  req.admin = { adminId: admin.id, username: admin.username };
  next();
} catch (error) {
  next(error);
}
```
The SQL lives in `auth.service.ts`, like all SQL (the layering rule): `SELECT id, username, created_at FROM admins WHERE id = $1`. It's a lookup by primary key, so it uses the primary-key index and takes well under a millisecond: a cheap price for revocation.

Three details that matter:

- **Two separate `try` blocks.** A bad token is the client's problem (401). A DB that's down is the server's problem, so it's a 500, and `/health/db` will show it. With one big `try`/`catch` that answers 401 to everything, a DB outage would look like "everyone's session expired", and the dashboard would keep sending the admin to the login page instead of showing an error.
- **The DB row wins over the token.** `req.admin.username` comes from the row, not the token, so a renamed admin shows up under their current name.
- **The middleware is now `async`.** Express 5 handles a rejected promise from a middleware, but we still call `next(error)` ourselves, like the controllers do, so the flow is the same everywhere.

**What this doesn't cover:** changing an admin's password doesn't end their existing sessions. Doing that needs one more piece of state per admin (for example a `sessions_valid_after` time the middleware compares with `iat`). It's noted in the audit for v2.

## 4. Don't trust the payload's shape

Before:
```ts
return jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as jwtPayload;
```
`as jwtPayload` tells TypeScript "trust me": it checks nothing when the code runs. A valid signature proves *we* signed the token, not that it has the shape this version of the code expects (a token signed by an older version, or by a test, could have `adminId: "1"`). Now zod checks it, the same way every request body is checked:
```ts
const payloadSchema = z.object({
  adminId: z.number().int().positive(),
  username: z.string().min(1),
});

const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
const { adminId, username } = payloadSchema.parse(decoded);
return { adminId, username };
```
`parse` throws on a bad shape, and the middleware's existing `catch` makes it a 401. Returning only `{ adminId, username }` also drops `iat`/`exp`, so `req.admin` holds exactly what its type says.

## 5. What it did to the tests

Until now, `adminAuth()` produced a token that passed without the DB, so two fast (no-DB) tests used it to reach validation. Now every admin request queries `admins`, so:

- Those two tests moved into `admin.routes.db.test.ts`.
- A new helper `createTestAdmin()` inserts the admin that `adminAuth()`'s token belongs to (id 1 after `resetTables()`), and each admin DB suite calls it in `beforeEach`.
- New tests: a deleted admin's token gets a 401 right away, the 8-hour limit, and a validly signed token with a bad payload gets a 401.

**Takeaway:** a JWT answers "who signed this, and is it still in date?" Only the database can answer "should this person still get in?" Keep tokens short, and ask the DB when it matters.
