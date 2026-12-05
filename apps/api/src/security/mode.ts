import type { Config } from '../config';

/**
 * Whether browsers reach the app over HTTPS, through one reverse proxy on this computer that
 * terminates it: hosted mode's proxy, or installed mode's bundled Caddy. It decides what
 * follows from that: `trustProxy` for 127.0.0.1 only, the `__Host-` Secure session cookie, HSTS
 * and the web CSP that upgrades stray http. The rules that are hosted mode's alone (the env key,
 * the bucket, TLS to the database) stay on `config.hosted`.
 */
export function servesOverHttps(config: Pick<Config, 'hosted' | 'installed'>): boolean {
  return config.hosted || config.installed;
}
