import {
  NOT_CHECKED_TEXT,
  REFUSED_NEXT_STEPS,
  SCAN_STAMPS,
  THREAT_REFUSED_TEXT,
  UNCHECKED_REFUSED_TEXT,
  UPLOAD_STEPS,
} from '@rampart/api/contract';
import { render, screen, within } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileField, trackerAfterRefusal, trackerAfterSave, type UploadTrackerState } from './index';

/*
 * The upload tracker (sprint scan, W1): Upload → Virus check → Saved, filling in Ink, Red on a
 * refusal, ending in a scan stamp. FileField shows it through its `tracker` prop.
 */

const IN_FLIGHT = 'Uploading, then checking with your antivirus…';

function field(tracker?: UploadTrackerState, error?: string) {
  return <FileField label="Evidence file" onFileChange={vi.fn()} tracker={tracker} error={error} />;
}

/** Each step's name and fill, in order. */
function steps(): string[] {
  const list = screen.getByRole('list', { name: 'Upload steps' });
  return within(list)
    .getAllByRole('listitem')
    .map((step) => `${step.dataset.step ?? '?'}:${step.dataset.state ?? '?'}`);
}

function live(): HTMLElement {
  const region = document.querySelector<HTMLElement>('[aria-live="polite"]');
  if (region === null) throw new Error('no polite live region');
  return region;
}

/** A check time the tracker reads as this upload's own. */
function justNow(): string {
  return new Date().toISOString();
}

/** The tracker's words for a check at `checkedAt`, read at `now`. */
function wordsAt(now: string, checkedAt: string | null | undefined): string {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  const tracker: UploadTrackerState =
    checkedAt === undefined
      ? { kind: 'saved', antivirus: 'Norton' }
      : { kind: 'saved', antivirus: 'Norton', checkedAt };
  const view = render(field(tracker));
  const words = within(live()).getByText(/^Checked by Norton/).textContent;
  view.unmount();
  return words;
}

/*
 * Bytes an earlier upload proved clean, uploaded again while no antivirus answers, keep that
 * earlier clean record: the tracker says when that check was, and never "just now" for it.
 */
describe('the clean line says when the check was', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const NOW = '2026-12-13T10:00:00.000Z';

  it('a record from an earlier upload says its own date, not "just now"', () => {
    const words = wordsAt(NOW, '2026-12-01T09:30:00.000Z');
    expect(words).not.toMatch(/just now/);
    const date = new Date('2026-12-01T09:30:00.000Z').toLocaleString(undefined, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    expect(words).toBe(`Checked by Norton on ${date}.`);
  });

  it('a check under two minutes old is "just now"; two minutes or more is its date', () => {
    expect(wordsAt(NOW, '2026-12-13T09:58:01.000Z')).toBe('Checked by Norton just now.');
    expect(wordsAt(NOW, '2026-12-13T09:58:00.000Z')).toMatch(/^Checked by Norton on .+\.$/);
    expect(wordsAt(NOW, '2026-12-13T09:50:00.000Z')).toMatch(/^Checked by Norton on .+\.$/);
  });

  it("a server clock a little ahead still reads as this upload's own check", () => {
    expect(wordsAt(NOW, '2026-12-13T10:00:30.000Z')).toBe('Checked by Norton just now.');
    // Far ahead is no time this browser can vouch for: the date, as stored.
    expect(wordsAt(NOW, '2026-12-13T10:05:00.000Z')).toMatch(/^Checked by Norton on .+\.$/);
  });

  it('with no time or an unreadable one, claims no time at all', () => {
    expect(wordsAt(NOW, undefined)).toBe('Checked by Norton.');
    expect(wordsAt(NOW, null)).toBe('Checked by Norton.');
    expect(wordsAt(NOW, 'not a date')).toBe('Checked by Norton.');
  });
});

describe('a clean upload fills Upload, Virus check, Saved', () => {
  it('in flight, only Upload is on, with the status line in a polite live region', () => {
    render(field({ kind: 'sending' }));
    expect(steps()).toEqual(['Upload:on', 'Virus check:empty', 'Saved:empty']);
    expect(within(live()).getByText(IN_FLIGHT)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /stamp/i })).toBeNull();
  });

  it('a clean answer fills all three and stamps SCANNED · CLEAN naming the antivirus', () => {
    const { rerender } = render(field({ kind: 'sending' }));
    rerender(field({ kind: 'saved', antivirus: 'Norton Antivirus', checkedAt: justNow() }));
    expect(steps()).toEqual(['Upload:on', 'Virus check:on', 'Saved:on']);
    const stamp = within(live()).getByRole('img', { name: `Stamp: ${SCAN_STAMPS.clean}` });
    expect(stamp).toHaveTextContent(SCAN_STAMPS.clean);
    expect(stamp).toHaveAttribute('data-tone', 'ink');
    expect(within(live()).getByText('Checked by Norton Antivirus just now.')).toBeInTheDocument();
    expect(within(live()).queryByText(IN_FLIGHT)).toBeNull();
  });

  it('with no antivirus name, says "your antivirus"', () => {
    render(field({ kind: 'saved', antivirus: null, checkedAt: justNow() }));
    expect(screen.getByText('Checked by your antivirus just now.')).toBeInTheDocument();
  });

  it('a very long antivirus name stays in the line', () => {
    const name = `${'Norton 360 Deluxe, '.repeat(25)}Windows Security`;
    render(field({ kind: 'saved', antivirus: name, checkedAt: justNow() }));
    expect(screen.getByText(`Checked by ${name} just now.`)).toBeInTheDocument();
  });

  it('the step names are the contract steps, in order', () => {
    render(field({ kind: 'sending' }));
    const list = screen.getByRole('list', { name: 'Upload steps' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((s) => s.dataset.step),
    ).toEqual([...UPLOAD_STEPS]);
    // Each step says its fill in words, so it never relies on colour alone.
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Upload: in progress');
  });

  it('shows no tracker without the prop, and an idle tracker shows no steps', () => {
    const { rerender } = render(field());
    expect(screen.queryByRole('list', { name: 'Upload steps' })).toBeNull();
    expect(document.querySelector('[aria-live="polite"]')).toBeNull();
    rerender(field({ kind: 'idle' }));
    expect(screen.queryByRole('list', { name: 'Upload steps' })).toBeNull();
    // The live region is there before the first upload, so the first answer is announced.
    expect(live()).toBeEmptyDOMElement();
  });
});

describe('refusals and not checked', () => {
  it('a threat leaves Saved empty, marks Virus check red and stamps REFUSED · THREAT FOUND', () => {
    render(field({ kind: 'threat', fileName: 'invoice.pdf' }));
    expect(steps()).toEqual(['Upload:on', 'Virus check:bad', 'Saved:empty']);
    const stamp = within(live()).getByRole('img', { name: `Stamp: ${SCAN_STAMPS.threat}` });
    expect(stamp).toHaveAttribute('data-tone', 'red');
    expect(within(live()).getByText(THREAT_REFUSED_TEXT('invoice.pdf'))).toBeInTheDocument();
    for (const step of REFUSED_NEXT_STEPS) {
      expect(within(live()).getByText(step)).toBeInTheDocument();
    }
  });

  it('not checked keeps Virus check dashed and stamps NOT CHECKED', () => {
    render(field({ kind: 'not_checked' }));
    expect(steps()).toEqual(['Upload:on', 'Virus check:skipped', 'Saved:on']);
    const stamp = within(live()).getByRole('img', { name: `Stamp: ${SCAN_STAMPS.not_checked}` });
    expect(stamp).toHaveAttribute('data-tone', 'graphite');
    expect(within(live()).getByText(NOT_CHECKED_TEXT)).toBeInTheDocument();
  });

  it('refused because it could not be checked marks Virus check red with its words', () => {
    render(field({ kind: 'unchecked_refused' }));
    expect(steps()).toEqual(['Upload:on', 'Virus check:bad', 'Saved:empty']);
    expect(within(live()).getByText(UNCHECKED_REFUSED_TEXT)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: `Stamp: ${SCAN_STAMPS.clean}` })).toBeNull();
  });

  it('every stamp is the one InspectionStamp, and no ScanStamp remains', async () => {
    const look: Record<string, unknown> = await import('./index');
    expect(look).not.toHaveProperty('ScanStamp');
    // Every web source file: no ScanStamp is defined, imported or used anywhere.
    const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
    const offenders = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(?:ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => /\bScanStamp\b/.test(readFileSync(join(SRC, file), 'utf8')));
    expect(offenders).toEqual([]);

    // The tracker's stamp is the scan form of InspectionStamp: the same words, names and tones.
    const tones = [
      [{ kind: 'saved', antivirus: 'Norton' }, 'clean', 'ink'],
      [{ kind: 'not_checked' }, 'not_checked', 'graphite'],
      [{ kind: 'threat', fileName: 'a.pdf' }, 'threat', 'red'],
      [{ kind: 'blocked' }, 'blocked', 'red'],
    ] as const;
    for (const [state, scan, tone] of tones) {
      const view = render(field(state));
      const stamp = within(live()).getByRole('img', { name: `Stamp: ${SCAN_STAMPS[scan]}` });
      expect(stamp.textContent).toBe(SCAN_STAMPS[scan]);
      expect(stamp).toHaveAttribute('data-tone', tone);
      expect(stamp).toHaveAttribute('data-scan', scan);
      view.unmount();
    }
  });

  it('saved bytes already found with a threat stamp BLOCKED · THREAT FOUND', () => {
    render(field({ kind: 'blocked' }));
    expect(steps()).toEqual(['Upload:on', 'Virus check:bad', 'Saved:on']);
    expect(
      within(live()).getByRole('img', { name: `Stamp: ${SCAN_STAMPS.blocked}` }),
    ).toHaveAttribute('data-tone', 'red');
  });

  it("another error shows today's message, with no steps", () => {
    render(field({ kind: 'idle' }, 'This file expands to more than 100 times its size.'));
    expect(screen.queryByRole('list', { name: 'Upload steps' })).toBeNull();
    expect(
      screen.getByText('This file expands to more than 100 times its size.'),
    ).toBeInTheDocument();
  });

  it('reads the answer into the tracker', () => {
    const at = '2026-12-12T10:00:00.000Z';
    expect(
      trackerAfterSave({ state: 'clean', antivirus: 'Norton', threat: null, checkedAt: at }),
    ).toEqual({ kind: 'saved', antivirus: 'Norton', checkedAt: at });
    expect(
      trackerAfterSave({ state: 'not_checked', antivirus: null, threat: null, checkedAt: null }),
    ).toEqual({ kind: 'not_checked' });
    expect(
      trackerAfterSave({
        state: 'threat',
        antivirus: null,
        threat: 'Malware found',
        checkedAt: at,
      }),
    ).toEqual({ kind: 'blocked' });
    // A saved answer with no file scan (a reference) is not checked.
    expect(trackerAfterSave(undefined)).toEqual({ kind: 'not_checked' });

    expect(trackerAfterRefusal('upload_threat_found', 'a.pdf')).toEqual({
      kind: 'threat',
      fileName: 'a.pdf',
    });
    expect(trackerAfterRefusal('upload_not_checked', 'a.pdf')).toEqual({
      kind: 'unchecked_refused',
    });
    for (const code of ['file_refused', 'network_error', 'validation_failed', 'internal']) {
      expect(trackerAfterRefusal(code, 'a.pdf')).toBeNull();
    }
  });
});

describe('the fill follows the motion tokens', () => {
  const LOOK = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(join(LOOK, 'UploadTracker.module.css'), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

  /** The declaration `property` of the rule whose selector is exactly `selector`. */
  function decl(selector: string, property: string): string | undefined {
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if ((match[1] ?? '').trim() !== selector) continue;
      for (const part of (match[2] ?? '').split(';')) {
        const at = part.indexOf(':');
        if (at > 0 && part.slice(0, at).trim() === property) return part.slice(at + 1).trim();
      }
    }
    return undefined;
  }

  it('each bar fills on the base time, 200 ms after the one before it', () => {
    const transition = decl('.bar', 'transition') ?? '';
    expect(transition).toMatch(/background-color var\(--rp-dur-base\) var\(--rp-ease-out\)/);
    expect(transition).toMatch(/border-color var\(--rp-dur-base\) var\(--rp-ease-out\)/);
    expect(decl('.step:nth-child(1) .bar', 'transition-delay')).toBeUndefined();
    expect(decl('.step:nth-child(2) .bar', 'transition-delay')).toBe('var(--rp-dur-base)');
    expect(decl('.step:nth-child(3) .bar', 'transition-delay')).toBe(
      'calc(var(--rp-dur-base) * 2)',
    );
  });

  it('the stamp and its words come in after the third step', () => {
    const animation = decl('.result', 'animation') ?? '';
    expect(animation).toContain('var(--rp-dur-base) var(--rp-ease-out)');
    expect(animation).toContain('calc(var(--rp-dur-base) * 3)');
    expect(animation).not.toMatch(/infinite/);
  });

  it('every answer sets each step at once, so reduced motion (every --rp-dur 0 ms) fills at once', () => {
    const tokens = readFileSync(join(LOOK, 'tokens.css'), 'utf8');
    const reduce = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(tokens)?.[1];
    expect(reduce).toMatch(/--rp-dur-base:\s*0ms/);
    // The order lives only in CSS delays on the base token: the DOM is final on the first render.
    render(field({ kind: 'saved', antivirus: 'Norton' }));
    expect(steps()).toEqual(['Upload:on', 'Virus check:on', 'Saved:on']);
  });

  it('has no literal time in the CSS', () => {
    expect(css).not.toMatch(/(?<![\w-])\d*\.?\d+m?s(?![\w-])/i);
  });
});
