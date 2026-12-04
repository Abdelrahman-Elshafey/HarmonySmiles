# Part 27: Black-box API tests (Stage 12)

Every test before this stage was **white-box**: it imported the backend's own code (`createApp()`, services, validators) and ran inside it. That's the right tool for details, like freezing the clock or checking one SQL rule, but it has two blind spots. It never sees what sits *in front of* the API (the gateway, its headers, its error pages), and it can only test *this* TypeScript code. Stage 12 adds tests that know the API only from the outside. That fixes T14 in [CODE_AUDIT](../CODE_AUDIT.md).

## 1. Black-box: only what the browser sees

`api-tests/` is its own small project, outside `backend/`. Its tests send plain HTTP to an address and check the answers: status codes, the `{ success, message, data }` shape, the exact messages the pages show. Nothing is imported from the backend. That gives two properties:

- **It checks the real chain.** The request goes gateway → API → database, in the production stack, as on the server. The 404 page without security headers (S28) was invisible to the old tests, and this suite catches it.
- **It's language-neutral.** If the backend were ever rewritten, in C# for example (Stage 13), "done" would mean "passes the same tests".

## 2. Proving a test can fail

A test you have never seen fail proves nothing: it might pass whatever the server does. So the Caddyfile from before the S28 fix was put back and the gateway reloaded. Exactly one test failed, the one about headers on a 404, and the others still passed. That's a **negative control**: break the thing on purpose and watch the right test, and only that test, go red.

## 3. One machine, many visitors

The API allows 10 bookings an hour and 10 failed logins per 15 minutes **per visitor IP**. Every test runs on one machine, so after ten requests the tests would block each other. The fix copies what the server's edge does for real visitors: it sends the visitor's address in `X-Forwarded-For`, and the gateway trusts that header from private addresses only. The tests run in a container **inside the stack's private network** (`run.sh`), so they can do the same. Each test gets its own address from `198.18.0.0/15`, a range reserved for testing.

This isn't a hole: from the internet, a request reaches the gateway only through the edge, which replaces whatever `X-Forwarded-For` a visitor sends (S13). And the rate-limit test itself proves the separation: one visitor is blocked after 10 requests while the next visitor still gets through.

## 4. Real time

White-box tests freeze the clock (`setNow`). From outside, the server's clock is real, so the tests take dates the way a patient would:

- **Ask the API for a free slot**, starting **tomorrow**, never today. A slot an hour from now could pass its 1-hour notice in the middle of a test, and the test would fail only sometimes. A test that fails only sometimes (a *flaky* test) is worse than none, because people learn to ignore it.
- **Use clinic time** (`Europe/Zurich`) to work out "tomorrow" and "Saturday", whatever time zone the test machine is in.
- **Leave behind no state the next run depends on:** every booking uses a new random phone and its own slot, so the suite passes twice in a row on the same database. A run never depends on what an earlier run left behind.

What *needs* a frozen clock (the end-of-day sweep, no-show, completing a visit) stays in the DB tests. Each kind of test does what it's good at.

## 5. In CI

The `stack` job already started the whole production stack. It now seeds a throwaway admin and runs `sh api-tests/run.sh`. The suite replaces that job's one-off 404 check, which it covers. 27 tests, about 2 seconds.

Result: 92 fast tests, 85 DB tests and 27 black-box tests.
