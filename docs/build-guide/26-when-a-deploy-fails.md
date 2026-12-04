# Part 26: When a deploy fails (Stage 0b review)

A code review of the live stack (the fifth audit pass) asked one question over and over: **what does a failure leave behind?** Not "does the deploy work" (it did), but "if step 4 of 7 fails at 2 a.m., what state is the server in, and does anything say so?" This part fixes the answers: B32, S27, S28, R19–R25 and D14 in [CODE_AUDIT](../CODE_AUDIT.md).

## 1. Change things in the order you can take back (R19)

The old deploy wrote the new `IMAGE_TAG` into `.env.prod`, then ran `docker compose up`, which replaces the API and starts `migrate`. If a migration failed, the new API waited forever for it, and the gateway answered 502. Worse, `.env.prod` already named the failed image, so a manual `dc up` repeated the failure.

The fix is about **order**. `docker compose run --rm migrate` with the new image comes first, while the old API keeps serving. A migration runs in one transaction: if it fails, it leaves nothing behind, and *nothing else has changed yet*. Only after it succeeds are `.env.prod` and the API touched. The rule in general: put the step most likely to fail before the steps that are hard to take back.

## 2. Undo on failure: a trap (R20)

Phase 1 checks out the new commit before anything else, and the gateway serves `frontend/` straight from that folder. So a deploy that failed half-way left the **new pages talking to the old API**, silently.

A shell `trap 'undo $?' EXIT` runs `undo` whenever the script ends, with its exit status. On 0 it does nothing; otherwise it goes back: the old checkout always, and the old image, `IMAGE_TAG` and gateway config if the deploy got that far. "That far" is recorded in flags set **just before** each step (`api_replaced=yes`, then `dc up`), so a step that failed half-way is undone too. `undo` itself runs with `set +e`: it should do as much as it can, not stop at its first problem.

## 3. Expand, then contract (R21)

The documented rollback, `deploy.sh <older commit>`, couldn't cross a migration: the older migrator saw a migration it didn't know and refused to start. Accepting it is only safe if the older code *works* on the newer schema, and that is a rule about how migrations are written, not about the migrator:

- **Expand**: release 1 adds the new column (nullable, or with a default). Old code ignores it; new code uses it.
- **Contract**: release 2, once nothing reads the old column, drops it.

Renaming a column in one step breaks the previous release, for a rollback and for the few seconds during every deploy when `migrate` has run but the old API still serves (section 1). With the rule, the migrator can accept a database that is only *ahead*: every migration of the code applied, the unknown ones all newer. It warns ("rollback?") and starts. A migration missing from the *middle*, or a database ahead while the code has pending ones (two branches), is still refused: those mean the history itself is wrong.

## 4. Backups: checks that depend on luck (R22, R24, R25, S27)

- **"Is it running?" is not "is there a database?"** The pre-deploy backup ran only if the `backup` container happened to be running. Restarting after its memory limit, it was skipped without a word. Now the question is whether the database volume exists, and the backup runs in a one-off container from the same service (`dc run --rm --no-deps backup once`), whatever the long-running one is doing. A failed backup stops the deploy.
- **Retention that can empty itself.** "Delete off-site dumps older than 30 days" is safe while new dumps arrive. If they stop (unnoticed), it deletes the oldest remaining one every run until the bucket is empty. Now the newest 10 always stay, however old. The test used a fake `rclone` (a 5-line script first in `PATH`) and a list of dump names: 12 old + 1 new deletes 3; 12 old and no new ones deletes 2 and then nothing, ever.
- **A key that can delete.** Retention needs delete rights, so whoever breaks into the server has them too. An R2 *bucket lock* makes the bucket itself refuse to delete a dump younger than 30 days, whoever asks.
- **Check every setting you need**, the secret too: an empty one passed the start check and then failed every copy with an error that named none.
- **Silence is the failure nobody sees** (R26). All of the above still only writes to `dc logs`. A *dead-man's switch* turns that around: instead of the server reporting problems (which it can't do if it's down), it reports **success**, and an outside service (healthchecks.io) emails you when a success is *missing*: a failed dump pings `/fail` at once, and a day with no ping at all (container stopped, server off) raises the alarm after 26 hours. The ping is retried 3 times, because a single lost ping is a false alarm, and it never fails the backup itself: the dump matters more than the message about it.

## 5. Two timers (R23)

`docker stop` sends SIGTERM and, after a grace period, SIGKILL. The API's graceful shutdown waits for requests in flight and forces its own exit after 10 s. Docker's default grace period is also 10 s: two timers racing, and the one that wins (SIGKILL) leaves no log line. `stop_grace_period: 15s` makes the API's own timer always fire first.

## 6. A tool that lies, and a negative control (S28)

The 404 page is served by Caddy's `handle_errors`, a separate route that the site's `header` block doesn't reach. The first check seemed to confirm it: busybox `wget -S` showed no headers on the 404. But busybox `wget` **stops at an error status before printing headers**, so it would have shown none either way. The check was repeated with Node's `fetch` from the `api` container: the old Caddyfile really sent the 404 without CSP and with `Server: Caddy`, and the fixed one (one `(security_headers)` snippet, imported in both places) sends them all. The CI step that now guards it was run against the old Caddyfile first and **failed**: a test you have never seen fail proves nothing.

## 7. Small ones (B32, D14)

- `response.json()` on the gateway's empty 502 threw "Unexpected end of JSON input" at the user. `readApiJson()` in `config.js` returns `{}` instead, and the page shows "The server did not answer".
- `env.ts` is the only file of the app that reads `process.env`, but importing it in Vitest's main process would *exit* that process if the app config is incomplete. So the test DB's settings live in `src/test/testDb.ts`, the one other reader.

## How it was tested

A throwaway clone with three extra commits: **B** adds a migration, **C** has one that fails, **D** has an API that crashes on start. Deployed in turn on the local production stack: B with the `backup` container stopped (the backup was taken anyway), C (migration rolled back, the old API never touched, still "release B" on the page), D (unhealthy, back on B by itself in 45 s), then a rollback to the release before B (started on the newer schema, with the warning). Everything the test created was removed afterwards.

Result: 89 fast tests and 85 DB tests, lint and typecheck clean, and a CI check for the 404 headers.
