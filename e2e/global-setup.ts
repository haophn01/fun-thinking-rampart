// Checks the run's bucket and gives every e2e server its own Postgres database.
// playwright.config.ts calls both while it loads, not as Playwright's `globalSetup`: Playwright
// starts the config's webServer before `globalSetup`, and that server needs its database URL and
// its bucket in its env. Workers load the config too, and inherit what these record, so their
// calls make and send nothing.
import {
  E2E_SERVERS,
  createE2eDatabases,
  dropE2eDatabases,
  e2eDatabase,
  e2eDatabaseEnvKey,
  probeTls,
  requireE2eDatabaseUrl,
} from './helpers/databases.ts';
import { anonymousHead, e2eBucket } from './helpers/object-store.ts';

/**
 * Throws naming TEST_DATABASE_URL when it is unset, and with the contract's TLS message when the
 * server doesn't speak TLS. Then it makes one database per server in `E2E_SERVERS` and records
 * each URL (`E2E_DATABASE_URL_<SERVER>`) and the names (`E2E_DATABASES`) in `env`. On a failure it
 * drops what it made. A second call with the same `env` does nothing.
 */
export async function setupE2eDatabases(
  env: NodeJS.ProcessEnv,
  log: (line: string) => void = console.log,
): Promise<void> {
  if (env.E2E_DATABASES !== undefined) return;
  const adminUrl = requireE2eDatabaseUrl(env);
  await probeTls(adminUrl);
  const host = new URL(adminUrl);
  log(`e2e: TLS probe passed (sslmode=require to ${host.hostname}:${host.port || '5432'})`);

  const databases = Object.entries(E2E_SERVERS).map(([server, { tls }]) => ({
    server,
    ...e2eDatabase(server, { adminUrl, tls }),
  }));
  const names = databases.map((database) => database.name);
  try {
    await createE2eDatabases(adminUrl, names);
  } catch (error) {
    await dropE2eDatabases(adminUrl, names);
    throw error;
  }
  for (const { server, url } of databases) env[e2eDatabaseEnvKey(server)] = url;
  env.E2E_DATABASES = JSON.stringify(names);
  log(`e2e: made ${String(names.length)} databases (${names.join(', ')})`);
}

/** Set once the run's bucket is checked: workers load the config again and skip the probe. */
export const E2E_BUCKET_CHECKED = 'E2E_BUCKET_CHECKED';

/**
 * Checks the run's bucket once, in the main process. With TEST_S3_REQUIRED=true and no bucket it
 * throws (`e2eBucket`). With one, an unsigned HEAD of the bucket must get an HTTP answer, any
 * answer (RustFS answers 403): a connection error, or no answer in 10 s, stops the run, naming
 * TEST_S3_ENDPOINT. Then it logs one line, the bucket in use or that there is none, and marks
 * `env`, so a second call with the same `env` does nothing.
 */
export async function setupE2eBucket(
  env: NodeJS.ProcessEnv,
  log: (line: string) => void = console.log,
): Promise<void> {
  const bucket = e2eBucket(env);
  if (env[E2E_BUCKET_CHECKED] !== undefined) return;
  if (bucket === null) {
    log('e2e: no bucket (TEST_S3_* unset), so the hosted checks skip');
  } else {
    try {
      await anonymousHead(`${bucket.endpoint}/${bucket.bucket}`);
    } catch (error) {
      const reason =
        error instanceof Error
          ? ((error as NodeJS.ErrnoException).code ?? error.message)
          : 'failed';
      // No cause: it could carry TEST_S3_ENDPOINT as given, credentials and all.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(
        `TEST_S3_ENDPOINT doesn't answer an anonymous HEAD of bucket ${bucket.bucket} (${reason}): start the bucket (see the Smoke recipe), or unset TEST_S3_*`,
      );
    }
    // The origin only: no path, and no credentials if the URL had any.
    log(`e2e: bucket ${bucket.bucket} at ${new URL(bucket.endpoint).origin}`);
  }
  env[E2E_BUCKET_CHECKED] = 'true';
}
