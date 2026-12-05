import { fileURLToPath } from 'node:url';
import { describeFileStore, openFileStore } from '../storage';
import { buildApp } from './app';
import { prepareDatabase } from './audit/prepare';
import { databaseUsesTls, loadConfig } from './config';
import { openPgDb } from './db';
import { createLogger } from './logger';
import { describeUrl } from './security/database-url';
import { startInstalled, startMode } from './security/installed-start';
import { loadSecretKey } from './security/secret-key';
import { assertSafeStartup } from './security/startup';

/**
 * `apps/api/db/pg/migrations`. This file is in `src/` and the tsup bundle in `dist/`, both one
 * level below `apps/api`, so the same relative URL finds the folder from source and the build.
 */
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../db/pg/migrations', import.meta.url));

/** How long a server that failed to start may take to end on its own before it is made to. */
const FATAL_EXIT_GRACE_MS = 5_000;

// Start-up order: config, the startup check (which requires DATABASE_URL, and the S3_ settings
// when hosted), then by mode, then listen.
// - Local and hosted: the secret key, the file store, open the Postgres pool, migrate, chain the
//   audit events written before the hash chain (once). With the S3_ settings the file store is
//   the bucket, checked with one signed HEAD; otherwise it is the folder at STORAGE_PATH, which
//   it creates on the first upload, so start-up never writes there.
// - Installed: the runtime checks in `security/installed-start.ts` (install.json, the key and its
//   lock, the folder store, the pool, the limited role, the schema level). It never migrates or
//   backfills: the installer runs `db:migrate --app-role` as the owner.
// An unsafe config, a bad key or a bucket that fails its check stops before the database is
// touched. Any failure logs one fatal line and exits 1.
// Two info lines say where the data lives, for the operator to check: `file store opened` once
// the store is open (the bucket and its endpoint's origin, or the folder), and `database ready`
// once the database is (host:port/database, whether its URL requires TLS, and the mode). Neither
// holds a key, a secret, a password or a URL.
try {
  const config = loadConfig(process.env);
  assertSafeStartup(config);
  const log = createLogger(config.logLevel);
  // assertSafeStartup refused a config without one (database-url-required).
  const url = config.databaseUrl ?? '';
  let opened;
  if (config.installed) {
    opened = await startInstalled(config, log, { migrationsFolder: MIGRATIONS_FOLDER });
  } else {
    const secretKey = loadSecretKey(config, log);
    const store = await openFileStore(config);
    log.info(describeFileStore(config), 'file store opened');
    const handle = openPgDb(url);
    try {
      await prepareDatabase({ url, db: handle.db, migrationsFolder: MIGRATIONS_FOLDER }, log);
    } catch (error) {
      await handle.close();
      throw error;
    }
    opened = { secretKey, store, handle };
  }
  const { secretKey, store, handle } = opened;
  log.info(
    { database: describeUrl(url), tls: databaseUsesTls(url), mode: startMode(config) },
    'database ready',
  );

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
  // Exit 1 by ending, not by process.exit: process.exit shuts Node's V8 platform down while the
  // isolate still runs, and a background compile job waiting for a garbage collection then never
  // ends, so the process can hang after this line (seen on Linux right after start-up). An
  // ordinary end tears the isolate down first. If a handle left open keeps it running, it is
  // ended with process.exit after FATAL_EXIT_GRACE_MS, once start-up's compile work is done.
  process.exitCode = 1;
  setTimeout(() => process.exit(1), FATAL_EXIT_GRACE_MS).unref();
}
