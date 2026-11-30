import { createLogger } from '../src/logger';
import {
  PROVISION_USAGE,
  UsageError,
  parseProvisionArgs,
  provisionDatabase,
  provisionSettingsFrom,
} from './pg/roles';

// `pnpm db:provision [--database rampart] [--owner rampart_owner] [--app rampart_app]`: makes an
// install's database and its owner and app roles on the Postgres at DATABASE_ADMIN_URL (a
// superuser's URL on this computer), with the passwords in RAMPART_DB_OWNER_PASSWORD and
// RAMPART_DB_APP_PASSWORD. The installer runs it once, then `db:migrate --app-role` as the
// owner. It prints the names it made and never a password or a URL; a refusal exits 1.
const log = createLogger('info');
try {
  const names = parseProvisionArgs(process.argv.slice(2));
  const { adminUrl, ownerPassword, appPassword } = provisionSettingsFrom(process.env);
  const made = await provisionDatabase(adminUrl, { ...names, ownerPassword, appPassword });
  log.info(made, 'database provisioned');
} catch (error) {
  if (error instanceof UsageError) log.fatal(PROVISION_USAGE);
  else log.fatal({ err: error }, 'provisioning failed');
  process.exitCode = 1;
}
