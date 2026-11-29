import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');

/**
 * The env object that starts each e2e server in `file`: from `env: {` to its closing brace (the
 * template strings inside hold balanced braces). Only the ones with a STORAGE_PATH start a server.
 */
function serverEnvBlocks(file: string): string[] {
  const text = readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');
  const blocks: string[] = [];
  let start = text.indexOf('env: {');
  while (start !== -1) {
    let depth = 0;
    let end = text.indexOf('{', start);
    for (; end < text.length; end += 1) {
      if (text[end] === '{') depth += 1;
      if (text[end] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    blocks.push(text.slice(start, end + 1));
    start = text.indexOf('env: {', end + 1);
  }
  return blocks.filter((block) => block.includes('STORAGE_PATH:'));
}

/** Every file that starts an e2e server: the config's web server, then the three specs' own. */
const SERVER_FILES = [
  'playwright.config.ts',
  'e2e/auth.spec.ts',
  'e2e/look.spec.ts',
  'e2e/security.spec.ts',
] as const;

describe('e2e servers', () => {
  it('keep their master key inside the run folder, never the checkout key', () => {
    for (const file of SERVER_FILES) {
      const blocks = serverEnvBlocks(file);
      expect(blocks, file).toHaveLength(1);
      const block = blocks[0] ?? '';
      // A key file in this run's folder, never apps/api/data/rampart-secret.key in the checkout,
      expect(block, file).toMatch(/SECRET_KEY_PATH: join\(runDir, '[\w.-]+\.key'\)/);
      // and a RAMPART_SECRET_KEY inherited from the shell can't win: blanked, or the fixed test key.
      expect(block, file).toMatch(/RAMPART_SECRET_KEY: (''|HOSTED_SECRET_KEY)/);
    }
  });
});
