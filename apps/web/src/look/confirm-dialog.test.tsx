import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, '..');

/** A page with an opener button and the box, open while asked. */
function Harness(props: {
  pending?: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
  cancelLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Open
      </button>
      <ConfirmDialog
        open={open}
        title="Remove Laptop fleet?"
        confirmLabel="Confirm remove"
        {...(props.cancelLabel === undefined ? {} : { cancelLabel: props.cancelLabel })}
        pending={props.pending ?? false}
        onConfirm={() => {
          props.onConfirm?.();
        }}
        onCancel={() => {
          props.onCancel?.();
          setOpen(false);
        }}
      >
        <p>It leaves the inventory.</p>
      </ConfirmDialog>
    </div>
  );
}

function dialog(): HTMLDialogElement {
  return screen.getByRole<HTMLDialogElement>('dialog', { name: 'Remove Laptop fleet?' });
}

describe('ConfirmDialog', () => {
  it('the confirm box opens, cancels and gives focus back', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(<Harness onCancel={onCancel} />);

    // Closed: no dialog in the accessibility tree.
    expect(screen.queryByRole('dialog')).toBeNull();

    const opener = screen.getByRole('button', { name: 'Open' });
    await user.click(opener);
    const box = dialog();
    expect(box.tagName).toBe('DIALOG');
    expect(box.open).toBe(true);
    expect(box).toHaveTextContent('It leaves the inventory.');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();

    // Cancel calls onCancel, the box closes and focus goes back to the opener.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(box.open).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();

    // Esc does the same.
    await user.click(opener);
    expect(dialog().open).toBe(true);
    await user.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('names the cancel button as told', async () => {
    const user = userEvent.setup();
    render(<Harness cancelLabel="Keep it" />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('confirm and pending', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(<Harness onConfirm={onConfirm} onCancel={onCancel} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));

    // A click on the backdrop lands on the dialog element itself: nothing happens.
    await user.click(dialog());
    fireEvent.click(dialog());
    expect(onCancel).not.toHaveBeenCalled();
    expect(dialog().open).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Confirm remove' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();

    // Pending: both buttons are disabled and Esc does nothing.
    rerender(<Harness onConfirm={onConfirm} onCancel={onCancel} pending />);
    expect(screen.getByRole('button', { name: 'Confirm remove' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await user.keyboard('{Escape}');
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();
    expect(dialog().open).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Confirm remove' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    // A browser that closes it anyway (a second Esc, in Chrome) gets it back while pending.
    dialog().close();
    expect(dialog().open).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();

    // Pending over: Esc cancels again.
    rerender(<Harness onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await user.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a box the browser closes by itself, not pending, counts as Cancel', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(<Harness onCancel={onCancel} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    dialog().close();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('focus edges', async () => {
    const user = userEvent.setup();
    // The opener leaves the document while the box is open.
    function Leaving() {
      const [open, setOpen] = useState(false);
      const [shown, setShown] = useState(true);
      return (
        <div>
          {shown ? (
            <button
              type="button"
              onClick={() => {
                setOpen(true);
              }}
            >
              Open
            </button>
          ) : null}
          <ConfirmDialog
            open={open}
            title="Remove Laptop fleet?"
            confirmLabel="Confirm remove"
            onConfirm={() => {
              setShown(false);
              setOpen(false);
            }}
            onCancel={() => {
              setOpen(false);
            }}
          />
        </div>
      );
    }
    render(<Leaving />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Confirm remove' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();

    // Opened with nothing focused, then closed: nothing throws.
    const { rerender } = render(
      <ConfirmDialog
        open
        title="Nothing focused"
        confirmLabel="Go"
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Nothing focused' })).toBeInTheDocument();
    rerender(
      <ConfirmDialog
        open={false}
        title="Nothing focused"
        confirmLabel="Go"
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(screen.queryByRole('dialog', { name: 'Nothing focused' })).toBeNull();
  });

  it('unmounting while open throws nothing and calls neither callback', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const { unmount } = render(<Harness onCancel={onCancel} onConfirm={onConfirm} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    unmount();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('the box fades and rises on tokens', () => {
    const css = readFileSync(join(here, 'ConfirmDialog.module.css'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    // The box and its backdrop transition opacity on --rp-dur-base; the box also translates.
    const box = /\.dialog\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(box).toMatch(/transition:[^;]*opacity var\(--rp-dur-base\) var\(--rp-ease-out\)/);
    expect(box).toMatch(/transition:[^;]*translate var\(--rp-dur-base\) var\(--rp-ease-out\)/);
    // base.css zeroes every margin: without margin auto the modal sits in the top-left corner.
    expect(box).toMatch(/(?:^|;)\s*margin:\s*auto;/);
    const backdrop = /\.dialog::backdrop\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(backdrop).toMatch(/background:\s*var\(--rp-scrim\)/);
    expect(backdrop).toMatch(/transition:[^;]*opacity var\(--rp-dur-base\) var\(--rp-ease-out\)/);

    // They start from transparent, the box 4 px lower, through @starting-style.
    const starting = css.slice(css.indexOf('@starting-style'));
    expect(css).toContain('@starting-style');
    expect(starting).toMatch(/\.dialog\[open\]\s*\{[^}]*opacity:\s*0[^}]*translate:\s*0 4px/);
    expect(starting).toMatch(/\.dialog\[open\]::backdrop\s*\{[^}]*opacity:\s*0/);

    // No literal time and no other colour: reduced motion makes it instant through the tokens.
    expect(css).not.toMatch(/\d+m?s\b/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  it('no browser confirm remains', () => {
    function files(dir: string): string[] {
      return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return files(path);
        return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
      });
    }
    // `window.confirm` anywhere, or a bare `confirm(` call in a file that declares no `confirm`
    // of its own (RecoverySheet's `async function confirm` is its own, not the browser's).
    const WINDOW = /\b(?:window|globalThis|self)\s*\.\s*confirm\b/;
    const BARE = /(?<![\w.$]|function\s+)confirm\s*\(/;
    const OWN = /\b(?:function\s+confirm\b|(?:const|let|var)\s+confirm\b)/;
    function callsBrowserConfirm(text: string): boolean {
      return WINDOW.test(text) || (BARE.test(text) && !OWN.test(text));
    }
    expect(callsBrowserConfirm('if (window.confirm("Sure?")) go();')).toBe(true);
    expect(callsBrowserConfirm('if (confirm("Sure?")) go();')).toBe(true);
    expect(callsBrowserConfirm('const ok = globalThis.confirm;')).toBe(true);
    expect(callsBrowserConfirm('async function confirm(s) {}\nvoid confirm(sheet);')).toBe(false);
    expect(callsBrowserConfirm('void api.confirm(sheet);')).toBe(false);

    const offenders = files(SRC)
      .filter((path) => {
        const text = readFileSync(path, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '');
        return callsBrowserConfirm(text);
      })
      .map((path) => relative(SRC, path).split(sep).join('/'));
    expect(offenders).toEqual([]);
  });
});
