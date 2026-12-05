import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CUI_CHECKLIST } from '../../apps/api/src/contract/ops.ts';
import {
  ASSET_CATEGORY_LABELS,
  RESPONSIBILITY_PARTIES,
  RESPONSIBILITY_PARTY_LABELS,
} from '../../apps/api/src/contract/ssp-data.ts';

// The four docs of sprint cui-and-open's X2 are read by a shop's IT helper and by a CMMC
// assessor. So their lists come from the code's own sources of truth (the stricter checklist, the
// asset categories, the responsibility parties and the catalog's families), and every path they
// cite must exist.

const root = join(import.meta.dirname, '..', '..');

const HELPER_GUIDE = 'docs/helper-guide.md';
const HARDENING_GUIDE = 'docs/hardening-guide.md';
const SSP_TEXT = 'docs/ssp-rampart.md';
const ESP_TEXT = 'docs/esp-helper.md';
const DOCS = [HELPER_GUIDE, HARDENING_GUIDE, SSP_TEXT, ESP_TEXT] as const;

function read(file: string): string {
  expect(existsSync(join(root, file)), `${file} exists`).toBe(true);
  return readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');
}

/** The body of one `## <name>` section, up to the next `## ` heading. */
function section(text: string, name: string): string {
  const start = text.indexOf(`\n## ${name}\n`);
  if (start === -1) throw new Error(`no "## ${name}" section`);
  const body = text.slice(start + name.length + 5);
  const next = body.indexOf('\n## ');
  return next === -1 ? body : body.slice(0, next);
}

/** The data rows of the first table in a section: cells trimmed, header and divider dropped. */
function tableRows(body: string): string[][] {
  const lines = body.split('\n').filter((l) => l.trimStart().startsWith('|'));
  return lines.slice(2).map((line) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.trim()),
  );
}

interface CatalogFile {
  families: { code: string; name: string; requirementIds: string[] }[];
}

/** The catalog's families, from the data the app loads. */
function catalogFamilies(): CatalogFile['families'] {
  const file = join(root, 'packages', 'catalog', 'data', 'nist-800-171-r2.json');
  return (JSON.parse(readFileSync(file, 'utf8')) as CatalogFile).families;
}

describe('the X2 docs', () => {
  it('the hardening guide and SSP text cover the checklist and both categories', () => {
    const hardening = read(HARDENING_GUIDE);
    // Every checklist item, word for word, so the screen and the guide can't drift apart.
    for (const item of CUI_CHECKLIST) expect(hardening, item).toContain(item);
    // The scanning sentence, and the two rules every reader must get.
    expect(hardening).toMatch(/sealed[^.\n]*can(?:'|’)t be scanned/i);
    expect(hardening).toMatch(/whole install as sensitive/i);
    expect(hardening).toMatch(/C3PAO/);
    expect(hardening).toMatch(/BitLocker/);
    expect(hardening).toMatch(/Defender/);

    const ssp = read(SSP_TEXT);
    const cui = ASSET_CATEGORY_LABELS.cui;
    const spa = ASSET_CATEGORY_LABELS.spa;
    expect(ssp).toContain(cui);
    expect(ssp).toContain(spa);
    // The default and the exception, each under its category's own name.
    expect(ssp).toMatch(new RegExp(`${spa}[^\\n]*by default|by default[^\\n]*${spa}`, 'i'));
    expect(ssp).toMatch(
      new RegExp(
        `${cui}[^\\n]*CUI files (?:are |is )?on|CUI files (?:are |is )?on[^\\n]*${cui}`,
        'i',
      ),
    );
    // Rampart doesn't certify anyone: the text must say so, and must never claim it.
    expect(ssp).toMatch(/does not (?:certify|make)|doesn(?:'|’)t (?:certify|make)/i);
    expect(`${hardening}\n${ssp}`).not.toMatch(
      /\b(?:is|are) CMMC[- ]certified\b|\bguarantees? compliance\b/i,
    );
  });

  it('the ESP matrix has a row per family with a known party', () => {
    const esp = read(ESP_TEXT);
    const rows = tableRows(section(esp, 'Responsibility matrix'));
    const families = catalogFamilies();
    expect(families.length).toBe(14);
    const labels = RESPONSIBILITY_PARTIES.map((p) => RESPONSIBILITY_PARTY_LABELS[p]) as string[];
    // Columns: family code, family name, requirement count, party, who does what.
    expect(rows.map((r) => r[0])).toEqual(families.map((f) => f.code));
    for (const family of families) {
      const row = rows.find((r) => r[0] === family.code);
      expect(row, family.code).toBeDefined();
      expect(row?.length, `${family.code} has five cells`).toBe(5);
      expect(row?.[1], `${family.code} name`).toBe(family.name);
      expect(row?.[2], `${family.code} count`).toBe(String(family.requirementIds.length));
      expect(labels, `${family.code} party "${row?.[3] ?? ''}"`).toContain(row?.[3]);
      expect(row?.[4]?.length ?? 0, `${family.code} says who does what`).toBeGreaterThan(30);
    }
    // The helper gives guidance over a screen the shop controls: the text says so.
    expect(esp).toMatch(/screen share/i);
  });

  it('every repo path the docs cite exists, and none is left unfinished', () => {
    const problems: string[] = [];
    for (const file of DOCS) {
      const text = read(file);
      if (/\bTODO\b|\bTBD\b/i.test(text)) problems.push(`${file}: unfinished`);
      if (/<[A-Za-z][^<>\n]*>/.test(text.replace(/`[^`\n]*`/g, ''))) {
        problems.push(`${file}: an angle-bracket placeholder outside code`);
      }
      for (const m of text.matchAll(/`([^`\n]+)`/g)) {
        const token = m[1] ?? '';
        if (!/^(?:apps|docs|installer|packages|scripts|tests)\/[\w./-]+$/.test(token)) continue;
        if (!existsSync(join(root, token))) problems.push(`${file}: ${token} does not exist`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('the helper guide covers Get help, the Recovery Sheet copy and the screen share', () => {
    const guide = read(HELPER_GUIDE);
    expect(guide).toMatch(/Get help/);
    expect(guide).toMatch(/Recovery Sheet/);
    expect(guide).toMatch(/screen share/i);
    expect(guide).toMatch(/six words/i);
    // The guide points at the other three, which exist.
    for (const doc of ['hardening-guide.md', 'ssp-rampart.md', 'esp-helper.md']) {
      expect(guide, doc).toContain(doc);
    }
    // TRADEMARKS.md is a draft; no doc here may cite it as in force.
    for (const file of DOCS) expect(read(file), file).not.toMatch(/TRADEMARKS/);
  });
});
