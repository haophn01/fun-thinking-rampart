import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { z } from 'zod';
import { installFilePath, sameFolder } from '../security/installed-start';

// install.json as the ops api reads it (contract "The data folder" › install.json): Setup writes
// it on every run and the app only reads it. It may lack any key but `schema` and `dataDir`, so
// each other key is read on its own: one that is missing or fails its shape reads as unset and
// never hides the others.

/** The ports Setup picked (`ports pick`), each set only when it is a real TCP port. */
export interface InstallPorts {
  https: number | null;
  app: number | null;
  postgres: number | null;
}

/** What the ops api uses from install.json. */
export interface InstallInfo {
  /** The Rampart version Setup installed, or null when not recorded. */
  version: string | null;
  ports: InstallPorts;
  /** The server names, in Setup's order, each checked again; names that fail are left out. */
  serverNames: string[];
  /** How many recorded names were left out. */
  droppedNames: number;
  /** The keys that were there but failed their shape, for the log (never their values). */
  badKeys: string[];
}

/** install.json for this data folder, or why it can't be used (plain text for the log). */
export type InstallRead = { ok: true; info: InstallInfo } | { ok: false; problem: string };

/** One DNS label: letters, digits and hyphens, 1 to 63, no hyphen at either end. */
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/**
 * A name other computers can open Rampart by, as Setup records it: a plain ASCII DNS name of at
 * most 253 characters, or an IPv4 address that isn't loopback, link-local (169.254) or 0.0.0.0.
 * Anything else (an underscore, a space, a non-ASCII letter, a shell character) is refused, so a
 * name is safe in a URL, a file name and a Windows batch file as it stands.
 */
export function isServerName(name: string): boolean {
  if (isIPv4(name)) {
    return !name.startsWith('127.') && !name.startsWith('169.254.') && name !== '0.0.0.0';
  }
  // A dotted quad that isn't a valid address (999.1.1.1) is no DNS name either.
  if (/^[0-9.]+$/.test(name)) return false;
  return name.length <= 253 && name.split('.').every((label) => LABEL.test(label));
}

const port = z.number().int().min(1).max(65535);
const versionSchema = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/);
const portsSchema = z.object({
  https: port.optional(),
  app: port.optional(),
  postgres: port.optional(),
});
const namesSchema = z.array(z.unknown());

/**
 * Reads `<dataDir>\config\install.json` (a leading BOM is read past). It must be a JSON object of
 * schema 1 naming this data folder; otherwise the answer says what is wrong.
 */
export function readInstallInfo(
  dataDir: string,
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): InstallRead {
  const path = installFilePath(dataDir);
  let text: string;
  try {
    text = read(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      problem: code === 'ENOENT' ? 'is missing' : `can't be read (${code ?? 'unknown error'})`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return { ok: false, problem: 'is not JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, problem: 'is not a JSON object' };
  }
  const record = parsed as Record<string, unknown>;
  if (record.schema !== 1) return { ok: false, problem: 'has no schema 1' };
  if (
    typeof record.dataDir !== 'string' ||
    !sameFolder(record.dataDir, dataDir, process.platform)
  ) {
    return { ok: false, problem: "doesn't name this data folder" };
  }

  const badKeys: string[] = [];
  /** The key's value when it is there and fits, else null (a bad one is noted by name). */
  function field<T>(key: string, schema: z.ZodType<T>): T | null {
    if (record[key] === undefined) return null;
    const result = schema.safeParse(record[key]);
    if (result.success) return result.data;
    badKeys.push(key);
    return null;
  }

  const ports = field('ports', portsSchema);
  const recorded = field('serverNames', namesSchema) ?? [];
  const serverNames = recorded.filter(
    (name): name is string => typeof name === 'string' && isServerName(name),
  );
  return {
    ok: true,
    info: {
      version: field('version', versionSchema),
      ports: {
        https: ports?.https ?? null,
        app: ports?.app ?? null,
        postgres: ports?.postgres ?? null,
      },
      serverNames: [...new Set(serverNames)],
      droppedNames: recorded.length - serverNames.length,
      badKeys,
    },
  };
}
