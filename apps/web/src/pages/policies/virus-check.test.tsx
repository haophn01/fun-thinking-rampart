import {
  BLOCKED_TEXT,
  SCAN_STAMPS,
  THREAT_REFUSED_TEXT,
  UNCHECKED_REFUSED_TEXT,
} from '@rampart/api/contract';
import { configure, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';

// The Policies page's upload tracker and version marks (sprint scan, W1).

// A full run is slow: each wait gets 5 s, well inside the test's own limit.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const AT = '2026-12-12T10:00:00.000Z';
const ME = { id: 'u-1', displayName: 'Ada Admin' };
type Scan = {
  state: string;
  antivirus: string | null;
  threat: string | null;
  checkedAt: string | null;
};
const CLEAN: Scan = { state: 'clean', antivirus: 'Norton Antivirus', threat: null, checkedAt: AT };
const NONE: Scan = { state: 'not_checked', antivirus: null, threat: null, checkedAt: null };
const THREAT: Scan = { state: 'threat', antivirus: null, threat: 'Malware found', checkedAt: AT };

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

const version = (n: number, fileName: string, scan: Scan) => ({
  version: n,
  fileName,
  size: 2048,
  sha256: String(n).repeat(64),
  createdAt: AT,
  createdBy: ME,
  scan,
});

const policy = (versions: unknown[]) => ({
  id: 'p-1',
  title: 'Access control policy',
  description: null,
  requirementIds: [],
  versions,
  createdAt: AT,
  createdBy: ME,
  updatedAt: AT,
});

function policiesApi(initial: unknown, upload: () => Response | Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (input === '/api/session')
        return Promise.resolve(
          json(200, {
            setupRequired: false,
            user: { ...ME, email: 'ada@example.com', role: 'admin' },
            csrfToken: 'csrf-1',
          }),
        );
      if (input === '/api/health') return Promise.resolve(json(200, { status: 'ok', db: 'ok' }));
      if (input === '/api/ops/wizard')
        return Promise.resolve(json(200, { required: false, steps: [], finishedAt: null }));
      if (input === '/api/policies' && method === 'GET')
        return Promise.resolve(json(200, { items: [initial] }));
      if (input === '/api/policies/p-1/versions' && method === 'POST')
        return Promise.resolve(upload());
      return Promise.resolve(json(404, { error: { code: 'not_found', message: 'nf' } }));
    }),
  );
}

async function renderPolicy() {
  render(
    <MemoryRouter initialEntries={['/policies']}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Policies' });
  const row = await screen.findByRole('listitem', { name: 'Access control policy' });
  const user = userEvent.setup({ applyAccept: false });
  const choose = (name: string) =>
    user.upload(within(row).getByLabelText('Upload a new version'), new File(['hello'], name));
  return { row, choose };
}

function steps(scope: HTMLElement): string[] {
  return within(within(scope).getByRole('list', { name: 'Upload steps' }))
    .getAllByRole('listitem')
    .map((step) => step.dataset.state ?? '?');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the policy upload tracker', () => {
  it('in flight only Upload is on; a clean answer shows the SCANNED · CLEAN stamp naming the antivirus', async () => {
    const v1 = version(1, 'ac.docx', CLEAN);
    let answer: (response: Response) => void = () => undefined;
    policiesApi(policy([v1]), () => new Promise<Response>((resolve) => (answer = resolve)));
    const { row, choose } = await renderPolicy();
    await choose('ac-v2.pdf');
    expect(
      await within(row).findByText('Uploading, then checking with your antivirus…'),
    ).toBeVisible();
    expect(steps(row)).toEqual(['on', 'empty', 'empty']);
    answer(json(201, { item: policy([version(2, 'ac-v2.pdf', CLEAN), v1]) }));
    expect(
      await within(row).findByRole('img', { name: `Stamp: ${SCAN_STAMPS.clean}` }),
    ).toBeInTheDocument();
    expect(within(row).getByText(/^Checked by Norton Antivirus on .+\.$/)).toBeVisible();
    expect(steps(row)).toEqual(['on', 'on', 'on']);
    // The tracker's answer is urgent, but the new version eases into the list in a transition,
    // which React may commit later (under load, after the stamp): wait for it.
    expect(
      await within(row).findByRole('link', { name: 'Download version 2, ac-v2.pdf' }),
    ).toBeVisible();
  });

  it('a threat shows the refusal in the tracker, not a second alert, and adds no version', async () => {
    policiesApi(policy([]), () =>
      json(422, {
        error: {
          code: 'upload_threat_found',
          message: 'Your antivirus found a threat.',
          requestId: 'r',
          details: { threat: 'Malware found', sha256: 'f'.repeat(64) },
        },
      }),
    );
    const { row, choose } = await renderPolicy();
    await choose('evil.pdf');
    expect(await within(row).findByText(THREAT_REFUSED_TEXT('evil.pdf'))).toBeVisible();
    expect(steps(row)).toEqual(['on', 'bad', 'empty']);
    expect(within(row).queryByRole('alert')).toBeNull();
    expect(within(row).getByText('No file uploaded yet.')).toBeVisible();
  });

  it('an unchecked refusal shows its words; another error keeps its alert', async () => {
    let n = 0;
    policiesApi(policy([]), () => {
      n += 1;
      return n === 1
        ? json(409, { error: { code: 'upload_not_checked', message: 'm', requestId: 'r' } })
        : json(415, {
            error: { code: 'file_refused', message: 'Not a real PDF.', requestId: 'r' },
          });
    });
    const { row, choose } = await renderPolicy();
    await choose('a.pdf');
    expect(await within(row).findByText(UNCHECKED_REFUSED_TEXT)).toBeVisible();
    await choose('b.pdf');
    expect(await within(row).findByRole('alert')).toHaveTextContent('Not a real PDF.');
    expect(within(row).queryByRole('list', { name: 'Upload steps' })).toBeNull();
    expect(within(row).queryByText(UNCHECKED_REFUSED_TEXT)).toBeNull();
  });
});

describe('versions show their virus check', () => {
  it('a not_checked version shows NOT CHECKED, and a threat version shows BLOCKED with no Download link', async () => {
    policiesApi(
      policy([version(3, 'c.pdf', THREAT), version(2, 'b.pdf', NONE), version(1, 'a.pdf', CLEAN)]),
      () => json(500),
    );
    const { row } = await renderPolicy();
    const [blocked, unchecked, clean] = within(
      within(row).getByRole('list', { name: 'Versions' }),
    ).getAllByRole('listitem') as [HTMLElement, HTMLElement, HTMLElement];

    expect(
      within(blocked).getByRole('img', { name: `Stamp: ${SCAN_STAMPS.blocked}` }),
    ).toBeInTheDocument();
    expect(within(blocked).getByText(BLOCKED_TEXT)).toBeVisible();
    expect(within(blocked).queryByRole('link')).toBeNull();

    expect(
      within(unchecked).getByRole('img', { name: `Stamp: ${SCAN_STAMPS.not_checked}` }),
    ).toBeInTheDocument();
    expect(
      within(unchecked).getByRole('link', { name: 'Download version 2, b.pdf' }),
    ).toBeVisible();

    expect(within(clean).queryByRole('img', { name: /Stamp/ })).toBeNull();
    expect(within(clean).getByRole('link', { name: 'Download version 1, a.pdf' })).toBeVisible();
  });
});
