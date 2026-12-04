import * as m0001 from './0001_initial.js';
import * as m0002 from './0002_constraints.js';
import * as m0003 from './0003_patient_identity.js';
import * as m0004 from './0004_admin_audit_log.js';
import * as m0005 from './0005_audit_system_rows.js';

export interface Migration {
  /** Unique, sortable name: NNNN_snake_case. Recorded in schema_migrations once applied. */
  name: string;
  /** Plain SQL, run inside one transaction (all of it, or none of it). */
  up: string;
}

/**
 * Every migration, in order. Add new ones at the bottom ({ name: 'NNNN_…', up: mNNNN.up }).
 * An explicit list (instead of scanning the folder) is type-checked, ends up in dist/ through the
 * normal build, and makes the order obvious. Migrations are forward-only: to undo something,
 * write a new migration that reverses it.
 * Each one must keep the PREVIOUS release working ("expand, then contract"): add a column, table or
 * rule in one release, and remove what it replaces in a later one. The old API keeps running for a
 * few seconds after `migrate` during a deploy, and a rollback runs it on the new schema for good.
 */
export const migrations: Migration[] = [
  { name: '0001_initial', up: m0001.up },
  { name: '0002_constraints', up: m0002.up },
  { name: '0003_patient_identity', up: m0003.up },
  { name: '0004_admin_audit_log', up: m0004.up },
  { name: '0005_audit_system_rows', up: m0005.up },
];
