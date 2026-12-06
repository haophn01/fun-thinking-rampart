import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { startTool } from './pg-tools';

// A tool's stdout is read only when the backup file reaches its entry, which can be after the
// tool has exited: a small pg_dump finishes first. Node throws away a child's unread output when
// it exits, so `startTool` has to hold it from the start. The tools here are Node itself.

/** Bigger than every buffer between the child and its reader, so the child waits on a reader. */
const LARGE = 4 * 1024 * 1024;

function writes(bytes: number, then = '') {
  return startTool(
    process.execPath,
    ['-e', `process.stdout.write(Buffer.alloc(${String(bytes)}, 0x61), () => {${then}})`],
    { env: process.env, stdin: false },
  );
}

/** A tool that writes for as long as it runs. */
function writesForever() {
  return startTool(
    process.execPath,
    [
      '-e',
      'const b = Buffer.alloc(65536, 0x61); const go = () => process.stdout.write(b, go); go()',
    ],
    { env: process.env, stdin: false },
  );
}

async function readAll(source: AsyncIterable<unknown>): Promise<number> {
  let total = 0;
  for await (const part of source) total += (part as Buffer).length;
  return total;
}

/** `promise`, or a failure naming `what` after 15 s: a run that never closes fails, not hangs. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      fail(new Error(`${what} never came`));
    }, 15_000);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

describe('startTool', () => {
  it('keeps the output of a tool that exits before anything reads it', async () => {
    const run = writes(5000);
    await once(run.child, 'exit');
    await delay(200);
    expect(await readAll(run.stdout)).toBe(5000);
    expect((await within(run.exited, 'the exit')).code).toBe(0);
  });

  it('keeps an empty output as empty', async () => {
    const run = writes(0);
    await once(run.child, 'exit');
    await delay(200);
    expect(await readAll(run.stdout)).toBe(0);
    expect((await within(run.exited, 'the exit')).code).toBe(0);
  });

  it('passes on output larger than every buffer, read once it has started', async () => {
    const run = writes(LARGE);
    await delay(200);
    expect(await within(readAll(run.stdout), 'the end of the output')).toBe(LARGE);
    expect((await within(run.exited, 'the exit')).code).toBe(0);
  });

  it('closes after a kill when nothing ever read its output', async () => {
    const run = writesForever();
    await delay(300);
    run.stdout.destroy();
    run.child.kill();
    expect((await within(run.exited, 'the exit')).code).toBeNull();
  });

  it('closes when the output of a tool that has exited is dropped unread', async () => {
    const run = writes(60_000);
    await within(once(run.child, 'exit'), 'the exit');
    await delay(200);
    run.stdout.destroy();
    expect((await within(run.exited, 'the close')).code).toBe(0);
  });

  it('closes after a kill when its reader gave up part way', async () => {
    const run = writesForever();
    for await (const part of run.stdout) {
      expect((part as Buffer).length).toBeGreaterThan(0);
      break;
    }
    run.child.kill();
    expect((await within(run.exited, 'the exit')).code).toBeNull();
  });

  it('closes when its output is dropped as it comes', async () => {
    const run = writes(LARGE);
    run.stdout.resume();
    expect((await within(run.exited, 'the exit')).code).toBe(0);
  });

  it('closes when its signal stops it', async () => {
    const stop = new AbortController();
    const run = startTool(
      process.execPath,
      [
        '-e',
        'const b = Buffer.alloc(65536, 0x61); const go = () => process.stdout.write(b, go); go()',
      ],
      { env: process.env, stdin: false, signal: stop.signal },
    );
    run.stdout.resume();
    await delay(300);
    stop.abort();
    expect((await within(run.exited, 'the exit')).code).toBeNull();
  });
});
