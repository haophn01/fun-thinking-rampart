import { fileURLToPath } from 'node:url';
import { describeFileStore, openFileStore } from '../storage';
import { buildApp } from './app';
import { prepareDatabase } from './audit/prepare';
import { databaseUsesTls, loadConfig } from './config';
import { openPgDb } from './db';
import { createLogger } from './logger';
import { describeUrl } from './security/database-url';
import { loadSecretKey } from './security/secret-key';
import { assertSafeStartup } from './security/startup';

/**
 * `apps/api/db/pg/migrations`. This file is in `src/` and the tsup bundle in `dist/`, both one
 * level below `apps/api`, so the same relative URL finds the folder from source and the build.
 */
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../db/pg/migrations', import.meta.url));

// Start-up order: config, the startup check (which requires DATABASE_URL, and the S3_ settings
// when hosted), the secret key, the file store, open the Postgres pool, migrate, chain the audit
// events written before the hash chain (once), listen. With the S3_ settings the file store is
// the bucket, checked with one signed HEAD; otherwise it is the folder at STORAGE_PATH, which it
// creates on the first upload, so start-up never writes there. An unsafe config, a bad key or a
// bucket that fails its check stops before the database is touched. Any failure logs and exits 1.
// Two info lines say where the data lives, for the operator to check: `file store opened` once
// the store is open (the bucket and its endpoint's origin, or the folder), and `database ready`
// once the database is (host:port/database, and whether its URL requires TLS). Neither holds a
// key, a secret, a password or a URL.
try {
  const config = loadConfig(process.env);
  assertSafeStartup(config);
  const log = createLogger(config.logLevel);
  const secretKey = loadSecretKey(config, log);
  const store = await openFileStore(config);
  log.info(describeFileStore(config), 'file store opened');
  // assertSafeStartup refused a config without one (database-url-required).
  const url = config.databaseUrl ?? '';
  const handle = openPgDb(url);
  try {
    await prepareDatabase({ url, db: handle.db, migrationsFolder: MIGRATIONS_FOLDER }, log);
  } catch (error) {
    await handle.close();
    throw error;
  }
  log.info({ database: describeUrl(url), tls: databaseUsesTls(url) }, 'database ready');

  const app = buildApp({ config, db: handle.db, secretKey, store });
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
