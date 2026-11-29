import { fileURLToPath } from 'node:url';
import { prepareDatabase } from '../src/audit/prepare';
import { loadConfig } from '../src/config';
import { openPgDb } from '../src/db';
import { createLogger } from '../src/logger';
import { describeUrl } from '../src/security/database-url';
import {
  MIGRATE_USAGE,
  RoleSetupError,
  UsageError,
  grantAppRole,
  parseMigrateArgs,
  roleNameProblem,
} from './pg/roles';

/**
 * `apps/api/db/pg/migrations`. This file is in `db/` and its tsup bundle in `dist/`, both one
 * level below `apps/api`, so the same relative URL finds the folder from source and the build.
 */
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../db/pg/migrations', import.meta.url));

// `pnpm db:migrate [--app-role <role>]`: applies pending migrations to the Postgres at
// DATABASE_URL, then chains any audit events written before the hash chain (once). The server
// also does this on start, so this is for migrating without starting it. A second run is a no-op.
// With `--app-role`, DATABASE_URL is the owner's, and the named role is then given exactly the
// app's rights (`grantAppRole`). No line names the password: only host, port and database.
const log = createLogger('info');
try {
  const { appRole } = parseMigrateArgs(process.argv.slice(2));
  const problem = appRole === null ? null : roleNameProblem(appRole);
  if (problem !== null) throw new RoleSetupError(`the app role name ${problem}`);
  const config = loadConfig(process.env);
  if (config.databaseUrl === null) {
    throw new Error(
      'DATABASE_URL is not set: Rampart keeps its data in Postgres (see the Smoke recipe)',
    );
  }
  const url = config.databaseUrl;
  const handle = openPgDb(url, { max: 1 });
  try {
    await prepareDatabase({ url, db: handle.db, migrationsFolder: MIGRATIONS_FOLDER }, log);
  } finally {
    await handle.close();
  }
  log.info({ database: describeUrl(url) }, 'migrations applied');
  if (appRole !== null) {
    const granted = await grantAppRole(url, appRole);
    log.info({ appRole: granted.app, tables: granted.tables }, 'app role granted');
  }
} catch (error) {
  if (error instanceof UsageError) log.fatal(MIGRATE_USAGE);
  else log.fatal({ err: error }, 'migration failed');
  process.exitCode = 1;
}
