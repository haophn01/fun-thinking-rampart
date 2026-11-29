// `tsx db/sqlite-to-postgres/testing/make-fixture.ts <empty dir>`: builds a synthetic install by
// hand (`buildSqliteFixture`, at 0006 with a hashed chain), for trying the tool or the runbook on
// data that belongs to no one, then prints its paths and how to sign in. Never point it, or the
// tool, at an install's own data folder.
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildSqliteFixture, fixtureSummary } from './fixture';

const [target, ...extra] = process.argv.slice(2);
if (target === undefined || extra.length > 0) {
  console.error('Usage: tsx db/sqlite-to-postgres/testing/make-fixture.ts <empty dir>');
  process.exitCode = 1;
} else if (existsSync(target) && readdirSync(target).length > 0) {
  console.error(`${resolve(target)} isn't empty: give a new or empty folder`);
  process.exitCode = 1;
} else {
  for (const line of fixtureSummary(await buildSqliteFixture(resolve(target)))) console.log(line);
}
