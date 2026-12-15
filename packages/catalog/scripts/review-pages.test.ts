import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { HelpFamilyFile, RequirementHelp } from '../src/help';
import { loadHelp } from '../src/help-load';
import { loadCatalog } from '../src/load';
import { renderFamilyPage, writePages } from './review-pages';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const catalog = loadCatalog();
const drafted = loadHelp().families.filter((f) => f.entries.length > 0);
const AT = drafted.find((f) => f.family === 'AT') as HelpFamilyFile;

const made: string[] = [];
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'review-pages-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true });
});

describe('review pages', () => {
  it('a family page holds every entry', () => {
    const reviewed: HelpFamilyFile = {
      ...AT,
      entries: AT.entries.map((e, i) =>
        // The first stamped, the rest drafts, whatever the bundled AT's stamps.
        i === 0
          ? { ...e, reviewedBy: 'Pat Doe', reviewedOn: '2026-12-14' }
          : { ...e, reviewedBy: null, reviewedOn: null },
      ),
    };
    const html = renderFamilyPage(catalog, reviewed);
    for (const entry of reviewed.entries) {
      const requirement = catalog.requirements.find((r) => r.id === entry.requirementId);
      expect(html).toContain(entry.requirementId);
      expect(html).toContain(requirement?.text.slice(0, 40).replace(/&/g, '&amp;'));
      for (const o of requirement?.objectives ?? []) expect(html).toContain(o.id);
      expect(html).toContain(entry.asks.slice(0, 30));
      for (const item of [...entry.usualEvidence, ...entry.commonMistakes]) {
        expect(html).toContain(item.slice(0, 25));
      }
    }
    expect(html).toContain('<mark class="blank">[');
    expect(html).toContain('DRAFT — NOT YET REVIEWED');
    expect(html).toContain('Reviewed by Pat Doe on 2026-12-14');
    expect(html).toContain('Reply "approve AT", or send the changes you want.');
    expect(html).toContain('help:approve -- --family AT --by');
  });

  it('pages are safe and offline', () => {
    const nasty = '<b>&"x"</b> [a<i>]';
    const entry: RequirementHelp = {
      ...(AT.entries[0] as RequirementHelp),
      asks: nasty,
      exampleStatement: nasty,
      usualEvidence: [nasty],
      commonMistakes: [nasty],
      reviewedBy: nasty,
      reviewedOn: nasty,
    };
    const id = entry.requirementId;
    const evil = {
      ...catalog,
      requirements: catalog.requirements.map((r) =>
        r.id === id ? { ...r, text: nasty, objectives: [{ id: '3.2.1[a]', text: nasty }] } : r,
      ),
    };
    const html = renderFamilyPage(evil, { family: 'AT', entries: [entry] });
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<i>');
    expect(html).toContain('&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;');
    const real = renderFamilyPage(catalog, AT);
    for (const page of [html, real]) {
      expect(page).not.toMatch(/<script/i);
      expect(page).not.toMatch(/https?:\/\//i);
      expect(page).not.toMatch(/<(link|img|iframe)\b/i);
    }
  });

  it('deterministic, drafted families only', () => {
    const out = tmp();
    writeFileSync(join(out, 'keep.txt'), 'mine');
    const empty: HelpFamilyFile = { family: 'CM', entries: [] };
    const files = writePages(out, catalog, [...drafted, empty]);
    expect(files.map((f) => f.slice(out.length + 1)).sort()).toEqual(
      drafted.map((f) => `${f.family}.html`).sort(),
    );
    expect(readdirSync(out).sort()).toEqual(
      ['keep.txt', ...drafted.map((f) => `${f.family}.html`)].sort(),
    );
    expect(readFileSync(join(out, 'keep.txt'), 'utf8')).toBe('mine');
    const first = readFileSync(join(out, 'AT.html'));
    writePages(out, catalog, [...drafted, empty]);
    expect(readFileSync(join(out, 'AT.html')).equals(first)).toBe(true);
    expect(writePages(tmp(), catalog, [empty])).toEqual([]);
  });

  it('needs an out folder', () => {
    const cwd = tmp();
    const run = (...args: string[]) =>
      spawnSync(
        process.execPath,
        ['--import', 'tsx', join(packageDir, 'scripts/review-pages.ts'), ...args],
        { cwd: packageDir, encoding: 'utf8' },
      );
    const none = run();
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('--out <folder> is required');
    expect(none.stdout).toBe('');
    const bare = run('--out');
    expect(bare.status).toBe(1);
    expect(bare.stderr).toContain('--out <folder> is required');
    const ok = run('--out', cwd);
    expect(ok.status).toBe(0);
    expect(readdirSync(cwd).sort()).toEqual(drafted.map((f) => `${f.family}.html`).sort());
  });
});
