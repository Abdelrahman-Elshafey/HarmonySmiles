# Part 21: QA Review Fixes (Stage 7b)

After Stage 7, the whole backend, the frontend scripts that call it and every doc were reviewed the way a QA engineer would: "where does the code break a promise, and where do the docs promise something the code doesn't do?" This part goes through what was found. Each fix is small; the lessons are in *why* each bug could exist.

A habit used throughout: **reproduce first.** Two of these bugs were proven with a throwaway script or test before anything was changed, and every backend fix starts with a test that fails for the right reason.

## 1. `toISOString()` is a UTC date (B17)

The booking form limited the date picker like this:
```js
const today = new Date();
dateInput.min = today.toISOString().split('T')[0];
dateInput.max = oneMonthOut.toISOString().split('T')[0]; // oneMonthOut = new Date(y, m, d), local midnight
```
`toISOString()` always answers in **UTC**. In Zurich (UTC+1, +2 in summer):
- `oneMonthOut` is *local* midnight, which is 23:00 UTC **the day before**. So `max` was always one day short: on 2 March, the API allows 2 April, but the picker stopped at 1 April.
- Between 00:00 and 01:00 in Zurich, UTC is still yesterday, so `min` allowed yesterday.

The fix asks for today's date **in the clinic's time zone**, the same date the API uses, and formats it from the date's own fields:
```js
const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: 'numeric', day: 'numeric',
}).formatToParts(new Date());
```
`formatToParts` returns the pieces (`year`, `month`, `day`) separately, so nothing depends on how a locale happens to order them. **Rule of thumb:** a calendar date ("2 April") isn't an instant. Never send it through UTC: build it from year, month and day, and format it from year, month and day.

## 2. A rule that only runs on reads (B18)

Q2 says an appointment nobody confirmed becomes Cancelled once its day ends. There's no cron job: `closeFinishedDays()` runs lazily, before every admin read. But a status change didn't run it, so the same request had two answers:

| What happened first | `PATCH …/complete` on yesterday's Pending appointment |
|---|---|
| Nothing | **200**: it becomes Completed |
| Someone opened the dashboard | **409**: the sweep had already made it Cancelled, and Cancelled is final |

That was proven with a test before fixing it. The fix is one line at the start of `changeAppointmentStatus`: `await closeFinishedDays();`.

**Lesson:** a lazy rule ("apply it when someone looks") has to run before *every* operation that depends on it, not only the ones that display data. Otherwise behavior depends on the order of unrelated requests, the hardest kind of bug to reproduce from a user's report.

## 3. When the cleanup fails too (R9)

```ts
} catch (error) {
  await client.query('ROLLBACK'); // what if THIS throws?
  throw error;
} finally {
  client.release();
}
```
If the connection itself died (the DB restarted mid-transaction), `ROLLBACK` throws as well. Two things went wrong:
1. The `ROLLBACK` error ("Connection terminated unexpectedly") **replaced** the real cause, so the logs pointed at the symptom.
2. `release()` with no argument put the dead connection **back into the pool**, ready for the next request.

The fix:
```ts
} catch (error) {
  try {
    await client.query('ROLLBACK');
    client.release();
  } catch (rollbackError) {
    logger.warn({ err: rollbackError }, 'ROLLBACK failed, discarding the connection');
    client.release(rollbackError instanceof Error ? rollbackError : true); // destroy, don't reuse
  }
  throw error; // the original cause
}
```
`release(err)` is pg's way of saying "this client is broken, close it". The test makes a transaction kill its own connection (`SELECT pg_terminate_backend(pg_backend_pid())`), then checks that the error is the real one (Postgres code `57P01`) and that the next query still works.

### The test found a worse bug: an `'error'` nobody hears (R10)

The R9 test passed on Windows and then failed in CI on Linux, with an *unhandled* `Connection terminated unexpectedly`. The cause is a rule of Node's `EventEmitter`: **an `'error'` event that nobody listens to is thrown**, and an exception thrown from inside a socket handler ends the whole process.

A pg client emits `'error'` when its connection drops while no query is running. Idle clients in the pool are fine: the pool listens for them. But `pg-pool` *removes* its listener while a client is checked out. So in a transaction, if the connection drops *between* two queries, nothing listens, and the API crashes. On Windows, the `ROLLBACK` happened to be sent before the disconnect arrived, so the failure went to that query instead of the event. On Linux, the disconnect arrived first.

The fix listens while the client is held:
```ts
const onConnectionError = (err: Error) => logger.warn({ err }, 'database connection lost during a transaction');
client.on('error', onConnectionError);
const releaseHealthy = () => {
  client.removeListener('error', onConnectionError); // or listeners pile up on a reused client
  client.release();
};
```
The listener only logs: the failed query (or `ROLLBACK`) already reports the error to the caller. To make the test fail the same way on every OS, it now waits for the client's `'end'` before it continues, so the disconnect always lands while no query is running. It was then run on Linux in a `node:24` container (the same as CI) before being pushed again.

**Two lessons:** a test that only fails on one OS is telling you about a timing difference, and the bug is real on the OS where it fails. And whenever you hold something that emits events (a socket, a DB client, a stream), ask: "who listens for its `'error'` right now?"

## 4. Which IP is "the client"? Logs too (R8)

Part 19 taught Express to read the real client IP from `X-Forwarded-For` (`trust proxy`), and the rate limits use `req.ip`. But the request log was set up separately and used `remoteAddress`: the other end of the TCP connection. Behind Caddy, that's Caddy for every request.

pino-http hands the serializer the original request as `req.raw`, so the log can use the same IP as the rate limits:
```ts
req: (req: { id: string; method: string; url: string; raw: Request }) => ({ ..., ip: req.raw.ip }),
```
To test a log line, the test needs the log. So `createApp()` now accepts an optional `logger`: the test passes a pino logger that writes into an array, sends a request with `X-Forwarded-For: 203.0.113.7` and reads the line back. This is the same idea as `createShutdown()`'s fakes in Part 15: **pass dependencies in, and tests can see them.**

## 5. Name your columns (S11)

Standing rule 4 says: never `SELECT *` in anything sent to a client. Four queries broke it (`a.*`, `SELECT *`, `RETURNING *`). Nothing private leaked *today*, and that's exactly the trap: the day someone adds an `internal_note` column, `*` sends it to the browser without anyone deciding to. Now one list, `APPOINTMENT_FIELDS`, names the columns, and a test pins the exact keys of each admin response. Adding a field to a response becomes a deliberate change that the test makes visible.

## 6. The frontend's mirror of the API (B19, B20)

- **B19, the phone:** the API accepts `079 123 45 67` and cleans it up (`normalizePhone`, Part 17), but the form joined the country code to the raw input and then refused the spaces. `buildFullPhone()` now applies the same steps as the API. A client-side check that's *stricter* than the server just rejects valid users.
- **B20, expired tokens:** with 8-hour tokens (Part 20), an old token was left in `localStorage` every morning. The login page saw "a token" and went to the dashboard, which got a 401 and went back to the login page. `getToken()` now reads the token's `exp`, *without verifying the signature*. That's fine here: it only decides whether to throw a token away, never whether to trust one. Only the API can verify it.

## 7. Docs that disagree with the code (T5)

The review also found docs that described an older version of the code: "`closePool()` exists only for the seed" (shutdown, the migrator and the tests use it too), a booking route that listed only one of its 409s, a config file name that no longer exists, a deploy command that only worked by accident when a `.env` was present.

None of this breaks anything at runtime, but a wrong doc is worse than none: the next person (or the next AI session) trusts it. That's why every stage ends with the docs checklist, and why stale text gets **rewritten**, not left with a note on top.

**Takeaway:** most of these bugs lived in the *seams*: between the frontend's copy of a rule and the API's, between a lazy rule and the operations that skip it, between a happy path and its cleanup. When you review, look hardest wherever one rule exists in two places.
