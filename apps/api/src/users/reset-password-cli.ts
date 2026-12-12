// `pnpm admin:reset-password <email>` (and `reset-password.js` in an installed Rampart's app
// folder): runs `runResetPassword` with DATABASE_URL and the FIPS mode from the environment, and
// prints its message, the temporary password only on stdout. A failure prints by the rule the
// logger keeps (`describeFailure`), never the database password.
import { loadConfig } from '../config';
import { describeFailure } from '../security/cli-failure';
import { runResetPassword } from './reset-password';

async function main(): Promise<void> {
  let url: string | null = null;
  try {
    const config = loadConfig(process.env);
    url = config.databaseUrl;
    const result = await runResetPassword(process.argv.slice(2), url, { config });
    (result.code === 0 ? console.log : console.error)(result.message);
    process.exitCode = result.code;
  } catch (error) {
    console.error(`Could not reset: ${describeFailure(error, url)}`);
    process.exitCode = 1;
  }
}

await main();
