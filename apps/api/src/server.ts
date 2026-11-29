import { fileURLToPath } from 'node:url';
import { createLocalStore } from '../storage';
import { buildApp } from './app';
import { prepareDatabase } from './audit/prepare';
import { loadConfig } from './config';
import { openPgDb } from './db';
import { createLogger } from './logger';
import { loadSecretKey } from './security/secret-key';
import { assertSafeStartup } from './security/startup';

/**
 * `apps/api/db/pg/migrations`. This file is in `src/` and the tsup bundle in `dist/`, both one
 * level below `apps/api`, so the same relative URL finds the folder from source and the build.
 */
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../db/pg/migrations', import.meta.url));

// Start-up order: config, the startup check (which requires DATABASE_URL), the secret key, open
// the Postgres pool, migrate, chain the audit events written before the hash chain (once),
// listen. An unsafe config or a bad key stops before the database is touched. The file store
// creates its folder on the first upload, so start-up never writes to STORAGE_PATH. Any failure
// logs and exits 1.
try {
  const config = loadConfig(process.env);
  assertSafeStartup(config);
  const log = createLogger(config.logLevel);
  const secretKey = loadSecretKey(config, log);
  // assertSafeStartup refused a config without one (database-url-required).
  const url = config.databaseUrl ?? '';
  const handle = openPgDb(url);
  try {
    await prepareDatabase({ url, db: handle.db, migrationsFolder: MIGRATIONS_FOLDER }, log);
  } catch (error) {
    await handle.close();
    throw error;
  }

  const app = buildApp({
    config,
    db: handle.db,
    secretKey,
    store: createLocalStore(config.storagePath),
  });
  app.addHook('onClose', () => handle.close());
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void app.close().finally(() => process.exit(0));
    });
  }

  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  createLogger('info').fatal({ err: error }, 'api failed to start');
  process.exit(1);
}
