import { AppError } from '../errors';
import { readInstallInfo, type InstallRead } from '../ops/install-file';
import type { SecuritySeam } from './context';
import { isApiPath } from './headers';

/**
 * The https address a page request is sent to: `https://<first server name>`, with `:<port>`
 * unless the https port is 443, then the request's path and query. Only install.json names the
 * host: a url that isn't a path (an absolute-form request line, `*`) is sent to `/`. Null when
 * install.json can't be read or has no valid server name or https port.
 */
export function httpsPageAddress(read: InstallRead, url: string): string | null {
  if (!read.ok) return null;
  const name = read.info.serverNames[0];
  const port = read.info.ports.https;
  if (name === undefined || port === null) return null;
  const origin = port === 443 ? `https://${name}` : `https://${name}:${String(port)}`;
  return `${origin}${url.startsWith('/') ? url : '/'}`;
}

/**
 * Installed mode: pages answer only through Caddy. A request whose `request.protocol` isn't
 * `https` (X-Forwarded-Proto, believed only from Caddy on 127.0.0.1) and whose path isn't under
 * `/api` gets a 308 to the https address Setup gives the shop, or 403 `forbidden` when
 * install.json names none. install.json is read for each such request, so Setup's next run counts
 * at once. `/api` on plain loopback http (Setup, the restore task, health checks) is unchanged,
 * and so are local and hosted mode.
 */
export const registerHttpsOnly: SecuritySeam = (app, ctx) => {
  const { installed, dataDir } = ctx.config;
  if (!installed || dataDir === null) return;
  app.addHook('onRequest', async (request, reply) => {
    if (isApiPath(request.url) || request.protocol === 'https') return;
    const address = httpsPageAddress(readInstallInfo(dataDir), request.url);
    if (address === null) {
      throw new AppError('forbidden', 'Open Rampart at its https address');
    }
    await reply.redirect(address, 308);
  });
};
