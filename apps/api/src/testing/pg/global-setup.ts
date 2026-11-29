import { checkPgServer, checkPgTestEnv } from './env';

/**
 * Global setup of the `api-pg` vitest project. Without TEST_DATABASE_URL the Postgres tests skip
 * (CI refuses to); with it, the server must be reachable, Postgres 17+, and allow CREATE DATABASE.
 */
export default async function setup(): Promise<void> {
  const url = checkPgTestEnv(process.env);
  if (url === null) return;
  await checkPgServer(url);
}
