import { createLogger } from '../src/logger';
import { PROVISION_USAGE, UsageError, parseProvisionArgs, runProvision } from './pg/roles';

// `pnpm db:provision [--database rampart] [--owner rampart_owner] [--app rampart_app]
// [--backup-role rampart_backup]`: makes an install's database and its owner and app roles on the
// Postgres at DATABASE_ADMIN_URL (a superuser's URL on this computer), with the passwords in
// RAMPART_DB_OWNER_PASSWORD and RAMPART_DB_APP_PASSWORD. With --backup-role it also makes or
// repairs the backup role (its password in RAMPART_DB_BACKUP_PASSWORD), and on an existing
// database does only that. The installer runs it on every provision, then `db:migrate --app-role`
// as the owner. It prints the names it made and never a password or a URL; a refusal exits 1.
const log = createLogger('info');
try {
  const report = await runProvision(parseProvisionArgs(process.argv.slice(2)), process.env);
  if (report.made !== null) log.info(report.made, 'database provisioned');
  if (report.backup !== null) log.info(report.backup, 'backup role ready');
} catch (error) {
  if (error instanceof UsageError) log.fatal(PROVISION_USAGE);
  else log.fatal({ err: error }, 'provisioning failed');
  process.exitCode = 1;
}
