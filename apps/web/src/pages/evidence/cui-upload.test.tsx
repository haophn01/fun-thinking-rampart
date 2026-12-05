import { cleanup, configure, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const AT = '2026-12-04T10:00:00.000Z';
const BY = { id: 'u-1', displayName: 'Ada Admin' };
const HASH = 'd'.repeat(64);

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function item(id: string, title: string, over: Record<string, unknown> = {}) {
  return {
    id,
    title,
    description: null,
    containsCui: false,
    objectiveIds: [],
    versions: [],
    createdAt: AT,
    createdBy: BY,
    updatedAt: AT,
    ...over,
  };
}

const cuiFile = {
  kind: 'file',
  version: 1,
  fileName: 'keys.pdf',
  size: 5,
  sha256: HASH,
  createdAt: AT,
  createdBy: BY,
};

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** `setting` answers GET /api/ops/cui-files; a number is that status as a failure. */
function fakeApi(
  items: unknown[],
  setting: { on: boolean } | number,
  write: (call: Call) => Response = () => json(500),
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (input === '/api/session')
        return Promise.resolve(json(200, { setupRequired: false, user: ADMIN, csrfToken: 'tok' }));
      if (input === '/api/health') return Promise.resolve(json(200, { status: 'ok', db: 'ok' }));
      if (input === '/api/ops/wizard')
        return Promise.resolve(json(200, { required: false, steps: [], finishedAt: null }));
      if (input === '/api/ops/status')
        return Promise.resolve(json(200, { answer: { kind: 'ok' }, checks: [], details: [] }));
      if (input === '/api/ops/cui-files')
        return Promise.resolve(
          typeof setting === 'number'
            ? json(setting, { error: { code: 'internal', message: 'x', requestId: 'r' } })
            : json(200, { available: true, on: setting.on, changedAt: setting.on ? AT : null }),
        );
      if (input === '/api/evidence' && method === 'GET')
        return Promise.resolve(json(200, { items }));
      const call = {
        method,
        path: input,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
      };
      calls.push(call);
      return Promise.resolve(write(call));
    }),
  );
  return calls;
}

async function openDetails(title: string) {
  render(
    <MemoryRouter initialEntries={['/evidence']}>
      <AuthedApp />
    </MemoryRouter>,
  );
  const user = userEvent.setup({ applyAccept: false });
  await user.click(await screen.findByRole('button', { name: `Details for ${title}` }));
  return { user, detail: screen.getByRole('region', { name: `Details for ${title}` }) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CUI items and files', () => {
  it('a CUI item takes files only when they are turned on', async () => {
    // Off: references only, in plain words, and no way to add a file.
    fakeApi([item('e-1', 'Key inventory', { containsCui: true })], { on: false });
    let { detail } = await openDetails('Key inventory');
    expect(within(detail).queryByLabelText('Add file')).toBeNull();
    expect(within(detail).getByText(/CUI files are off/)).toBeVisible();
    expect(within(detail).getByRole('button', { name: 'Record where it lives' })).toBeVisible();
    cleanup();
    vi.unstubAllGlobals();

    // A failed setting read means off.
    fakeApi([item('e-1', 'Key inventory', { containsCui: true })], 500);
    ({ detail } = await openDetails('Key inventory'));
    expect(within(detail).queryByLabelText('Add file')).toBeNull();
    expect(within(detail).getByRole('button', { name: 'Record where it lives' })).toBeVisible();
  });

  it('on, a CUI item offers Add file and still records references', async () => {
    const calls = fakeApi([item('e-1', 'Key inventory', { containsCui: true })], { on: true }, () =>
      json(201, {
        item: item('e-1', 'Key inventory', { containsCui: true, versions: [cuiFile] }),
      }),
    );
    const { user, detail } = await openDetails('Key inventory');
    expect(within(detail).getByRole('button', { name: 'Record where it lives' })).toBeVisible();
    await user.upload(within(detail).getByLabelText('Add file'), new File(['hello'], 'keys.pdf'));
    await within(detail).findByText('Version 1');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.path).toBe('/api/evidence/e-1/versions');
  });

  it('a 409 reads in plain words, and the code is never shown', async () => {
    const message =
      'This item contains CUI, and CUI files are off, so it takes no new file. Record where the file lives instead, or an admin can turn CUI files on.';
    fakeApi([item('e-1', 'Key inventory', { containsCui: true })], { on: true }, () =>
      json(409, { error: { code: 'cui_file_refused', message, requestId: 'r' } }),
    );
    const { user, detail } = await openDetails('Key inventory');
    await user.upload(within(detail).getByLabelText('Add file'), new File(['hello'], 'keys.pdf'));
    expect(await within(detail).findByText(message)).toBeVisible();
    expect(document.body.textContent).not.toContain('cui_file_refused');
  });

  it('a CUI file version downloads like any file, even with the option off', async () => {
    fakeApi([item('e-1', 'Key inventory', { containsCui: true, versions: [cuiFile] })], {
      on: false,
    });
    const { detail } = await openDetails('Key inventory');
    expect(within(detail).getByRole('link', { name: 'Download version 1' })).toHaveAttribute(
      'href',
      '/api/evidence/e-1/versions/1/file',
    );
    // The file's name and SHA-256 show, as for any file.
    expect(within(detail).getAllByText('keys.pdf').length).toBeGreaterThan(0);
    expect(within(detail).getAllByText(HASH).length).toBeGreaterThan(0);
    // The words beside a kept file never say the item holds none: off stops new files only.
    expect(within(detail).getByText(/CUI files are off, so it takes no new file\./)).toBeVisible();
    expect(detail.textContent).not.toMatch(/holds no file/);
  });

  it('the new item form says what a CUI item holds, by the setting', async () => {
    fakeApi([], { on: false });
    render(
      <MemoryRouter initialEntries={['/evidence']}>
        <AuthedApp />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/CUI files are off, so a CUI item holds no file/)).toBeVisible();
  });

  it('with the option on, the new item form says a CUI item can hold files', async () => {
    fakeApi([], { on: true });
    render(
      <MemoryRouter initialEntries={['/evidence']}>
        <AuthedApp />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/CUI files are on, so a CUI item can hold files/)).toBeVisible();
  });
});
