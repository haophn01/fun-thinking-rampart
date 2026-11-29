// Playwright's globalTeardown: drops every database the global setup made for this run. A run
// that never gets here (a failed build, a killed process) leaves them to H1's 6 h cleanup.
import { dropE2eDatabases } from './helpers/databases.ts';

/** Drops the databases `env` records, then forgets them. Nothing recorded: does nothing. */
export async function teardownE2eDatabases(env: NodeJS.ProcessEnv): Promise<void> {
  const recorded = env.E2E_DATABASES;
  const adminUrl = env.TEST_DATABASE_URL;
  if (recorded === undefined || adminUrl === undefined || adminUrl === '') return;
  const names = JSON.parse(recorded) as string[];
  await dropE2eDatabases(adminUrl, names);
  delete env.E2E_DATABASES;
}

/** Playwright passes its config, which the teardown doesn't need. */
export default async function globalTeardown(): Promise<void> {
  await teardownE2eDatabases(process.env);
}
