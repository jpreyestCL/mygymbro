// Checks on input the server does not control, kept free of side effects so they can be tested
// without booting server.js (which needs Postgres).
import { isIP } from 'node:net';

const PRIVATE = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd]|fe80:|::ffff:(10|127|192\.168)\.)/i;

/**
 * The address to count sign-in attempts against. `header` names one the proxy in front is known
 * to overwrite (Cloudflare's CF-Connecting-IP); without it, X-Forwarded-For is read from the
 * right, skipping our own private hops, because everything further left was sent by the caller
 * and trusting it would hand out a fresh allowance per request.
 */
export function callerIp(headers, remote, header = '') {
  const named = header && String(headers[header.toLowerCase()] || '').trim();
  if (named && isIP(named)) return named;
  const hops = String(headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(s => isIP(s));
  return hops.findLast(ip => !PRIVATE.test(ip)) || hops.at(-1) || remote || '127.0.0.1';
}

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
