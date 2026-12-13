import { describe, expect, it } from 'vitest';
import {
  AMSI_APP_NAME,
  AMSI_INITIALIZE,
  AMSI_SCAN_BUFFER,
  amsiDllPath,
  loadAmsi,
  type KoffiFunctionLike,
  type KoffiLike,
} from './amsi';
import { createScanner } from './scan';
import { eicarBytes } from './testing/eicar';
import { samplePdf, zipOf } from './testing/samples';

const ENV = { SystemRoot: 'C:\\Windows' };
const text = (value: string) => new TextEncoder().encode(value);

type Callback = (error: unknown, result: unknown) => void;

/** A koffi stand-in over a pretend amsi.dll: it records what was opened and every call. */
function fakeKoffi(dll: {
  initialize?: (appName: unknown, context: unknown[]) => number;
  scan?: (args: unknown[]) => number | Error;
}) {
  const seen = { opened: [] as string[], defined: [] as string[], calls: [] as unknown[][] };
  const fn = (definition: string): KoffiFunctionLike => ({
    async: (...args: unknown[]) => {
      const callback = args.pop() as Callback;
      seen.calls.push([definition, ...args]);
      // As koffi does: the answer comes later, from another thread.
      setImmediate(() => {
        if (definition === AMSI_INITIALIZE) {
          const context = args[1] as unknown[];
          callback(null, (dll.initialize ?? (() => 0))(args[0], context));
          return;
        }
        const answer = (dll.scan ?? (() => 0))(args);
        if (answer instanceof Error) callback(answer, undefined);
        else callback(null, answer);
      });
    },
  });
  const koffi: KoffiLike = {
    load(path) {
      seen.opened.push(path);
      return {
        func(definition) {
          seen.defined.push(definition);
          return fn(definition);
        },
      };
    },
  };
  return { koffi, seen };
}

describe('the AMSI binding', () => {
  it('opens amsi.dll from System32 and initializes once, as Rampart', async () => {
    const { koffi, seen } = fakeKoffi({
      initialize: (_name, context) => {
        context[0] = 'the-context';
        return 0;
      },
    });
    await loadAmsi({
      env: { systemroot: 'D:\\Win dows' },
      importKoffi: () => Promise.resolve(koffi),
    });
    expect(seen.opened).toEqual(['D:\\Win dows\\System32\\amsi.dll']);
    expect(seen.defined).toEqual([AMSI_INITIALIZE, AMSI_SCAN_BUFFER]);
    expect(seen.calls).toHaveLength(1);
    expect(seen.calls[0]?.slice(0, 2)).toEqual([AMSI_INITIALIZE, AMSI_APP_NAME]);
    expect(AMSI_APP_NAME).toBe('Rampart');
  });

  it('a failing AmsiInitialize rejects, naming its HRESULT in hex', async () => {
    const { koffi } = fakeKoffi({ initialize: () => -2147024891 });
    await expect(loadAmsi({ env: ENV, importKoffi: () => Promise.resolve(koffi) })).rejects.toThrow(
      'AmsiInitialize answered 0x80070005',
    );
  });

  it('a SystemRoot that is not a plain Windows folder is refused before koffi loads', async () => {
    let imported = 0;
    const importKoffi = () => {
      imported += 1;
      return Promise.resolve(fakeKoffi({}).koffi);
    };
    for (const env of [
      {},
      { SystemRoot: 'Windows' },
      { SystemRoot: 'C:\\Win%x%' },
      { SystemRoot: '\\\\server\\share' },
    ]) {
      await expect(loadAmsi({ env, importKoffi })).rejects.toThrow(
        'SystemRoot is not set to a plain Windows folder',
      );
    }
    expect(imported).toBe(0);
    expect(amsiDllPath({ SYSTEMROOT: 'C:\\WINDOWS' })).toBe('C:\\WINDOWS\\System32\\amsi.dll');
  });

  it('a scan passes the context, the bytes, their length, the name and no session', async () => {
    const { koffi, seen } = fakeKoffi({
      initialize: (_name, context) => {
        context[0] = 'the-context';
        return 0;
      },
      scan: (args) => {
        (args[5] as number[])[0] = 32768;
        return 0;
      },
    });
    const amsi = await loadAmsi({ env: ENV, importKoffi: () => Promise.resolve(koffi) });
    const bytes = text('some bytes');
    expect(await amsi.scanBuffer(bytes, 'Rampart upload: a.txt')).toEqual({ hr: 0, result: 32768 });
    const call = seen.calls[1] ?? [];
    expect(call.slice(0, 6)).toEqual([
      AMSI_SCAN_BUFFER,
      'the-context',
      bytes,
      10,
      'Rampart upload: a.txt',
      null,
    ]);
    expect(call[2]).toBe(bytes);
  });

  it('a failing scan gives its HRESULT; a result AMSI never wrote is -1, never clean', async () => {
    const { koffi } = fakeKoffi({ scan: () => -2147024809 });
    const amsi = await loadAmsi({ env: ENV, importKoffi: () => Promise.resolve(koffi) });
    expect(await amsi.scanBuffer(new Uint8Array(0), 'x')).toEqual({ hr: -2147024809, result: -1 });
  });

  it('an error from koffi rejects the call', async () => {
    const { koffi } = fakeKoffi({ scan: () => new Error('Unexpected Uint8Array value') });
    const amsi = await loadAmsi({ env: ENV, importKoffi: () => Promise.resolve(koffi) });
    await expect(amsi.scanBuffer(text('a'), 'x')).rejects.toThrow('Unexpected Uint8Array value');
  });
});

// The real AMSI runs only on Windows CI, in the verify job's own step after `pnpm verify`, which
// turns Windows Security on first and sets RAMPART_REAL_AMSI (Windows Security left on for the
// whole run slowed the runner until GitHub lost it). Never on a developer's PC, where the EICAR
// string would reach their own antivirus.
const REAL =
  process.platform === 'win32' &&
  process.env.CI === 'true' &&
  process.env.RAMPART_REAL_AMSI === '1';

describe.runIf(REAL)('the real antivirus answers through AMSI', () => {
  it('threat for EICAR built at run time, clean for a plain buffer', async () => {
    const scanner = createScanner();
    expect(
      await scanner.scan(text('Rampart: a plain buffer, nothing in it.'), 'plain.txt'),
    ).toEqual({
      kind: 'clean',
    });
    const eicar = await scanner.scan(eicarBytes(), 'eicar.com');
    expect(eicar.kind, JSON.stringify(eicar)).toBe('threat');
  });

  it('EICAR inside a PDF and a zip is logged as whatever it answers', async () => {
    const scanner = createScanner();
    const pdf = samplePdf();
    const inPdf = new Uint8Array([
      ...pdf.slice(0, 9),
      ...eicarBytes(),
      ...text('\n'),
      ...pdf.slice(9),
    ]);
    const inZip = zipOf([{ name: 'eicar.com', data: eicarBytes(), method: 'store' }]);
    for (const [name, bytes] of [
      ['eicar-in.pdf', inPdf],
      ['eicar-in.zip', inZip],
    ] as const) {
      const result = await scanner.scan(bytes, name);
      // What the antivirus does with a file AMSI wasn't built for is recorded, not required.
      console.log(`AMSI on ${name}: ${JSON.stringify(result)}`);
      expect(['clean', 'threat', 'unavailable']).toContain(result.kind);
    }
  });
});
