import { prepareDatabase } from '../src/audit/prepare';
import { loadConfig } from '../src/config';
import { openPgDb } from '../src/db';
import { createLogger } from '../src/logger';
import { describeUrl } from '../src/security/database-url';

// `pnpm db:migrate`: applies pending migrations to the Postgres at DATABASE_URL, then chains any
// audit events written before the hash chain (once). The server also does this on start, so
// this is for migrating without starting it. A second run is a no-op. No line names the
// password: only host, port and database.
const log = createLogger('info');
try {
  const config = loadConfig(process.env);
  if (config.databaseUrl === null) {
    throw new Error(
      'DATABASE_URL is not set: Rampart keeps its data in Postgres (see the Smoke recipe)',
    );
  }
  const url = config.databaseUrl;
  const handle = openPgDb(url, { max: 1 });
  try {
    await prepareDatabase({ url, db: handle.db }, log);
  } finally {
    await handle.close();
  }
  log.info({ database: describeUrl(url) }, 'migrations applied');
} catch (error) {
  log.fatal({ err: error }, 'migration failed');
  process.exitCode = 1;
}
