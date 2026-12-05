// What fixtures.sql writes into the database before the tests run: keep the two files in step.

/** The test admin (its bcrypt hash is in fixtures.sql). */
export const TEST_ADMIN = { username: 'api-tests', password: 'api-tests-password' } as const;

/** One patient per scenario, found by phone. Their appointments are 7–28 days in the past. */
export const FIXTURE_PHONES = {
  /** A Pending and a Confirmed (10:00, 10:30) a week ago, never closed: the sweep's work. */
  sweep: '+41790000001',
  /** A Confirmed (10:00) and a Pending (10:30) two weeks ago: complete, no-show, refused confirm. */
  visit: '+41790000002',
  /** Born 1970, history@example.com; three weeks ago one Completed, NoShow, Cancelled and Pending. */
  history: '+41790000003',
  /** A Pending and a Confirmed four weeks ago: past bookings that must not count toward the cap. */
  cap: '+41790000004',
} as const;
