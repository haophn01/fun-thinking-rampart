// Gives every e2e server its own Postgres database. playwright.config.ts calls this while it
// loads, not as Playwright's `globalSetup`: Playwright starts the config's webServer before
// `globalSetup`, and that server needs its database URL in its env. Workers load the config too,
// and inherit what this records, so their call makes nothing.
import {
  E2E_SERVERS,
  createE2eDatabases,
  dropE2eDatabases,
  e2eDatabase,
  e2eDatabaseEnvKey,
  probeTls,
  requireE2eDatabaseUrl,
} from './helpers/databases.ts';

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
