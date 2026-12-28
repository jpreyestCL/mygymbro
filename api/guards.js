// Checks on input the server does not control, kept free of side effects so they can be tested
// without booting server.js (which needs Postgres).
import { isIP } from 'node:net';

/**
 * The request target as a URL, or null when it is not one. `GET //` is enough to make `new URL`
 * throw, and a throw outside a try in an async request handler is an unhandled rejection —
 * which ends the Node process. One anonymous request must not be able to do that.
 */
export function parseTarget(target) {
  try { return new URL(target, 'http://x'); } catch { return null; }
}

/**
 * Whether a Web Push endpoint is somewhere this server should be willing to POST to. The browser
 * supplies it, so without a check any signed-in user could aim the server at its own network.
 * Requiring https on a real host name is what closes that: web-push verifies the certificate, so
 * a public name pointed at an internal address fails the handshake. Not an allowlist of push
 * services on purpose — those differ per browser and change without notice.
 */
export function pushEndpointOk(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return u.protocol === 'https:' && !u.port && !u.username && !u.password
    && !isIP(host) && host.includes('.') && !/\.(local|localhost|internal|lan|home|arpa)$/i.test(host);
}
