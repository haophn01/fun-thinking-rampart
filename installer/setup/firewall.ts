// The inbound rule that lets the shop's other computers reach Rampart (sprint installer, contract
// "Setup's steps"), through System32's netsh:
//
//   firewall.ts allow --caddy <{app}\caddy\caddy.exe> --data-dir <dir>
//     Deletes, then adds, the inbound rule "Rampart HTTPS": TCP on install.json's https port, from
//     computers on this one's own local network only (remoteip=localsubnet), the private profile
//     only, for caddy.exe only. The delete first means a Repair or an update narrows an older rule.
//   firewall.ts remove
//     Deletes the rule. A missing rule is fine.
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { readInstallRecord } from './install-file.ts';
import {
  consoleIo,
  folderFlag,
  hasControl,
  invokedDirectly,
  isAbsolutePath,
  requiredFlag,
  runStep,
  runTool,
  StepError,
  systemTool,
  toolDetails,
  type Io,
  type RunTool,
} from './run.ts';

export const RULE_NAME = 'Rampart HTTPS';

const PLAIN_ALLOW =
  "Setup couldn't let the shop's other computers reach Rampart. Restart the computer, then run Setup again.";
const PLAIN_REMOVE =
  "Setup couldn't remove Rampart's network setting. Restart the computer, then try again.";

export interface FirewallDeps {
  io: Io;
  run: RunTool;
  env: NodeJS.ProcessEnv;
}

function rule(verb: 'delete' | 'show'): string[] {
  return ['advfirewall', 'firewall', verb, 'rule', `name=${RULE_NAME}`];
}

function allow(caddy: string, dataDir: string, deps: FirewallDeps): Promise<string[]> {
  if (
    !isAbsolutePath(caddy) ||
    hasControl(caddy) ||
    /["]/.test(caddy) ||
    basename(caddy).toLowerCase() !== 'caddy.exe' ||
    !existsSync(caddy)
  ) {
    throw new StepError(PLAIN_ALLOW, [
      `--caddy must be the absolute path of caddy.exe, not ${caddy}`,
    ]);
  }
  const https = (readInstallRecord(dataDir)?.ports as { https?: unknown } | undefined)?.https;
  if (typeof https !== 'number' || !Number.isInteger(https) || https < 1 || https > 65535) {
    throw new StepError(PLAIN_ALLOW, ['install.json has no https port']);
  }
  const netsh = systemTool('netsh.exe', deps.env);
  // An old rule goes first, whatever it allowed; a missing one makes netsh exit 1, which is fine.
  deps.run(netsh, rule('delete'));
  const added = deps.run(netsh, [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    `name=${RULE_NAME}`,
    'dir=in',
    'action=allow',
    'protocol=TCP',
    `localport=${String(https)}`,
    'remoteip=localsubnet',
    'profile=private',
    `program=${caddy}`,
    'enable=yes',
  ]);
  if (added.error !== undefined || added.status !== 0) {
    throw new StepError(PLAIN_ALLOW, toolDetails(netsh, added));
  }
  return Promise.resolve([
    `firewall: ${RULE_NAME} allows TCP ${String(https)} from the local subnet on private networks for ${caddy}`,
  ]);
}

function remove(deps: FirewallDeps): Promise<string[]> {
  const netsh = systemTool('netsh.exe', deps.env);
  const deleted = deps.run(netsh, rule('delete'));
  if (deleted.error === undefined && deleted.status === 0) {
    return Promise.resolve([`firewall: removed ${RULE_NAME}`]);
  }
  // netsh's words are translated, so "is it gone?" is asked by looking for the rule.
  const shown = deps.run(netsh, rule('show'));
  if (shown.error === undefined && shown.status !== 0) {
    return Promise.resolve([`firewall: ${RULE_NAME} wasn't there`]);
  }
  throw new StepError(PLAIN_REMOVE, toolDetails(netsh, deleted));
}

export function runFirewall(argv: readonly string[], deps: FirewallDeps): Promise<number> {
  return runStep(
    'firewall',
    argv,
    {
      allow: {
        flags: ['--caddy', '--data-dir'],
        run: (flags) =>
          allow(requiredFlag(flags, '--caddy'), folderFlag(flags, '--data-dir'), deps),
      },
      remove: {
        flags: ['--data-dir'],
        run: () => remove(deps),
      },
    },
    deps.io,
  );
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runFirewall(process.argv.slice(2), {
    io: consoleIo,
    run: runTool,
    env: process.env,
  });
}
