// The notices the app folder carries (installer/assemble.ts calls this), under `licenses\`:
//
//   licenses\rampart\LICENSE            the repo's LICENSE, byte for byte
//   licenses\THIRD-PARTY-NOTICES.txt    the repo's THIRD-PARTY-NOTICES.md, then one line for each
//                                       npm package: `name@version | licence | licence file(s)`
//   licenses\web\<name>@<version>\…     the licence files of the packages inside app\web\dist
//
// The npm packages are in two groups. The first is every package in `app\api\node_modules`, whose
// licence files are already in the folder, beside their code. The second is every package of the
// pages' production tree: its code is bundled into `app\web\dist`, so its licence files are copied.
// A package with neither a `license` field nor a licence file stops the build and is named.
// Node 24 runs this file directly (type stripping), so it uses `node:` imports only.
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** A package whose notice is wanted. */
export interface NoticePackage {
  name: string;
  version: string;
  /** Where its files are now (the repo's pnpm install). */
  dir: string;
  /** Its folder inside the app folder, `/`-separated, when its files are packed as they are. */
  at: string | null;
}

export interface NoticeInputs {
  repoRoot: string;
  /** The app folder being built. */
  stage: string;
  /** Every package in `app\api\node_modules`. */
  api: NoticePackage[];
  /** Every package of `@rampart/web`'s production tree. */
  web: NoticePackage[];
}

/** A refusal that names what is wrong; assemble prints it and exits 1. */
export class NoticeError extends Error {
  override name = 'NoticeError';
}

export const NO_LICENCE_FILE = '(the package has no licence file)';
export const LICENCE_IN_FILE = '(see its licence file)';
/** A licence, a copying or a notice file at the top of a package, as npm packages name them. */
const LICENCE_FILE = /^(licen[sc]es?|copying|unlicen[sc]e|notice)([._-].*)?$/i;

function readText(path: string, what: string): string {
  if (!existsSync(path) || !lstatSync(path).isFile()) {
    throw new NoticeError(`${what} is missing`);
  }
  return readFileSync(path, 'utf8');
}

/** The licence a package.json declares: a string, `{ type }`, or the old `licenses` list. */
export function declaredLicence(meta: unknown): string | null {
  if (typeof meta !== 'object' || meta === null) return null;
  const record = meta as { license?: unknown; licenses?: unknown };
  const typeOf = (value: unknown): string | null => {
    if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
    if (typeof value === 'object' && value !== null) {
      return typeOf((value as { type?: unknown }).type);
    }
    return null;
  };
  const single = typeOf(record.license);
  if (single !== null) return single;
  if (Array.isArray(record.licenses)) {
    const types = record.licenses.map(typeOf).filter((type): type is string => type !== null);
    if (types.length > 0) return types.join(' OR ');
  }
  return null;
}

/** The licence, copying and notice files at the top of the package's folder, sorted. */
export function licenceFilesOf(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENCE_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function declaredOf(pkg: NoticePackage): string | null {
  try {
    return declaredLicence(JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8')));
  } catch {
    throw new NoticeError(`${pkg.name}@${pkg.version}: package.json is missing or not JSON`);
  }
}

/** One group's lines; `place` says where each licence file is listed (and copies it, if asked). */
async function linesOf(
  packages: NoticePackage[],
  place: (pkg: NoticePackage, file: string) => Promise<string>,
): Promise<string[]> {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const pkg of packages) {
    const label = `${pkg.name}@${pkg.version}`;
    const declared = declaredOf(pkg);
    const files = licenceFilesOf(pkg.dir);
    if (declared === null && files.length === 0) {
      throw new NoticeError(`${label} has no licence: it has no license field and no licence file`);
    }
    const key = `${label}\n${pkg.at ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const where =
      files.length === 0
        ? NO_LICENCE_FILE
        : (await Promise.all(files.map((file) => place(pkg, file)))).join(', ');
    lines.push(`${label} | ${declared ?? LICENCE_IN_FILE} | ${where}`);
  }
  return lines;
}

/** Writes the notices into `stage`; the number of files it wrote. */
export async function writeNotices(inputs: NoticeInputs): Promise<number> {
  const { repoRoot, stage } = inputs;
  let written = 0;
  const licence = readText(join(repoRoot, 'LICENSE'), 'LICENSE');
  const notices = readText(join(repoRoot, 'THIRD-PARTY-NOTICES.md'), 'THIRD-PARTY-NOTICES.md');

  // The api's packages keep their licence files where they are; the pages' are copied, once for
  // each name and version.
  const api = [...inputs.api].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const apiLines = await linesOf(api, (pkg, file) => Promise.resolve(`${pkg.at ?? ''}/${file}`));
  const copied = new Set<string>();
  const web = [...inputs.web].sort((a, b) =>
    `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`),
  );
  const webLines = await linesOf(web, async (pkg, file) => {
    const folder = `licenses/web/${pkg.name}@${pkg.version}`;
    const path = `${folder}/${file}`;
    if (!copied.has(path)) {
      copied.add(path);
      await mkdir(join(stage, ...folder.split('/')), { recursive: true });
      await copyFile(join(pkg.dir, file), join(stage, ...path.split('/')));
      written += 1;
    }
    return path;
  });

  await mkdir(join(stage, 'licenses', 'rampart'), { recursive: true });
  await writeFile(join(stage, 'licenses', 'rampart', 'LICENSE'), licence);
  const head = notices.endsWith('\n') ? notices : `${notices}\n`;
  const body = [
    head,
    `## npm packages in app/api/node_modules (${String(apiLines.length)})`,
    '',
    'Each line is: name@version | licence | where its licence file is.',
    '',
    ...apiLines,
    '',
    `## npm packages inside app/web/dist (${String(webLines.length)})`,
    '',
    'Each line is: name@version | licence | where its licence file is.',
    '',
    ...webLines,
    '',
  ].join('\n');
  await writeFile(join(stage, 'licenses', 'THIRD-PARTY-NOTICES.txt'), body);
  return written + 2;
}
