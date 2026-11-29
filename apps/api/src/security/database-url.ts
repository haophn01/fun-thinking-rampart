// Naming a database URL in a message without its credentials: the CLI, db:migrate and the test
// setup all report connection failures, and none may print the password.

/** `text` with the URL's password (raw and decoded) replaced, so no message can leak it. */
export function redactPassword(text: string, url: string): string {
  let password: string;
  try {
    password = new URL(url).password;
  } catch {
    return text;
  }
  if (password === '') return text;
  let decoded = password;
  try {
    decoded = decodeURIComponent(password);
  } catch {
    // A malformed escape: only the raw form can appear.
  }
  return text.split(password).join('***').split(decoded).join('***');
}

/** host:port/database of a URL, never its credentials. */
export function describeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || '5432'}${parsed.pathname}`;
  } catch {
    return 'an unparsable URL';
  }
}
