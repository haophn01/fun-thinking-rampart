// AMSI through koffi: the only file that imports koffi, and only when `loadAmsi` runs (the first
// scan on Windows, from scan.ts), so importing the api never loads it. amsi.dll comes from
// System32 by absolute path. Every call goes through koffi's async form, off the main thread.
//
//   HRESULT AmsiInitialize(LPCWSTR appName, HAMSICONTEXT *amsiContext);
//   HRESULT AmsiScanBuffer(HAMSICONTEXT amsiContext, PVOID buffer, ULONG length,
//                          LPCWSTR contentName, HAMSISESSION amsiSession, AMSI_RESULT *result);
//
// The context lives as long as the process: AmsiUninitialize is never called.
import { win32 } from 'node:path';
import { hresultHex, type AmsiBinding } from './scan';

/** The app name AMSI records for each scan. */
export const AMSI_APP_NAME = 'Rampart';

/** The two prototypes, in koffi's C-like syntax (HRESULT and AMSI_RESULT are 32-bit). */
export const AMSI_INITIALIZE =
  'long __stdcall AmsiInitialize(const char16_t *appName, _Out_ void **amsiContext)';
export const AMSI_SCAN_BUFFER =
  'long __stdcall AmsiScanBuffer(void *amsiContext, const void *buffer, uint32_t length, ' +
  'const char16_t *contentName, void *amsiSession, _Out_ int *result)';

/** The part of a koffi function this file uses: its async form, with a Node-style callback. */
export interface KoffiFunctionLike {
  async: (...args: unknown[]) => void;
}

/** The part of koffi this file uses. */
export interface KoffiLike {
  load(path: string): { func(definition: string): KoffiFunctionLike };
}

export interface AmsiLoadOptions {
  /** Where `SystemRoot` is read. Default `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Default: `import('koffi')`. Tests pass a stand-in. */
  importKoffi?: () => Promise<KoffiLike>;
}

/** A plain absolute folder on a lettered drive, with nothing a path could read as syntax. */
const SYSTEM_ROOT = /^[A-Za-z]:\\[^\\/:*?"<>|%&^\r\n]+(?:\\[^\\/:*?"<>|%&^\r\n]+)*$/;

/** `<SystemRoot>\System32\amsi.dll`; throws unless `SystemRoot` is a plain Windows folder. */
export function amsiDllPath(env: NodeJS.ProcessEnv): string {
  const systemRoot = Object.entries(env).find(([name]) => name.toLowerCase() === 'systemroot')?.[1];
  if (systemRoot === undefined || !SYSTEM_ROOT.test(systemRoot)) {
    throw new Error('SystemRoot is not set to a plain Windows folder');
  }
  return win32.join(systemRoot, 'System32', 'amsi.dll');
}

async function defaultKoffi(): Promise<KoffiLike> {
  const koffi = await import('koffi');
  return koffi.default;
}

/** Calls `fn` through koffi's async form. */
function callAsync(fn: KoffiFunctionLike, ...args: unknown[]): Promise<number> {
  return new Promise((resolve, reject) => {
    fn.async(...args, (error: unknown, hr: unknown) => {
      if (error instanceof Error) reject(error);
      else if (error !== null && error !== undefined) reject(new Error('koffi failed the call'));
      else resolve(Number(hr));
    });
  });
}

/**
 * Loads koffi and amsi.dll and runs AmsiInitialize("Rampart"). Rejects, naming why, when any of
 * them fails (a failing HRESULT in hex).
 */
export async function loadAmsi(options: AmsiLoadOptions = {}): Promise<AmsiBinding> {
  const dll = amsiDllPath(options.env ?? process.env);
  const koffi = await (options.importKoffi ?? defaultKoffi)();
  const lib = koffi.load(dll);
  const initialize = lib.func(AMSI_INITIALIZE);
  const scanBuffer = lib.func(AMSI_SCAN_BUFFER);
  const context: unknown[] = [null];
  const hr = await callAsync(initialize, AMSI_APP_NAME, context);
  if ((hr | 0) < 0) throw new Error(`AmsiInitialize answered ${hresultHex(hr)}`);
  const amsiContext = context[0];
  return {
    async scanBuffer(bytes, contentName) {
      // -1 until AMSI writes it: an unwritten result never reads as clean (0).
      const result = [-1];
      // `bytes` stays referenced here until the call returns.
      const answer = await callAsync(
        scanBuffer,
        amsiContext,
        bytes,
        bytes.length,
        contentName,
        null,
        result,
      );
      return { hr: answer, result: result[0] ?? -1 };
    },
  };
}
