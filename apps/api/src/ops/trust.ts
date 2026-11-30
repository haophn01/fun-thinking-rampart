import { hash, randomBytes, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config';
import type { TrustResponse } from '../contract';
import { readInstallInfo } from './install-file';

// Trusting Rampart on the shop's other computers (contract "Ops api" › Trust): the address they
// open, and two downloads of the root Setup copied to `<dataDir>\config\trust\root.crt` — a
// `.cmd` for Windows and the PEM itself for Macs, iPhones, iPads and Android. Every request reads
// the files again, so a Repair that changed the root is served at once.

/** The PEM download's content type, which phones and Macs open as a certificate. */
export const ROOT_CONTENT_TYPE = 'application/x-x509-ca-cert';

/** Where Setup's trust step copies the root. */
export function trustRootPath(dataDir: string): string {
  return join(dataDir, 'config', 'trust', 'root.crt');
}

/** Ready to share: what the trust answer shows, and the PEM both downloads carry. */
export interface TrustReady {
  available: true;
  address: string;
  names: string[];
  rootSha256: string;
  windowsFile: string;
  otherFile: string;
  /** The root as PEM: 64-character base64 lines, LF, one trailing newline. */
  pem: string;
}

export type TrustState = TrustReady | { available: false; reason: 'not_installed' | 'not_ready' };

/** The one log call trust makes: a pino logger fits. */
export interface TrustLog {
  warn(fields: Record<string, unknown>, message: string): void;
}

/** Exactly one PEM certificate block, LF line ends, base64 lines between its markers. */
const ONE_PEM =
  /^-----BEGIN CERTIFICATE-----\n(?:[A-Za-z0-9+/=]{1,76}\n)+-----END CERTIFICATE-----\n?$/;

/**
 * The root as Rampart serves it, or what is wrong with the file (never its content). A root that
 * isn't valid at `now` (before its start or after its end, both inclusive) is refused: no
 * computer would accept what it signs, so handing it out would only fail later.
 */
function readRoot(path: string, now: Date): { pem: string; sha256: string } | { problem: string } {
  let text: string;
  try {
    text = readFileSync(path, 'latin1');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      problem: code === 'ENOENT' ? 'is missing' : `can't be read (${code ?? 'unknown error'})`,
    };
  }
  const normalized = text.replaceAll('\r\n', '\n');
  if (!ONE_PEM.test(normalized)) return { problem: 'is not one PEM certificate' };
  let x509: X509Certificate;
  try {
    x509 = new X509Certificate(normalized);
  } catch {
    return { problem: 'is not a readable certificate' };
  }
  // A root: a CA that issued and signed itself.
  if (!x509.ca || !x509.checkIssued(x509) || !x509.verify(x509.publicKey)) {
    return { problem: 'is not a self-signed CA certificate' };
  }
  const from = x509.validFromDate;
  const to = x509.validToDate;
  if (now.getTime() < from.getTime() || now.getTime() > to.getTime()) {
    return {
      problem: `is outside its validity dates (${from.toISOString()} to ${to.toISOString()})`,
    };
  }
  const lines = x509.raw.toString('base64').match(/.{1,64}/g) ?? [];
  return {
    pem: ['-----BEGIN CERTIFICATE-----', ...lines, '-----END CERTIFICATE-----', ''].join('\n'),
    sha256: hash('sha256', x509.raw, 'hex'),
  };
}

/**
 * Whether the trust files can be shared, from install.json and the root's copy. Anything but an
 * installed Rampart is `not_installed`; an installed one missing its names, its HTTPS port or a
 * good root (valid at `now`, the app clock) is `not_ready`, logged with the reason.
 */
export function readTrust(config: Config, log: TrustLog, now: Date): TrustState {
  if (!config.installed || config.dataDir === null) {
    return { available: false, reason: 'not_installed' };
  }
  const notReady = (problem: string): TrustState => {
    log.warn({ problem }, 'trust files not ready');
    return { available: false, reason: 'not_ready' };
  };
  const install = readInstallInfo(config.dataDir);
  if (!install.ok) return notReady(`install.json ${install.problem}`);
  const { serverNames, ports, droppedNames } = install.info;
  if (droppedNames > 0) {
    log.warn({ dropped: droppedNames }, 'install.json names left out of the trust files');
  }
  const first = serverNames[0];
  if (first === undefined) return notReady('install.json has no valid server name');
  if (ports.https === null) return notReady('install.json has no valid https port');
  const path = trustRootPath(config.dataDir);
  const root = readRoot(path, now);
  if ('problem' in root) return notReady(`${path} ${root.problem}`);
  return {
    available: true,
    address: ports.https === 443 ? `https://${first}` : `https://${first}:${String(ports.https)}`,
    names: serverNames,
    rootSha256: root.sha256,
    windowsFile: `Trust-Rampart-${first}.cmd`,
    otherFile: `Rampart-${first}.crt`,
    pem: root.pem,
  };
}

/** The trust answer: the state without the PEM. */
export function trustView(state: TrustState): TrustResponse {
  if (!state.available) return state;
  return {
    available: true,
    address: state.address,
    names: state.names,
    rootSha256: state.rootSha256,
    windowsFile: state.windowsFile,
    otherFile: state.otherFile,
  };
}

/**
 * The Windows download: a batch file, ASCII with CRLF, that writes only the PEM's lines into a
 * temp file named by `tempId` (16 hex), adds it to the signed-in user's Root store with System32's
 * certutil (no admin rights: Windows asks the user once), deletes it, and says what happened in
 * plain words. Every name in it was checked by `isServerName`, so none can reach batch syntax.
 */
export function windowsTrustFile(
  ready: TrustReady,
  tempId = randomBytes(8).toString('hex'),
): string {
  if (!/^[0-9a-f]{16}$/.test(tempId)) throw new Error('the temp id is 16 hex characters');
  const pemLines = ready.pem.trimEnd().split('\n');
  const lines = [
    '@echo off',
    'setlocal',
    `rem Makes this computer trust Rampart at ${ready.address}, for the signed-in user only.`,
    `set "RAMPART_ROOT=%TEMP%\\rampart-root-${tempId}.crt"`,
    '(',
    ...pemLines.map((line) => `echo ${line}`),
    ') > "%RAMPART_ROOT%"',
    '"%SystemRoot%\\System32\\certutil.exe" -user -addstore Root "%RAMPART_ROOT%" >nul 2>&1',
    'set "RAMPART_RESULT=%ERRORLEVEL%"',
    'del /q "%RAMPART_ROOT%" >nul 2>&1',
    'if not "%RAMPART_RESULT%"=="0" goto failed',
    'echo.',
    'echo Done. This computer now trusts Rampart.',
    `echo Open ${ready.address} in your browser. If it was open already, close it and open it again.`,
    'echo.',
    'pause',
    'exit /b 0',
    ':failed',
    'echo.',
    "echo This computer doesn't trust Rampart yet. If Windows asked you, answer Yes next time.",
    'echo Ask the person who helps you with Rampart. Code: %RAMPART_RESULT%',
    'echo.',
    'pause',
    'exit /b 1',
  ];
  const text = `${lines.join('\r\n')}\r\n`;

  if (!/^[\x20-\x7e\r\n]*$/.test(text)) throw new Error('the trust file is ASCII only');
  return text;
}
