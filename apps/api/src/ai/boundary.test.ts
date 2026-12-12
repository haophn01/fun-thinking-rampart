import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The loopback boundary, in the tree: only the client (this folder) knows Ollama's port and its
// generate path, so the bench and anything later take the address from DEFAULT_OLLAMA_URL and
// the host rule in createOllamaClient; and inside the app only the AI parts import this folder:
// the AI setting (`src/ops/ai*.ts`), the review api (`src/ssp-data/ai-drafts/`), the seam that
// hands the client to the routes (`src/app.ts`, `src/routes/index.ts`), the test harness, and
// test files. Nothing else can reach a model.

/** The repo root. */
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** The folders the scan walks, repo-relative. */
const SCANNED = ['apps', 'packages', 'tests', 'e2e', 'scripts', 'installer'];

/** Folders never walked: dependencies, build output and downloads. Symlinks are never followed. */
const SKIPPED = new Set(['node_modules', 'dist', '.cache', 'out', 'coverage', 'test-results']);

/** The client's folder: the only place the forms below may appear. */
const AI = 'apps/api/src/ai/';
/** The app: no file here outside `AI` may import from `AI`. */
const API_SRC = 'apps/api/src/';

/**
 * Whether `file` (repo-relative, `/`-separated, inside `API_SRC`) may import from `AI`: the AI
 * parts, the seam, the harness and test files.
 */
export function mayImportAi(file: string): boolean {
  if (!file.startsWith(API_SRC)) return false;
  const inApp = file.slice(API_SRC.length);
  if (/\.test\.tsx?$/.test(inApp)) return true;
  if (inApp.startsWith('ai/') || inApp.startsWith('ssp-data/ai-drafts/')) return true;
  if (/^ops\/ai[^/]*\.ts$/.test(inApp)) return true;
  return ['app.ts', 'routes/index.ts', 'testing/harness.ts'].includes(inApp);
}

/** What only the client may say, named for the failure message. */
const OLLAMA_FORMS: readonly (readonly [name: string, pattern: RegExp])[] = [
  ["Ollama's port 11434", /11434/],
  ['/api/generate', /\/api\/generate/],
];

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g;

/** The Ollama-only forms in a file's text, one entry per line and form. */
export function ollamaForms(text: string): string[] {
  const found: string[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    for (const [name, pattern] of OLLAMA_FORMS) {
      if (pattern.test(line)) found.push(`${String(index + 1)}: ${name}`);
    }
  }
  return found;
}

/**
 * The import specifiers in `text` that resolve into `apps/api/src/ai/`, given the importing
 * file's repo-relative path (`/`-separated).
 */
export function aiImports(text: string, file: string): string[] {
  const found: string[] = [];
  const folder = posix.dirname(file);
  for (const match of text.matchAll(IMPORT)) {
    const specifier = match[1] ?? '';
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
    const target = posix.normalize(posix.join(folder, specifier));
    if (target === AI.slice(0, -1) || target.startsWith(AI)) found.push(specifier);
  }
  return found;
}

/** Every `.ts` and `.tsx` file under `folder`, repo-relative with `/`, sorted. */
function walk(folder: string): string[] {
  const files: string[] = [];
  const visit = (relativeFolder: string) => {
    for (const entry of readdirSync(join(ROOT, relativeFolder), { withFileTypes: true })) {
      const path = `${relativeFolder}/${entry.name}`;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) visit(path);
      } else if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
        files.push(path);
      }
    }
  };
  visit(folder);
  return files.sort();
}

function read(file: string): string {
  return readFileSync(join(ROOT, file), 'utf8');
}

describe('the Ollama boundary', () => {
  it('only the client talks to Ollama, and only the AI parts import it', () => {
    // The scanners catch what they are for, and pass what they aren't.
    expect(
      ollamaForms("const url = 'http://127.0.0.1:11434';\nfetch(`${base}/api/generate`)"),
    ).toEqual(["1: Ollama's port 11434", '2: /api/generate']);
    expect(ollamaForms("const port = 3000;\nfetch('/api/health');\n// generate a report")).toEqual(
      [],
    );
    expect(
      aiImports("import { createOllamaClient } from './ai/ollama';", 'apps/api/src/app.ts'),
    ).toEqual(['./ai/ollama']);
    expect(aiImports("import { x } from '../ai';", 'apps/api/src/routes/index.ts')).toEqual([
      '../ai',
    ]);
    expect(
      aiImports("const m = await import('../../ai/prompt');", 'apps/api/src/a/b/c.ts'),
    ).toEqual(['../../ai/prompt']);
    expect(aiImports("import { x } from '../ai-bench/x';", 'apps/api/src/app.ts')).toEqual([]);
    expect(aiImports("import { x } from './ai';", 'apps/api/src/app.ts')).toEqual(['./ai']);
    expect(aiImports("import { x } from './aid/ollama';", 'apps/api/src/app.ts')).toEqual([]);
    expect(aiImports("import { x } from '../ollama';", 'apps/api/src/ai/testing/f.ts')).toEqual([
      '../ollama',
    ]);
    expect(aiImports("import { x } from 'openai';", 'apps/api/src/app.ts')).toEqual([]);

    // The walk reaches the whole tree: the app, the web app, the packages, the repo tests, e2e,
    // the scripts and the installer, this folder included; dependencies and output never.
    const files = SCANNED.flatMap(walk);
    for (const expected of [
      'apps/api/src/app.ts',
      'apps/api/src/server.ts',
      'apps/api/ops/backup/cli.ts',
      'apps/api/src/ai/ollama.ts',
      'apps/web/src/main.tsx',
      'packages/rules/src/index.ts',
      'tests/repo/ci-workflow.test.ts',
      'e2e/smoke.spec.ts',
      'scripts/start.ts',
      'installer/assemble.ts',
    ]) {
      expect(files).toContain(expected);
    }
    expect(files.some((file) => file.includes('/node_modules/'))).toBe(false);
    expect(files.some((file) => file.includes('/dist/'))).toBe(false);
    expect(files.length).toBeGreaterThan(400);

    // The client does write the port, so the exclusion below is what keeps the scan clean.
    expect(ollamaForms(read('apps/api/src/ai/ollama.ts'))).not.toEqual([]);

    // Outside the client's folder, nothing names the port or the generate path.
    const outsideAi = files.filter((file) => !file.startsWith(AI));
    const talkers = outsideAi.flatMap((file) =>
      ollamaForms(read(file)).map((form) => `${file}:${form}`),
    );
    expect(talkers).toEqual([]);

    // The allowlist takes the AI parts, the seam, the harness and test files, and nothing else.
    for (const allowed of [
      'apps/api/src/ai/workspace.ts',
      'apps/api/src/ops/ai.ts',
      'apps/api/src/ops/ai-routes.ts',
      'apps/api/src/ssp-data/ai-drafts/routes.ts',
      'apps/api/src/ssp-data/ai-drafts/x/y.ts',
      'apps/api/src/app.ts',
      'apps/api/src/routes/index.ts',
      'apps/api/src/testing/harness.ts',
      'apps/api/src/ops/cui-files.test.ts',
      'apps/api/src/security/route-matrix.test.ts',
    ]) {
      expect(mayImportAi(allowed), allowed).toBe(true);
    }
    for (const refused of [
      'apps/api/src/server.ts',
      'apps/api/src/ops/routes.ts',
      'apps/api/src/ops/cui-files.ts',
      'apps/api/src/ops/sub/ai.ts',
      'apps/api/src/opsai.ts',
      'apps/api/src/ssp-data/routes.ts',
      'apps/api/src/ssp-data/ai-draftsx/routes.ts',
      'apps/api/src/routes/other.ts',
      'apps/api/src/testing/fixtures.ts',
      'apps/api/src/security/route-matrix.ts',
      'apps/api/src/app.tsx',
      'apps/web/src/main.tsx',
    ]) {
      expect(mayImportAi(refused), refused).toBe(false);
    }

    // Inside the app, outside the client's folder, only the allowlisted files import the client.
    const app = outsideAi.filter((file) => file.startsWith(API_SRC));
    expect(app).toContain('apps/api/src/app.ts');
    expect(app).toContain('apps/api/src/server.ts');
    expect(app).toContain('apps/api/src/routes/index.ts');
    const importers = app.flatMap((file) =>
      aiImports(read(file), file).map((specifier) => `${file} imports ${specifier}`),
    );
    const outsideAllowlist = importers.filter((line) => !mayImportAi(line.split(' ')[0] ?? ''));
    expect(outsideAllowlist).toEqual([]);

    // The seam is wired: the app builds the client, the routes take it, and the harness fakes it.
    const importing = new Set(importers.map((line) => line.split(' ')[0]));
    for (const seam of [
      'apps/api/src/app.ts',
      'apps/api/src/routes/index.ts',
      'apps/api/src/testing/harness.ts',
      'apps/api/src/ops/ai.ts',
    ]) {
      expect(importing.has(seam), `${seam} imports src/ai/`).toBe(true);
    }
  });

  it('lint and typecheck cover the bench folder', () => {
    const { include } = JSON.parse(read('apps/api/tsconfig.json')) as { include?: string[] };
    expect(include).toContain('src/**/*.ts');
    expect(include).toContain('ai-bench/**/*.ts');
  });
});
