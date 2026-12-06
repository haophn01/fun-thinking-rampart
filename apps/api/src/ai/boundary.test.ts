import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The loopback boundary, in the tree: only the client (this folder) knows Ollama's port and its
// generate path, so the bench and anything later take the address from DEFAULT_OLLAMA_URL and
// the host rule in createOllamaClient; and nothing in the app imports the client yet, so no route
// and no startup path can reach a model in this sprint.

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
  it('only the client talks to Ollama, and nothing in the app imports it yet', () => {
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

    // Inside the app, outside the client's folder, nothing imports the client.
    const app = outsideAi.filter((file) => file.startsWith(API_SRC));
    expect(app).toContain('apps/api/src/app.ts');
    expect(app).toContain('apps/api/src/server.ts');
    expect(app).toContain('apps/api/src/routes/index.ts');
    const importers = app.flatMap((file) =>
      aiImports(read(file), file).map((specifier) => `${file} imports ${specifier}`),
    );
    expect(importers).toEqual([]);
  });

  it('lint and typecheck cover the bench folder', () => {
    const { include } = JSON.parse(read('apps/api/tsconfig.json')) as { include?: string[] };
    expect(include).toContain('src/**/*.ts');
    expect(include).toContain('ai-bench/**/*.ts');
  });
});
