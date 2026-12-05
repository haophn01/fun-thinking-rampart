import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTHOR_CREDIT, LICENSE_SPDX } from '../../apps/api/src/contract/about.ts';

// The licence, the DCO and the trademark draft: their texts are pinned, so a change to any of
// them is a change to this file too.

const root = join(import.meta.dirname, '..', '..');

/** A repo file's text with LF line ends, or `null` when it doesn't exist. */
function textOf(path: string): string | null {
  const file = join(root, path);
  return existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** https://www.gnu.org/licenses/agpl-3.0.txt, read 2026-12-04: its length and SHA-256. */
const AGPL_LENGTH = 34_523;
const AGPL_SHA256 = '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0';

/**
 * The Developer Certificate of Origin 1.1 from https://developercertificate.org/, read
 * 2026-12-04: the text of the page's `<pre>`, with LF line ends and a final newline.
 */
const DCO_SHA256 = 'f7ac75b443f4ca16b503241344b41aeff9503b0c30bedc2b119551d83cb0fa90';

/** The 7(b) term, word for word as the sprint contract writes it, naming the credit. */
const TERM =
  'Additional term under section 7(b): when you convey this program or a work based on it, you ' +
  `must preserve the author attribution "${AUTHOR_CREDIT}", as plain text, in the Appropriate ` +
  'Legal Notices that its user interface displays. In this program those are the footer of every ' +
  'signed-in page and the About page.';

describe('licence and credit', () => {
  it('LICENSE is the AGPL-3.0 text with the 7(b) credit term', () => {
    const license = textOf('LICENSE');
    expect(license, 'LICENSE exists').not.toBeNull();
    const text = license ?? '';

    // First the licence, byte for byte.
    const agpl = text.slice(0, AGPL_LENGTH);
    expect(agpl.startsWith('                    GNU AFFERO GENERAL PUBLIC LICENSE\n')).toBe(true);
    expect(sha256(agpl)).toBe(AGPL_SHA256);

    // Then a blank line and the term, and nothing more.
    const term = text.slice(AGPL_LENGTH);
    expect(term.startsWith('\nAdditional term under section 7(b): ')).toBe(true);
    expect(term.endsWith('.\n')).toBe(true);
    expect(term.trim().replace(/\s+/g, ' ')).toBe(TERM);
    // The credit itself is never broken across lines.
    expect(term).toContain(`"${AUTHOR_CREDIT}"`);
    expect(AUTHOR_CREDIT).toBe('Created by Hao Phan');
  });

  it('every package names the licence', () => {
    // The root and every workspace package, found on disk so a new one is checked too.
    const manifests = [
      'package.json',
      ...['apps', 'packages'].flatMap((parent) =>
        readdirSync(join(root, parent), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => `${parent}/${entry.name}/package.json`)
          .filter((path) => existsSync(join(root, path))),
      ),
    ];
    expect(manifests).toEqual(
      expect.arrayContaining([
        'package.json',
        'apps/api/package.json',
        'apps/web/package.json',
        'packages/catalog/package.json',
        'packages/rules/package.json',
      ]),
    );
    expect(LICENSE_SPDX).toBe('AGPL-3.0-only');
    for (const path of manifests) {
      const manifest = JSON.parse(textOf(path) ?? '{}') as { license?: unknown };
      expect(manifest.license, path).toBe(LICENSE_SPDX);
    }
  });

  it('CONTRIBUTING requires the DCO sign-off', () => {
    const contributing = textOf('CONTRIBUTING.md') ?? '';
    // The section runs from its heading to the next one at the same level.
    const section = /^## Sign off your commits\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(
      contributing,
    )?.[1];
    expect(section, 'a "Sign off your commits" section').toBeDefined();
    const body = section ?? '';

    // The certificate, word for word, in a fenced block so nothing reflows it.
    const fenced = [...body.matchAll(/^```text\n([\s\S]*?)^```$/gm)]
      .map((match) => match[1] ?? '')
      .find((block) => block.startsWith('Developer Certificate of Origin\nVersion 1.1\n'));
    expect(fenced, 'the DCO in a ```text block').toBeDefined();
    expect(sha256(fenced ?? '')).toBe(DCO_SHA256);

    // The rule: a sign-off on every commit, and contributions stay under the licence.
    expect(body).toContain('Signed-off-by:');
    expect(body).toContain('git commit -s');
    expect(body).toContain(LICENSE_SPDX);
  });

  it('the trademark policy is a marked draft', () => {
    const trademarks = textOf('TRADEMARKS.md');
    expect(trademarks, 'TRADEMARKS.md exists').not.toBeNull();
    expect((trademarks ?? '').split('\n')[0]).toBe('DRAFT, not in force.');
  });
});
