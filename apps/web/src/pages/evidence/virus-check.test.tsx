import {
  BLOCKED_TEXT,
  NOT_CHECKED_TEXT,
  SCAN_STAMPS,
  THREAT_REFUSED_TEXT,
  UNCHECKED_REFUSED_TEXT,
} from '@rampart/api/contract';
import { configure, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';

// The Evidence page's upload tracker and version marks (sprint scan, W1).

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const AT = '2026-12-12T10:00:00.000Z';
const BY = { id: 'u-1', displayName: 'Ada Admin' };
const IN_FLIGHT = 'Uploading, then checking with your antivirus…';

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

const fileVersion = (version: number, fileName: string, scan: Scan) => ({
  kind: 'file',
  version,
  fileName,
  size: 5,
  sha256: String(version).repeat(64),
  createdAt: AT,
  createdBy: BY,
  scan,
});

function item(versions: unknown[], over: Record<string, unknown> = {}) {
  return {
    id: 'e-1',
    title: 'Firewall config',
    description: null,
    containsCui: false,
    objectiveIds: [],
    versions,
    createdAt: AT,
    createdBy: BY,
    updatedAt: AT,
    ...over,
  };
}

/** The api at the network boundary; `upload` answers the version POST, held until it resolves. */
function fakeApi(items: unknown[], upload: () => Response | Promise<Response>) {
  const sent: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (input === '/api/session')
        return Promise.resolve(json(200, { setupRequired: false, user: ADMIN, csrfToken: 'tok' }));
      if (input === '/api/health') return Promise.resolve(json(200, { status: 'ok', db: 'ok' }));
      if (input === '/api/ops/wizard')
        return Promise.resolve(json(200, { required: false, steps: [], finishedAt: null }));
      if (input === '/api/ops/cui-files')
        return Promise.resolve(json(200, { available: true, on: false, changedAt: null }));
      if (input === '/api/ops/status')
        return Promise.resolve(json(200, { answer: { kind: 'ok' }, checks: [], details: [] }));
      if (input === '/api/evidence' && method === 'GET')
        return Promise.resolve(json(200, { items }));
      sent.push(`${method} ${input}`);
      if (method === 'POST' && input === '/api/evidence/e-1/versions')
        return Promise.resolve(upload());
      return Promise.resolve(json(404, { error: { code: 'not_found', message: 'nf' } }));
    }),
  );
  return sent;
}

async function openDetails() {
  render(
    <MemoryRouter initialEntries={['/evidence']}>
      <AuthedApp />
    </MemoryRouter>,
  );
  const user = userEvent.setup({ applyAccept: false });
  await user.click(await screen.findByRole('button', { name: 'Details for Firewall config' }));
  const detail = screen.getByRole('region', { name: 'Details for Firewall config' });
  const choose = (name: string) =>
    user.upload(within(detail).getByLabelText('Upload a file'), new File(['hello'], name));
  return { detail, choose };
}

function steps(scope: HTMLElement): string[] {
  return within(within(scope).getByRole('list', { name: 'Upload steps' }))
    .getAllByRole('listitem')
    .map((step) => step.dataset.state ?? '?');
}

const versionNumbers = (detail: HTMLElement) =>
  within(detail)
    .getAllByText(/^Version \d+$/)
    .map((node) => node.textContent);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the evidence upload tracker', () => {
  it('in flight shows Upload on, then a 422 threat shows the refusal and keeps the versions', async () => {
    const before = [fileVersion(1, 'fw-v1.pdf', CLEAN)];
    let answer: (response: Response) => void = () => undefined;
    const sent = fakeApi([item(before)], () => new Promise<Response>((r) => (answer = r)));
    const { detail, choose } = await openDetails();

    await choose('invoice.pdf');
    expect(await within(detail).findByText(IN_FLIGHT)).toBeInTheDocument();
    expect(steps(detail)).toEqual(['on', 'empty', 'empty']);
    expect(within(detail).getByLabelText('Upload a file')).toBeDisabled();

    answer(
      json(422, {
        error: {
          code: 'upload_threat_found',
          message: 'Your antivirus found a threat.',
          requestId: 'r-1',
          details: { threat: 'Malware found', sha256: 'f'.repeat(64) },
        },
      }),
    );
    expect(await within(detail).findByText(THREAT_REFUSED_TEXT('invoice.pdf'))).toBeVisible();
    expect(steps(detail)).toEqual(['on', 'bad', 'empty']);
    expect(
      within(detail).getByRole('img', { name: `Stamp: ${SCAN_STAMPS.threat}` }),
    ).toBeInTheDocument();
    // Nothing was saved: the list is as it was, and no generic error doubles the message.
    expect(versionNumbers(detail)).toEqual(['Version 1']);
    expect(within(detail).getByLabelText('Upload a file')).not.toHaveAttribute('aria-invalid');
    expect(within(detail).getByLabelText('Upload a file')).toBeEnabled();
    expect(sent).toEqual(['POST /api/evidence/e-1/versions']);
  });

  it('a clean answer adds the version and stamps SCANNED · CLEAN with the antivirus', async () => {
    const v1 = fileVersion(1, 'fw-v1.pdf', CLEAN);
    fakeApi([item([v1])], () =>
      json(201, { item: item([fileVersion(2, 'fw-v2.pdf', CLEAN), v1]) }),
    );
    const { detail, choose } = await openDetails();
    await choose('fw-v2.pdf');
    expect(
      await within(detail).findByRole('img', { name: `Stamp: ${SCAN_STAMPS.clean}` }),
    ).toBeInTheDocument();
    expect(within(detail).getByText('Checked by Norton Antivirus just now.')).toBeVisible();
    expect(steps(detail)).toEqual(['on', 'on', 'on']);
    expect(versionNumbers(detail)).toEqual(['Version 2', 'Version 1']);
  });

  it('a save with no antivirus answer stamps NOT CHECKED', async () => {
    fakeApi([item([])], () => json(201, { item: item([fileVersion(1, 'a.pdf', NONE)]) }));
    const { detail, choose } = await openDetails();
    await choose('a.pdf');
    expect(await within(detail).findByText(NOT_CHECKED_TEXT)).toBeVisible();
    expect(steps(detail)).toEqual(['on', 'skipped', 'on']);
  });

  it('a 409 upload_not_checked shows why nothing was saved', async () => {
    fakeApi([item([])], () =>
      json(409, { error: { code: 'upload_not_checked', message: 'm', requestId: 'r' } }),
    );
    const { detail, choose } = await openDetails();
    await choose('a.pdf');
    expect(await within(detail).findByText(UNCHECKED_REFUSED_TEXT)).toBeVisible();
    expect(steps(detail)).toEqual(['on', 'bad', 'empty']);
    expect(within(detail).getByText('Nothing recorded yet.')).toBeVisible();
  });

  it("another error shows today's message and no tracker steps", async () => {
    const message = 'This file expands to more than 100 times its size.';
    fakeApi([item([])], () =>
      json(415, { error: { code: 'file_refused', message, requestId: 'r' } }),
    );
    const { detail, choose } = await openDetails();
    await choose('notes.docx');
    expect(await within(detail).findByText(message)).toBeVisible();
    expect(within(detail).queryByRole('list', { name: 'Upload steps' })).toBeNull();
    expect(within(detail).queryByText(IN_FLIGHT)).toBeNull();
  });

  it('a new choice starts the tracker over', async () => {
    let calls = 0;
    fakeApi([item([])], () => {
      calls += 1;
      return calls === 1
        ? json(422, {
            error: {
              code: 'upload_threat_found',
              message: 'm',
              requestId: 'r',
              details: { threat: 'Malware found', sha256: 'f'.repeat(64) },
            },
          })
        : json(201, { item: item([fileVersion(1, 'b.pdf', CLEAN)]) });
    });
    const { detail, choose } = await openDetails();
    await choose('a.pdf');
    expect(await within(detail).findByText(THREAT_REFUSED_TEXT('a.pdf'))).toBeVisible();
    await choose('b.pdf');
    expect(
      await within(detail).findByRole('img', { name: `Stamp: ${SCAN_STAMPS.clean}` }),
    ).toBeInTheDocument();
    expect(within(detail).queryByText(THREAT_REFUSED_TEXT('a.pdf'))).toBeNull();
  });
});

describe('evidence versions show their virus check', () => {
  it('NOT CHECKED on an unchecked version, BLOCKED and no Download on a threat, nothing on clean', async () => {
    fakeApi(
      [
        item([
          fileVersion(3, 'c.pdf', THREAT),
          fileVersion(2, 'b.pdf', NONE),
          fileVersion(1, 'a.pdf', CLEAN),
        ]),
      ],
      () => json(500),
    );
    const { detail } = await openDetails();
    const rows = within(within(detail).getByRole('list', { name: 'Versions' })).getAllByRole(
      'listitem',
    );
    const [blocked, unchecked, clean] = rows as [HTMLElement, HTMLElement, HTMLElement];

    expect(
      within(blocked).getByRole('img', { name: `Stamp: ${SCAN_STAMPS.blocked}` }),
    ).toBeInTheDocument();
    expect(within(blocked).getByText(BLOCKED_TEXT)).toBeVisible();
    expect(within(blocked).queryByRole('link', { name: /Download/ })).toBeNull();

    expect(
      within(unchecked).getByRole('img', { name: `Stamp: ${SCAN_STAMPS.not_checked}` }),
    ).toBeInTheDocument();
    expect(within(unchecked).getByRole('link', { name: 'Download version 2' })).toBeVisible();

    expect(within(clean).queryByRole('img', { name: /Stamp/ })).toBeNull();
    expect(within(clean).getByRole('link', { name: 'Download version 1' })).toBeVisible();
  });

  it('a CUI reference shows no mark', async () => {
    fakeApi(
      [
        item(
          [
            {
              kind: 'reference',
              version: 1,
              location: 'SharePoint › CUI › fw.pdf',
              note: null,
              createdAt: AT,
              createdBy: BY,
            },
          ],
          { containsCui: true },
        ),
      ],
      () => json(500),
    );
    const { detail } = await openDetails();
    expect(within(detail).queryByRole('img', { name: /Stamp/ })).toBeNull();
  });
});
