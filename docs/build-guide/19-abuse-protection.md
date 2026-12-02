# Part 19 — Abuse Protection (Stage 6)

Everything so far assumed the people calling the API are trying to use it. This part is about the ones who aren't: a script that books every slot of the next month with fake patients, someone guessing the admin password, another website calling the API through its visitors' browsers. None of these need a clever exploit. They only need the API to say yes to everything, as fast as it can be asked.

## 1. Rate limits: how many, from whom, per how long

A **rate limit** answers "at most *N* requests per *window* per *key*", then refuses with **429 Too Many Requests**. We use `express-rate-limit` (the same as UrConnection), wrapped in one small helper so every limit looks the same:
```ts
export const limitRequests = ({ limit, windowMs, message, onlyFailures = false }: LimitOptions) =>
  rateLimit({
    limit,
    windowMs,
    keyGenerator: byIp,
    skipSuccessfulRequests: onlyFailures,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(message, 429)),
  });
```
- **`handler` → `AppError(…, 429)`**: the limit doesn't write its own response. It hands an error to `errorMiddleware`, so the client gets the usual `{ success: false, message }`, and the frontend shows `message` like any other error. Status codes are still decided in one place.
- **`standardHeaders`**: a `RateLimit` header tells well-behaved clients the limit and when it resets.
- **`byIp` uses `ipKeyGenerator`**: an IPv6 user controls a whole block of addresses, so the key is the block (a /56), not the single address. Otherwise one person could get a fresh limit per address.

The numbers come from asking "what does a real user need, and what does an attacker need?":

| Route | Limit | Why this number |
|---|---|---|
| `POST /admin/login` | 10 **failed** attempts / 15 min | `onlyFailures`: a correct login doesn't count, so the admin is never locked out by their own use. 10 guesses per 15 minutes makes guessing a decent password hopeless. |
| `POST /appointments` | 10 / hour | A family books a few appointments. Filling a month of slots takes ~350 requests. |
| `GET /available-slots` | 120 / 15 min | Every date the patient clicks is one request, so be generous; a scraper still gets stopped. |

The limiter sits **before** `validate()`. A request that fails validation still counts, so nobody gets to probe for free. (For login that's exactly the point: a 400 is a failure too.)

## 2. Who is "the client"? The proxy problem

A rate limit per IP is only as good as the IP. In production, the API sits behind **Caddy** (a reverse proxy): every request reaches Express *from Caddy*, so `req.ip` would be Caddy's address for everyone. One shared counter: the eleventh visitor in an hour couldn't book.

Caddy passes the real client's address along in the `X-Forwarded-For` header. Express reads it only if you tell it how many proxies to trust:
```ts
app.set('trust proxy', trustProxyHops); // TRUST_PROXY_HOPS: 0 locally, 1 behind Caddy
```
**Why not just trust it always?** Anyone can send that header. With no proxy in front (or a number higher than the real one), a script could send a different fake `X-Forwarded-For` on every request and get a fresh limit each time. So the setting must be **exactly** the number of proxies you really have. That's why it's a config value with a safe default of 0, and why two tests pin both sides:
- behind one proxy, two clients with different `X-Forwarded-For` have separate counters;
- with no trusted proxy, faking `X-Forwarded-For` doesn't reset anything.

## 3. A business limit: 2 upcoming bookings per phone (Q3)

The IP limit stops one network. A determined person can change networks, so the owner also decided a rule about the *data*: **a phone number may hold at most 2 upcoming appointments.** "Upcoming" = Pending or Confirmed and not yet started. It counts **every patient on that phone**, so adding family members doesn't get around it.

The check is a `SELECT count(*)` inside the booking transaction, and it has a classic trap: **two bookings at the same moment.** Both transactions count 1, both decide "fine", both insert, and the phone has 3. The database's isolation level doesn't save you here: under Postgres's default (*read committed*), each transaction sees only *committed* rows, and neither has committed yet.

The fix is to make bookings for the **same phone** take turns, with an **advisory lock**:
```sql
SELECT pg_advisory_xact_lock(1, hashtext($1))   -- $1 = the phone
```
- An advisory lock is a lock on *a number you choose*, not on a table or row. Postgres doesn't know what it means; your code does. `hashtext(phone)` turns the phone into that number, so each phone gets its own lock, and bookings for *different* phones never wait for each other.
- The first number (`1`) is a namespace. The two-number form keeps these locks apart from the migrator's one-number lock (Part 16).
- `_xact_` means it's released automatically at `COMMIT` or `ROLLBACK`. There's no way to forget to unlock it.

Now the second booking waits at that line until the first commits, and its count sees 2. The 409 says what to do: *"This phone number already has 2 upcoming appointments. Please call the clinic to book another one."*

## 4. A test that would catch the bug it's named after

The first version of the race test fired two bookings with `Promise.all` and expected one 201 and one 409. It passed. Then, to check it, the lock was deleted: **it still passed.** The two requests simply never overlapped; each transaction finished in a millisecond before the other began. A test that passes with and without the fix proves nothing.

The test that replaced it doesn't hope for a collision; it **arranges** one:
1. Open a second DB connection, `BEGIN`, take the phone's lock, insert the phone's 2nd appointment, and **don't commit**.
2. Start a booking over HTTP for the same phone. After 300 ms, check that it's still **waiting**.
3. `COMMIT` the other transaction. The booking now continues, counts 2, and gets the **409**.

Without the lock, step 2 fails: the booking doesn't wait; it counts 1 (the uncommitted row is invisible) and books. That was verified by removing the lock again. **Whenever you write a test for a race or a security rule, break the code on purpose once and watch the test fail.**

## 5. CORS: which websites may use the API from a browser

Browsers block a page on one origin from reading responses from another, unless the server allows it with `Access-Control-Allow-Origin`. `cors()` with no options allowed **every** origin (S3). Now the allowed sites come from config:
```ts
app.use(cors(corsOrigins ? { origin: corsOrigins } : {}));
```
- `CORS_ORIGINS` is a comma-separated list, **required in production** (the server refuses to start without it). Locally it can be empty, which means "any origin", so the frontend works from Live Server or a file.
- Each entry is reduced to its bare origin (`https://site.com/` → `https://site.com`), because that's what the browser's `Origin` header looks like. A trailing slash would otherwise never match.
- An empty `CORS_ORIGINS=` must mean "unset", not an empty list. An empty list would block *every* site, the opposite of what the line in `.env.example` intends. The config test pins it.

**What CORS is not:** a defense against scripts. `curl` doesn't care about CORS headers; the rate limits handle that. CORS protects *visitors*: it stops another website using their browser to call the API.

## 6. Security headers: `helmet`

`helmet()` adds a set of protective response headers in one line (S8): `X-Content-Type-Options: nosniff` (don't guess file types), `X-Frame-Options` (no embedding in someone else's frame), removal of `X-Powered-By: Express` (free information for attackers), and more. For a JSON API the risk is low, but the cost is one line. **HSTS** ("always use HTTPS") is switched off here and left to Caddy, which knows whether the site really runs on HTTPS; the same choice as UrConnection.

## 7. Why the app became a factory

Rate-limit counters live in memory, inside the limiter. With one shared `app`, every test in a file used the *same* counters: the booking tests book dozens of times from 127.0.0.1, so by the eleventh booking the tests would start failing on the limit they don't test. So `app.ts` now exports `createApp()`, the routers are factories too (`createPublicRouter()`, `createAdminRouter()`), and each test file builds a fresh app in `beforeEach`. `server.ts` calls `createApp()` once.

The factory takes optional overrides, `createApp({ corsOrigins, trustProxyHops })`, which default to `env`. Tests can check the CORS allowlist and proxy handling without changing environment variables. This is a small taste of **dependency injection**: pass in what a piece of code depends on, instead of letting it reach out for globals.

One honest limit: in-memory counters are per process. One API process on one VPS is exactly our setup. With several processes, each would count separately, and you'd move the counters to a shared store such as Redis.
