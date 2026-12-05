import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger';
import { MIN_SECRET_LENGTH, REDACTED, redactSecrets, rememberSecret } from './secret-values';

/** The app's logger at `trace`, each line as written (text) and parsed. */
function captured() {
  const text: string[] = [];
  const log = createLogger('trace', {
    write(line: string) {
      text.push(line);
    },
  });
  const parsed = () => text.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { log, text, parsed };
}

// Each test remembers values of its own: what is remembered stays for the process, as it does in
// the app, so no two tests share one.
describe('the log guard', () => {
  it('a known secret never reaches a log line', () => {
    const secret = 'g1-known-secret-4417-msg-field-err'; // gitleaks:allow (made up for the test)
    // A url keeps it percent-encoded, and JSON escapes a quote or a backslash.
    const inUrl = 'g1 url secret/4417+&=?'; // gitleaks:allow (made up for the test)
    const quoted = 'g1 "quoted" \\ secret 4417'; // gitleaks:allow (made up for the test)
    for (const value of [secret, inUrl, quoted]) rememberSecret(value);

    const { log, text, parsed } = captured();
    log.info(`signing in with ${secret} twice: ${secret}`);
    log.info({ outer: { inner: { deep: `x${secret}y`, list: [secret] } } }, 'nested');
    log.error({ err: new Error(`could not open with ${secret}`) }, 'error');
    log.error(new Error(`thrown with ${quoted}`));
    log.info(
      {
        req: {
          method: 'GET',
          url: `/api/ops/restore?place=${encodeURIComponent(inUrl)}`,
          headers: {},
          ip: '127.0.0.1',
        },
      },
      'incoming request',
    );
    log.info({ note: quoted }, 'quoted');

    expect(text).toHaveLength(6);
    for (const [index, line] of text.entries()) {
      for (const form of [secret, encodeURIComponent(inUrl), JSON.stringify(quoted).slice(1, -1)]) {
        expect(line, `line ${String(index + 1)}`).not.toContain(form);
      }
      expect(line, `line ${String(index + 1)}`).toContain(REDACTED);
    }
    const [message, nested, error, thrown, request, note] = parsed();
    expect(message?.msg).toBe(`signing in with ${REDACTED} twice: ${REDACTED}`);
    expect(nested?.outer).toEqual({ inner: { deep: `x${REDACTED}y`, list: [REDACTED] } });
    const err = error?.err as { message: string; stack: string };
    expect(err.message).toBe(`could not open with ${REDACTED}`);
    expect(err.stack).toContain(`could not open with ${REDACTED}`);
    expect(thrown?.msg).toBe(`thrown with ${REDACTED}`);
    expect((thrown?.err as { stack: string }).stack).toContain(`thrown with ${REDACTED}`);
    expect((request?.req as { url: string }).url).toBe(`/api/ops/restore?place=${REDACTED}`);
    expect(note?.note).toBe(REDACTED);

    // An engine log line is text: the same guard.
    expect(redactSecrets(`Details: unlock with ${secret} failed`)).toBe(
      `Details: unlock with ${REDACTED} failed`,
    );
  });

  it('ignores a value under 16 characters, and anything not text', () => {
    expect(MIN_SECRET_LENGTH).toBe(16);
    const short = 'g1-short-15-chr'; // gitleaks:allow (made up for the test)
    const exact = 'g1-exactly-16-ch'; // gitleaks:allow (made up for the test)
    expect(short).toHaveLength(15);
    expect(exact).toHaveLength(16);
    rememberSecret(short);
    rememberSecret(exact);
    rememberSecret('');
    rememberSecret(undefined);
    rememberSecret(null);
    rememberSecret(12345678901234567n);

    expect(redactSecrets(`${short} and ${exact}`)).toBe(`${short} and ${REDACTED}`);
    const { log, parsed } = captured();
    log.info({ short, exact }, 'lengths');
    expect(parsed()[0]).toMatchObject({ short, exact: REDACTED });
    // Remembering twice changes nothing.
    rememberSecret(exact);
    expect(redactSecrets(exact)).toBe(REDACTED);
  });

  it('a longer secret is redacted whole, even when a shorter one is part of it', () => {
    const inner = 'g1-inner-secret-55'; // gitleaks:allow (made up for the test)
    // One that starts with the other, and one that holds it in the middle.
    const starts = `${inner}-suffix`;
    const holds = `prefix-${inner}-suffix`;
    rememberSecret(inner);
    rememberSecret(starts);
    rememberSecret(holds);
    expect(redactSecrets(`a ${starts} b ${holds} c ${inner} d`)).toBe(
      `a ${REDACTED} b ${REDACTED} c ${REDACTED} d`,
    );
    // Regex characters in a secret are taken as they are.
    const special = 'g1.secret*with(regex)+chars$'; // gitleaks:allow (made up for the test)
    rememberSecret(special);
    expect(redactSecrets(`x ${special} y g1Xsecret*with(regex)+chars$`)).toBe(
      `x ${REDACTED} y g1Xsecret*with(regex)+chars$`,
    );
  });

  it('a line with no secret is written exactly as it was', () => {
    const { log, text } = captured();
    log.info({ email: 'someone@example.com', count: 3 }, 'plain line');
    const line = text[0] ?? '';
    expect(line).not.toContain(REDACTED);
    expect(redactSecrets(line)).toBe(line);
    expect(redactSecrets('')).toBe('');
  });
});
