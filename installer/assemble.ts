// Builds the Windows package's app folder, `installer/out/Rampart/`, from the built repo
// (`corepack pnpm build` first) and the verified components (`node installer/fetch.ts` first):
// `node installer/assemble.ts`. It reads nothing else, runs no pnpm and reaches no network.
//
//   node\node.exe, node\LICENSE
//   app\api\dist\{server,migrate,provision,reset-mfa,reset-password,backup}.js (+ .map),
//   app\api\package.json
//   app\api\dist\wordlist\{eff-large.txt,SOURCES.md} (the Recovery Sheet's words, attributed)
//   app\api\db\pg\migrations\…   app\api\node_modules\… (production only)   app\web\dist\…
//   pgsql\bin\… (the six tools and their DLLs), pgsql\lib\…, pgsql\share\…
//   caddy\caddy.exe   winsw\WinSW-x64.exe   licenses\<component>\…   VERSION   MANIFEST.sha256
//   licenses\rampart\LICENSE, licenses\THIRD-PARTY-NOTICES.txt, licenses\web\<name>@<version>\…
//     (installer/notices.ts: Rampart's licence, the third-party notices and every npm package's)
//
// The production node_modules are the packages the five bundles import, with everything they
// depend on, copied from the repo's pnpm install into one plain folder tree (no links, which an
// installer can't carry). The folder is built beside its target and moved into place only when
// complete; an existing `out\Rampart` is replaced only when it holds this script's marker.
// Node 24 runs this file directly (type stripping), so it uses `node:` imports only.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { STAMP, downloadName, parseComponents, type Component } from './fetch.ts';
import { writeNotices, type NoticePackage } from './notices.ts';

export const USAGE = 'usage: node installer/assemble.ts';
/** The file that marks a folder as this script's own, so a rerun may replace it. */
export const MARKER = '.rampart-assemble';
export const MARKER_TEXT =
  'This folder was made by installer/assemble.ts and is replaced on each run.\n';
export const MANIFEST = 'MANIFEST.sha256';
/** The commands the folder runs, each one tsup bundle (apps/api/tsup.config.ts). */
export const BUNDLES = [
  'server',
  'migrate',
  'provision',
  'reset-mfa',
  'reset-password',
  'backup',
] as const;
/**
 * What the bundles read beside themselves: sheet.ts's `./wordlist/` (server.js makes Recovery
 * Sheets, backup.js reads typed words), copied there by the api build.
 */
export const BESIDE_BUNDLES = ['wordlist/eff-large.txt', 'wordlist/SOURCES.md'] as const;
/** The Postgres programs Rampart runs (installer/COMPONENTS.md). */
export const POSTGRES_TOOLS = ['postgres', 'initdb', 'pg_ctl', 'pg_dump', 'pg_restore', 'psql'];
/** The components the folder bundles, in the order VERSION lists them. */
const BUNDLED = ['node', 'postgres', 'caddy', 'winsw'] as const;

// WinSW is downloaded as a bare exe, so its MIT licence (which must go with it) is kept here,
// word for word from https://github.com/winsw/winsw/blob/v2.12.0/LICENSE.txt.
const WINSW_LICENCE = `MIT License

Copyright (c) 2008-2020 Kohsuke Kawaguchi, Sun Microsystems, Inc., CloudBees, Inc., Oleg Nenashev and other contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

export interface AssembleOptions {
  /** The repo, built. */
  repoRoot: string;
  /** installer/components.json. */
  componentsPath: string;
  /** installer/.cache, as installer/fetch.ts leaves it. */
  cacheDir: string;
  /** installer/out/Rampart. */
  outDir: string;
  log: (line: string) => void;
  /** The folder is for Windows; another platform's packages would be packed (default: this one). */
  platform?: NodeJS.Platform;
}

/** A refusal that names what is wrong; the run prints it and exits 1. */
export class AssembleError extends Error {
  override name = 'AssembleError';
}

// ---------- what is never packed ----------

/** Files no folder carries, wherever they are: keys, env files and SQLite databases. */
export function isNeverPacked(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === '.env' ||
    lower.startsWith('.env.') ||
    /\.(key|env)$/.test(lower) ||
    /\.sqlite(3)?(-wal|-shm|-journal)?$/.test(lower)
  );
}

interface CopyStats {
  files: number;
  skipped: string[];
}

/**
 * Copies the tree at `from` into `to`, refusing any link (it could point anywhere) and leaving
 * out what `isNeverPacked` names and whatever `skip` names (a path relative to `from`).
 */
async function copyTree(
  from: string,
  to: string,
  stats: CopyStats,
  skip: (path: string) => boolean = () => false,
  at = '',
): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(join(from, at), { withFileTypes: true })) {
    const path = at === '' ? entry.name : `${at}/${entry.name}`;
    const source = join(from, path);
    if (skip(path)) continue;
    if (entry.isSymbolicLink() || lstatSync(source).isSymbolicLink()) {
      throw new AssembleError(`${source} is a link; the folder carries only plain files`);
    }
    if (entry.isDirectory()) {
      await copyTree(from, to, stats, skip, path);
    } else if (entry.isFile()) {
      if (isNeverPacked(entry.name)) {
        stats.skipped.push(source);
        continue;
      }
      await mkdir(dirname(join(to, path)), { recursive: true });
      await copyFile(source, join(to, path));
      stats.files += 1;
    } else {
      throw new AssembleError(`${source} is not a plain file or folder`);
    }
  }
}

async function copyOne(from: string, to: string, stats: CopyStats): Promise<void> {
  if (!existsSync(from) || !lstatSync(from).isFile()) {
    throw new AssembleError(`${from} is missing`);
  }
  await mkdir(dirname(to), { recursive: true });
  await copyFile(from, to);
  stats.files += 1;
}

// ---------- the verified components ----------

/** The component's verified folder in the cache, refused unless its stamp is the pinned SHA-256. */
function verifiedDir(component: Component, cacheDir: string): string {
  const dir = join(cacheDir, component.name);
  let stamp: string | null;
  try {
    stamp = readFileSync(join(dir, STAMP), 'utf8').trim();
  } catch {
    stamp = null;
  }
  const fetchIt = `run node installer/fetch.ts --only ${component.name}`;
  if (stamp === null) {
    throw new AssembleError(`${component.name}: ${dir} has no ${STAMP} stamp; ${fetchIt}`);
  }
  if (stamp !== component.sha256) {
    throw new AssembleError(
      `${component.name}: ${dir} was verified as ${stamp}, not the pinned ${component.sha256}; ${fetchIt}`,
    );
  }
  return dir;
}

// ---------- Windows programs: which DLLs each one loads ----------

/**
 * The DLLs a Windows program or DLL imports (its import and delay-import tables), lowercased.
 * Throws when the file isn't a PE image this can read.
 */
export function peImports(bytes: Buffer, label: string): string[] {
  const bad = (): never => {
    throw new AssembleError(`${label} is not a Windows program this can read`);
  };
  const u16 = (at: number) => (at >= 0 && at + 2 <= bytes.length ? bytes.readUInt16LE(at) : bad());
  const u32 = (at: number) => (at >= 0 && at + 4 <= bytes.length ? bytes.readUInt32LE(at) : bad());
  if (u16(0) !== 0x5a4d) bad();
  const pe = u32(0x3c);
  if (u32(pe) !== 0x00004550) bad();
  const sectionCount = u16(pe + 6);
  const optionalSize = u16(pe + 20);
  const optional = pe + 24;
  const magic = u16(optional);
  if (magic !== 0x10b && magic !== 0x20b) bad();
  const wide = magic === 0x20b;
  const imageBase = wide ? Number(bytes.readBigUInt64LE(optional + 24)) : u32(optional + 28);
  const directoryCount = u32(optional + (wide ? 108 : 92));
  const directories = optional + (wide ? 112 : 96);
  const sections: { address: number; size: number; raw: number }[] = [];
  for (let i = 0; i < sectionCount; i += 1) {
    const at = optional + optionalSize + i * 40;
    sections.push({
      size: Math.max(u32(at + 8), u32(at + 16)),
      address: u32(at + 12),
      raw: u32(at + 20),
    });
  }
  const offsetOf = (rva: number): number => {
    for (const s of sections) {
      if (rva >= s.address && rva < s.address + s.size) return rva - s.address + s.raw;
    }
    return bad();
  };
  const name = (rva: number): string => {
    const start = offsetOf(rva);
    let end = start;
    while (end < bytes.length && bytes[end] !== 0) end += 1;
    if (end >= bytes.length) bad();
    return bytes.toString('latin1', start, end).toLowerCase();
  };
  const found: string[] = [];
  // Data directory 1 is the import table (20-byte entries, name at +12); 13 is the delay-import
  // table (32-byte entries, name at +4, an RVA when bit 0 of the attributes at +0 is set).
  for (const [index, size, nameAt] of [
    [1, 20, 12],
    [13, 32, 4],
  ] as const) {
    if (directoryCount <= index) continue;
    const rva = u32(directories + index * 8);
    if (rva === 0) continue;
    for (let at = offsetOf(rva); ; at += size) {
      const nameField = u32(at + nameAt);
      if (nameField === 0) break;
      const isRva = index === 1 || (u32(at) & 1) === 1;
      found.push(name(isRva ? nameField : nameField - imageBase));
    }
  }
  return found;
}

/**
 * The files of `pgsql\bin` the folder keeps: the six tools, and every DLL in it that they, or
 * the server's own modules in `pgsql\lib`, load, directly or through each other. The other
 * tools, StackBuilder's DLLs and import libraries stay out. DLLs Windows provides aren't in bin.
 */
async function postgresBinFiles(pgsql: string): Promise<string[]> {
  const bin = join(pgsql, 'bin');
  const present = new Map<string, string>();
  for (const entry of await readdir(bin, { withFileTypes: true })) {
    if (entry.isFile()) present.set(entry.name.toLowerCase(), entry.name);
  }
  const keep = new Set<string>();
  const queue: string[] = [];
  for (const tool of POSTGRES_TOOLS) {
    const file = present.get(`${tool}.exe`);
    if (file === undefined)
      throw new AssembleError(`postgres: ${join(bin, `${tool}.exe`)} is missing`);
    keep.add(file);
    queue.push(join(bin, file));
  }
  const lib = join(pgsql, 'lib');
  for (const entry of await readdir(lib, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.dll'))
      queue.push(join(lib, entry.name));
  }
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    for (const dll of peImports(readFileSync(path), path)) {
      const file = present.get(dll);
      if (file === undefined || keep.has(file)) continue;
      keep.add(file);
      queue.push(join(bin, file));
    }
  }
  return [...keep].sort();
}

// ---------- the production node_modules ----------

interface PackageJson {
  name?: unknown;
  version?: unknown;
  dependencies?: unknown;
  optionalDependencies?: unknown;
  peerDependencies?: unknown;
  peerDependenciesMeta?: unknown;
  os?: unknown;
  cpu?: unknown;
}

/** The platform and CPU the folder runs on. */
const FOLDER_OS = 'win32';
const FOLDER_CPU = 'x64';

/**
 * Packages the bundles may reach only by a dynamic import, so they load when first used, never
 * at start: koffi (AMSI, uploads/amsi.ts) loads on the first scan.
 */
export const LOAD_ON_USE = ['koffi'] as const;

/** Whether a package.json `os` or `cpu` list lets it run on `want` (no list: anywhere). */
function fits(list: unknown, want: string): boolean {
  if (!Array.isArray(list)) return true;
  const values = list.filter((value): value is string => typeof value === 'string');
  if (values.includes(`!${want}`)) return false;
  const allowed = values.filter((value) => !value.startsWith('!'));
  return allowed.length === 0 || allowed.includes(want);
}

/** Whether the package runs on the folder's Windows x64 (its `os` and `cpu` say so, or say nothing). */
export function runsInFolder(meta: { os?: unknown; cpu?: unknown }): boolean {
  return fits(meta.os, FOLDER_OS) && fits(meta.cpu, FOLDER_CPU);
}

function readPackage(dir: string): PackageJson {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    throw new AssembleError(`${join(dir, 'package.json')} is missing or not JSON`);
  }
}

function names(value: unknown): string[] {
  return typeof value === 'object' && value !== null ? Object.keys(value) : [];
}

/** The package a bare import names: `@scope/name` or `name`, without a subpath. */
export function packageOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

const STATIC_IMPORT =
  /(?:^|[;}\s])(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?["']([^"'\s]+)["']/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"'\s]+)["']\s*\)/g;

/** The packages a bundle imports by name (static and dynamic imports), Node's own left out. */
export function bareImports(code: string): string[] {
  return importsBy(code, [STATIC_IMPORT, DYNAMIC_IMPORT]);
}

/** The packages a bundle imports by name with a static import or export, Node's own left out. */
export function staticImports(code: string): string[] {
  return importsBy(code, [STATIC_IMPORT]);
}

function importsBy(code: string, patterns: RegExp[]): string[] {
  const found = new Set<string>();
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1] ?? '';
      if (specifier === '' || specifier.startsWith('.') || specifier.startsWith('/')) continue;
      if (isBuiltin(specifier)) continue;
      found.add(packageOf(specifier));
    }
  }
  return [...found].sort();
}

/**
 * Where `name` resolves from the package `owner` at `realDir` in a pnpm install, or null when it
 * isn't installed there: its own node_modules, then its siblings in the node_modules holding it
 * (pnpm's store), and nowhere further up, where a package of the same name may be another's.
 */
function resolveFrom(realDir: string, owner: string | null, name: string): string | null {
  const candidates = [join(realDir, 'node_modules', name)];
  if (owner !== null) {
    const holder = owner.startsWith('@') ? dirname(dirname(realDir)) : dirname(realDir);
    if (basename(holder) === 'node_modules') candidates.push(join(holder, name));
  }
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
  }
  return null;
}

interface Placed {
  name: string;
  realDir: string;
  version: string;
  children: Map<string, Placed>;
  parent: Placed | null;
}

/**
 * The tree of packages `app\api\node_modules` holds: each import of the bundles, then what each
 * package depends on (dependencies, the optional ones installed here, and peers that aren't
 * optional; never `@types/` packages), placed as high as Node's resolution allows, and nested
 * under the package that needs it where another version already sits above. A devDependency of
 * the api's that a packed package runs (docx's fflate) is packed, as that package's dependency.
 */
function productionTree(apiRoot: string, imports: string[]): Placed {
  const api = readPackage(apiRoot);
  const declared = new Set(names(api.dependencies));
  const root: Placed = {
    name: '',
    realDir: realpathSync(apiRoot),
    version: '',
    children: new Map(),
    parent: null,
  };
  const queue: Placed[] = [];
  const place = (parent: Placed, name: string, realDir: string): void => {
    // Node takes the nearest `name` above the package. When that is this version, it is reached
    // already; when it is another, this one goes under the package that needs it; when there is
    // none, it goes at the top, where every package can reach it.
    let holder = root;
    for (let at: Placed | null = parent; at !== null; at = at.parent) {
      const there = at.children.get(name);
      if (there === undefined) continue;
      if (there.realDir === realDir) return;
      if (at === parent) throw new AssembleError(`${parent.name} needs two versions of ${name}`);
      holder = parent;
      break;
    }
    const meta = readPackage(realDir);
    const node: Placed = {
      name,
      realDir,
      version: typeof meta.version === 'string' ? meta.version : '',
      children: new Map(),
      parent: holder,
    };
    holder.children.set(name, node);
    queue.push(node);
  };
  for (const name of imports) {
    if (!declared.has(name)) {
      throw new AssembleError(`the bundles import ${name}, which isn't in apps/api's dependencies`);
    }
    const realDir = resolveFrom(root.realDir, null, name);
    if (realDir === null) {
      throw new AssembleError(
        `${name} isn't installed; run corepack pnpm install --frozen-lockfile`,
      );
    }
    place(root, name, realDir);
  }
  for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
    const meta = readPackage(node.realDir);
    const optionalPeers = new Set(
      names(meta.peerDependenciesMeta).filter((peer) => {
        const entry = (meta.peerDependenciesMeta as Record<string, unknown>)[peer];
        return (
          typeof entry === 'object' &&
          entry !== null &&
          (entry as { optional?: unknown }).optional === true
        );
      }),
    );
    const required = [
      ...names(meta.dependencies),
      ...names(meta.peerDependencies).filter((peer) => !optionalPeers.has(peer)),
    ];
    const optional = names(meta.optionalDependencies);
    for (const name of [...new Set([...required, ...optional])]) {
      // Type definitions never run (docx lists @types/node among its dependencies).
      if (name.startsWith('@types/')) continue;
      const realDir = resolveFrom(node.realDir, node.name, name);
      const isOptional = optional.includes(name) || !required.includes(name);
      if (realDir === null) {
        if (isOptional) continue;
        throw new AssembleError(
          `${node.name} needs ${name}, which isn't installed; run corepack pnpm install --frozen-lockfile`,
        );
      }
      // Another platform's build (koffi's Linux one, say), even if installed here, never runs
      // in the folder.
      if (isOptional && !runsInFolder(readPackage(realDir))) continue;
      place(node, name, realDir);
    }
  }
  return root;
}

/** The packages of a placed tree, each with its real folder and where it sits under `at`. */
function placedPackages(root: Placed, at: string): NoticePackage[] {
  const found: NoticePackage[] = [];
  const walk = (node: Placed, base: string): void => {
    for (const child of node.children.values()) {
      const dir = `${base}/node_modules/${child.name}`;
      found.push({ name: child.name, version: child.version, dir: child.realDir, at: dir });
      walk(child, dir);
    }
  };
  walk(root, at);
  return found;
}

/**
 * The packages whose code `@rampart/web`'s build puts inside `app\web\dist`: its dependencies
 * and theirs, but not the workspace packages (the repo's own code, covered by its LICENSE) and
 * not its devDependencies.
 */
function webProductionTree(webRoot: string): Placed {
  const meta = readPackage(webRoot);
  const own = Object.entries(
    typeof meta.dependencies === 'object' && meta.dependencies !== null ? meta.dependencies : {},
  )
    .filter(([, spec]) => typeof spec === 'string' && !spec.startsWith('workspace:'))
    .map(([name]) => name);
  return productionTree(webRoot, own);
}

async function copyTreeOf(root: Placed, to: string, stats: CopyStats): Promise<string[]> {
  const packed: string[] = [];
  const walk = async (node: Placed, at: string): Promise<void> => {
    for (const child of [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const dir = join(at, 'node_modules', ...child.name.split('/'));
      // pnpm's shims for the package's own tools, which point into the store.
      await copyTree(child.realDir, dir, stats, (path) => path === 'node_modules/.bin');
      packed.push(`${child.name}@${child.version}`);
      await walk(child, dir);
    }
  };
  await walk(root, to);
  return packed;
}

// ---------- the manifest ----------

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/** Every file under `dir`, as `/`-separated paths relative to it, sorted. */
export async function listFiles(dir: string, at = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(dir, at), { withFileTypes: true })) {
    const path = at === '' ? entry.name : `${at}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await listFiles(dir, path)));
    else files.push(path);
  }
  return files.sort();
}

/** `sha256sum` lines for every file but the manifest itself. */
async function manifestOf(dir: string): Promise<string> {
  const lines: string[] = [];
  for (const path of await listFiles(dir)) {
    if (path === MANIFEST) continue;
    if (/[\\\n\r]/.test(path)) throw new AssembleError(`${path}: a name sha256sum can't list`);
    lines.push(`${await sha256Of(join(dir, path))}  ${path}`);
  }
  return `${lines.join('\n')}\n`;
}

// ---------- the run ----------

/** Whether `dir` is a folder this script made: it holds the marker, word for word. */
function isOwnFolder(dir: string): boolean {
  try {
    if (!lstatSync(dir).isDirectory()) return false;
    const marker = join(dir, MARKER);
    return lstatSync(marker).isFile() && readFileSync(marker, 'utf8') === MARKER_TEXT;
  } catch {
    return false;
  }
}

function within(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== '' && !path.startsWith('..') && !path.startsWith(sep) && !/^[A-Za-z]:/.test(path);
}

async function build(
  stage: string,
  options: AssembleOptions,
  components: Component[],
): Promise<void> {
  const { repoRoot, cacheDir, log } = options;
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') {
    // The native packages (argon2) are this install's, so they would be another platform's.
    throw new AssembleError(`the folder is for Windows; run this on Windows, not ${platform}`);
  }
  const stats: CopyStats = { files: 0, skipped: [] };
  const pinned = (name: string): Component => {
    const component = components.find((c) => c.name === name);
    if (component === undefined) throw new AssembleError(`components.json has no ${name}`);
    return component;
  };
  // Every component is checked before anything is copied.
  const dirs = new Map(BUNDLED.map((name) => [name, verifiedDir(pinned(name), cacheDir)]));
  const dir = (name: (typeof BUNDLED)[number]) => dirs.get(name) ?? '';
  await writeFile(join(stage, MARKER), MARKER_TEXT);

  // The app: the five bundles and the wordlist beside them, the migrations, the built pages, and
  // what the bundles import.
  const api = join(repoRoot, 'apps', 'api');
  const apiOut = join(stage, 'app', 'api');
  const code: string[] = [];
  for (const bundle of BUNDLES) {
    for (const file of [`${bundle}.js`, `${bundle}.js.map`]) {
      const from = join(api, 'dist', file);
      if (!existsSync(from)) {
        throw new AssembleError(`${from} is missing; run corepack pnpm build first`);
      }
      await copyOne(from, join(apiOut, 'dist', file), stats);
    }
    const bundleCode = readFileSync(join(api, 'dist', `${bundle}.js`), 'utf8');
    for (const name of staticImports(bundleCode)) {
      if ((LOAD_ON_USE as readonly string[]).includes(name)) {
        throw new AssembleError(
          `${bundle}.js imports ${name} statically; it may load ${name} only by a dynamic import`,
        );
      }
    }
    code.push(bundleCode);
  }
  for (const file of BESIDE_BUNDLES) {
    const from = join(api, 'dist', ...file.split('/'));
    if (!existsSync(from)) {
      throw new AssembleError(`${from} is missing; run corepack pnpm build first`);
    }
    await copyOne(from, join(apiOut, 'dist', ...file.split('/')), stats);
  }
  const migrations = join(api, 'db', 'pg', 'migrations');
  if (!existsSync(join(migrations, 'meta', '_journal.json'))) {
    throw new AssembleError(`${migrations} has no meta/_journal.json`);
  }
  await copyTree(migrations, join(apiOut, 'db', 'pg', 'migrations'), stats);
  const web = join(repoRoot, 'apps', 'web', 'dist');
  if (!existsSync(join(web, 'index.html'))) {
    throw new AssembleError(`${join(web, 'index.html')} is missing; run corepack pnpm build first`);
  }
  await copyTree(web, join(stage, 'app', 'web', 'dist'), stats);
  const tree = productionTree(api, bareImports(code.join('\n')));
  const packed = await copyTreeOf(tree, apiOut, stats);
  log(`app: ${String(packed.length)} production packages (${packed.join(', ')})`);
  const apiPackage = readPackage(api);
  stats.files += await writeNotices({
    repoRoot,
    stage,
    api: placedPackages(tree, 'app/api'),
    web: placedPackages(webProductionTree(join(repoRoot, 'apps', 'web')), 'app/web'),
  });
  const production = Object.fromEntries(
    [...tree.children.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((node) => [node.name, node.version]),
  );
  await writeFile(
    join(apiOut, 'package.json'),
    `${JSON.stringify(
      {
        name: apiPackage.name,
        version: apiPackage.version,
        private: true,
        // The bundles are ES modules.
        type: 'module',
        dependencies: production,
      },
      null,
      2,
    )}\n`,
  );

  // Node: the program and its licence.
  const nodeHome = join(dir('node'), downloadName(pinned('node')).replace(/\.zip$/i, ''));
  await copyOne(join(nodeHome, 'node.exe'), join(stage, 'node', 'node.exe'), stats);
  await copyOne(join(nodeHome, 'LICENSE'), join(stage, 'node', 'LICENSE'), stats);
  await copyOne(join(nodeHome, 'LICENSE'), join(stage, 'licenses', 'node', 'LICENSE'), stats);

  // Postgres: the six tools and their DLLs, its modules and its share folder.
  const pgsql = join(dir('postgres'), 'pgsql');
  const binFiles = await postgresBinFiles(pgsql);
  for (const file of binFiles) {
    await copyOne(join(pgsql, 'bin', file), join(stage, 'pgsql', 'bin', file), stats);
  }
  log(`postgres: pgsql\\bin keeps ${String(binFiles.length)} files (${binFiles.join(', ')})`);
  await copyTree(join(pgsql, 'lib'), join(stage, 'pgsql', 'lib'), stats);
  await copyTree(join(pgsql, 'share'), join(stage, 'pgsql', 'share'), stats);
  for (const file of ['server_license.txt', 'commandlinetools_3rd_party_licenses.txt']) {
    await copyOne(join(pgsql, file), join(stage, 'licenses', 'postgres', file), stats);
  }

  // Caddy and WinSW.
  await copyOne(join(dir('caddy'), 'caddy.exe'), join(stage, 'caddy', 'caddy.exe'), stats);
  await copyOne(join(dir('caddy'), 'LICENSE'), join(stage, 'licenses', 'caddy', 'LICENSE'), stats);
  const winsw = downloadName(pinned('winsw'));
  await copyOne(join(dir('winsw'), winsw), join(stage, 'winsw', winsw), stats);
  await mkdir(join(stage, 'licenses', 'winsw'), { recursive: true });
  await writeFile(join(stage, 'licenses', 'winsw', 'LICENSE.txt'), WINSW_LICENCE);

  const version = typeof apiPackage.version === 'string' ? apiPackage.version : '0.0.0';
  await writeFile(
    join(stage, 'VERSION'),
    [`rampart ${version}`, ...BUNDLED.map((name) => `${name} ${pinned(name).version}`), ''].join(
      '\n',
    ),
  );
  if (stats.skipped.length > 0) {
    log(
      `left out ${String(stats.skipped.length)} key, env or SQLite files: ${stats.skipped.join(', ')}`,
    );
  }
  await writeFile(join(stage, MANIFEST), await manifestOf(stage));
  log(`${String(stats.files)} files copied`);
}

/** Builds the folder; the exit code. */
export async function runAssemble(args: string[], options: AssembleOptions): Promise<number> {
  const { outDir, log } = options;
  if (args.length > 0) {
    log(USAGE);
    return 1;
  }
  const out = resolve(outDir);
  const stage = join(dirname(out), `.${basename(out)}-${randomBytes(4).toString('hex')}`);
  try {
    const components = parseComponents(readFileSync(options.componentsPath, 'utf8'));
    if (within(out, resolve(options.repoRoot)) || within(out, resolve(options.cacheDir))) {
      throw new AssembleError(`${out} holds the repo or the cache`);
    }
    if (existsSync(out) && !isOwnFolder(out)) {
      throw new AssembleError(
        `${out} exists and wasn't made by installer/assemble.ts (no ${MARKER}); move it away first`,
      );
    }
    await mkdir(stage, { recursive: true });
    await build(stage, options, components);
    // The old folder is moved aside whole before the new one goes in, and deleted only then:
    // a folder in use (a node.exe running from it) can't be moved, so it is never half deleted.
    const old = `${stage}-old`;
    if (existsSync(out)) {
      try {
        await rename(out, old);
      } catch (error) {
        throw new AssembleError(
          `${out} is in use (${error instanceof Error ? error.message : String(error)}); stop what runs from it and run this again`,
        );
      }
    }
    try {
      await rename(stage, out);
    } catch (error) {
      if (existsSync(old)) await rename(old, out);
      throw error;
    }
    await rm(old, { recursive: true, force: true }).catch((error: unknown) => {
      log(`the old folder ${old} couldn't be deleted (${String(error)}); delete it by hand`);
    });
    log(`${out} ready`);
    return 0;
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    log(`assemble failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const here = dirname(fileURLToPath(import.meta.url));
  process.exitCode = await runAssemble(process.argv.slice(2), {
    repoRoot: dirname(here),
    componentsPath: join(here, 'components.json'),
    cacheDir: join(here, '.cache'),
    outDir: join(here, 'out', 'Rampart'),
    log: (line) => {
      console.log(line);
    },
  });
}
