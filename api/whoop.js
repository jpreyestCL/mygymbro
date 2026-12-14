/* WHOOP — the person's own WHOOP account, read through WHOOP's official developer API, so the
 * MCP connector can answer "how did I sleep before that bad squat day?" from both sides.
 *
 * Read-only in both directions: WHOOP's API has no write scopes, and nothing here touches the
 * training state. Workouts reach WHOOP a different way — through Apple Health, from the phone
 * (lib/health-workouts.js) — because WHOOP offers no API to write them.
 *
 * The flow is plain OAuth 2.0 authorization code, server side:
 *
 *   POST /api/whoop/connect   (signed in)  → { url } on WHOOP's consent page, with a one-time state
 *   GET  /api/whoop/callback  (WHOOP)      → code for tokens, stored, back to the app
 *   GET  /api/whoop/status / POST /api/whoop/disconnect
 *
 * connect is a POST that answers with a URL rather than a redirect because the native app signs
 * in with a bearer header, and a header cannot ride along on a page navigation. The state value
 * is what carries "which profile" across WHOOP's page instead — so it is random, single-use and
 * short-lived, and never the uid itself.
 *
 * Tokens live in whoop-<uid>.json under DATA_DIR, encrypted, mode 600 — deliberately not in
 * state-<uid>.json, which syncs to every device and travels in the user's JSON export. Same
 * reasoning as the Coach's per-profile credentials (coach/config.js).
 *
 * WHOOP access tokens last an hour and refresh tokens ROTATE: every refresh returns a new one
 * and retires the old. Two refreshes racing for one profile would leave one of them holding a
 * dead token and the connection broken until the person reconnects — so refreshes are
 * serialised per profile (`inflight`), and the new pair is written before anything uses it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATA = process.env.DATA_DIR || '/data';
const ORIGIN = (process.env.ORIGIN || 'http://localhost:8080').replace(/\/+$/, '');
const CLIENT_ID = (process.env.WHOOP_CLIENT_ID || '').trim();
const CLIENT_SECRET = (process.env.WHOOP_CLIENT_SECRET || '').trim();
// Must match, byte for byte, a redirect URI registered on the WHOOP developer dashboard.
const REDIRECT_URI = (process.env.WHOOP_REDIRECT_URI || ORIGIN + '/api/whoop/callback').trim();

const AUTH_URL = 'https://api.prod.whoop.com/oauth/oauth2/auth';
const TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token';
const API = 'https://api.prod.whoop.com/developer';
// Everything read-only WHOOP offers, plus `offline` — without it there is no refresh token and
// the connection dies an hour after it was made.
const SCOPES = 'offline read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement';

export const whoopEnabled = () => !!(CLIENT_ID && CLIENT_SECRET);

// Test seam: the network. Everything below goes through `net`, never the global directly.
let net = (...a) => fetch(...a);
export function _setFetch(f) { net = f; }

/* ---------- encrypted per-profile token file ---------- */

let keyCache = null;
function key() {
  if (keyCache) return keyCache;
  // server.js mints $DATA_DIR/secret on boot. Its own HKDF label, so this key and the Coach's
  // are unrelated even though they share a root.
  const secret = fs.readFileSync(path.join(DATA, 'secret'), 'utf8').trim();
  keyCache = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), Buffer.from('opengym-whoop-v1'), 32));
  return keyCache;
}
function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function unseal(blob) {
  try {
    const buf = Buffer.from(String(blob || ''), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
  } catch { return null; }   // restored without the secret, or tampered: reads as "not connected"
}

const uidSafe = uid => /^[A-Za-z0-9_-]{1,64}$/.test(String(uid || ''));
function tokenFile(uid) {
  if (!uidSafe(uid)) throw new Error('bad profile id');
  return path.join(DATA, `whoop-${uid}.json`);
}
function load(uid) {
  try {
    const f = JSON.parse(fs.readFileSync(tokenFile(uid), 'utf8'));
    const tok = unseal(f.data);
    return tok ? { ...f, tok } : null;
  } catch { return null; }
}
function save(uid, rec) {
  const { tok, ...meta } = rec;
  const file = tokenFile(uid);
  fs.writeFileSync(file + '.tmp', JSON.stringify({ ...meta, data: seal(tok) }, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}
function forget(uid) { try { fs.unlinkSync(tokenFile(uid)); } catch { /* already gone */ } }

/* ---------- the OAuth dance ---------- */

// state → { uid, app, exp }. In memory: a restart mid-consent costs one retry, and nothing that
// can redeem a token ever touches the disk unencrypted.
const pending = new Map();
const STATE_TTL = 10 * 60 * 1000;
function sweep() { const now = Date.now(); for (const [k, v] of pending) if (v.exp < now) pending.delete(k); }

/** The WHOOP consent URL for this profile. `app` = started from the native app. */
export function authorizeUrl(uid, { app = false } = {}) {
  sweep();
  const state = crypto.randomBytes(24).toString('base64url');   // WHOOP requires ≥ 8 chars
  pending.set(state, { uid, app: !!app, exp: Date.now() + STATE_TTL });
  const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: 'code', scope: SCOPES, state });
  return AUTH_URL + '?' + q;
}

async function tokenCall(params) {
  const r = await net(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params }).toString(),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.access_token) {
    const e = new Error(body.error_description || body.error || `WHOOP token endpoint answered ${r.status}`);
    e.status = r.status; e.oauth = body.error || null;
    throw e;
  }
  return {
    access: body.access_token,
    // WHOOP may omit refresh_token on a refresh that did not rotate it; keep the old one then.
    refresh: body.refresh_token || params.refresh_token || null,
    exp: Date.now() + (Number(body.expires_in) || 3600) * 1000,
    scope: body.scope || SCOPES,
  };
}

/**
 * Finish the dance. Resolves to { uid, app } on success; throws with a short, user-safe
 * message otherwise. The state is consumed whether the exchange works or not.
 */
export async function completeAuthorization({ code, state, error }) {
  const p = state && pending.get(state);
  if (state) pending.delete(state);
  if (!p || p.exp < Date.now()) throw new Error('This WHOOP link expired — start again from the app.');
  if (error) throw Object.assign(new Error(error === 'access_denied' ? 'WHOOP access was not granted.' : 'WHOOP refused the connection.'), { uid: p.uid, app: p.app });
  if (!code) throw Object.assign(new Error('WHOOP sent no authorization code.'), { uid: p.uid, app: p.app });
  const tok = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI });
  const rec = { connectedAt: new Date().toISOString(), tok };
  save(p.uid, rec);
  // The name is only for the Settings row ("Connected as Ana"). A failure here must not undo a
  // connection that worked.
  try {
    const prof = await apiGet(p.uid, '/v2/user/profile/basic');
    save(p.uid, { ...load(p.uid), whoopUser: prof?.user_id ?? null, name: [prof?.first_name, prof?.last_name].filter(Boolean).join(' ') || null });
  } catch { /* keep the connection, lose the label */ }
  return { uid: p.uid, app: p.app };
}

/* ---------- tokens that are always fresh ---------- */

const inflight = new Map();   // uid → Promise<tok>, so a rotating refresh token is spent once

// `stale` is the access token WHOOP just refused: refresh only if it is still the stored one. If
// a concurrent call already replaced it, the new pair is the answer — refreshing again would
// spend a perfectly good refresh token for nothing.
async function freshToken(uid, { stale = null } = {}) {
  const rec = load(uid);
  if (!rec) throw notConnected();
  // A minute of slack so a token does not expire between this check and WHOOP reading it.
  const current = stale ? rec.tok.access !== stale : true;
  if (current && rec.tok.exp - 60_000 > Date.now()) return rec.tok;
  if (inflight.has(uid)) return inflight.get(uid);
  const p = (async () => {
    if (!rec.tok.refresh) throw notConnected('The WHOOP connection has no refresh token — reconnect it in the app.');
    try {
      const tok = await tokenCall({ grant_type: 'refresh_token', refresh_token: rec.tok.refresh, scope: 'offline' });
      save(uid, { ...rec, tok });
      return tok;
    } catch (e) {
      // invalid_grant = the person revoked us on WHOOP's side, or the refresh token was spent.
      // Either way the stored pair is dead; dropping it makes the app say "connect" again
      // instead of failing the same way on every question.
      if (e.oauth === 'invalid_grant' || e.status === 400 || e.status === 401) {
        forget(uid);
        throw notConnected('WHOOP ended this connection — reconnect it in the app.');
      }
      throw e;
    }
  })();
  inflight.set(uid, p);
  try { return await p; } finally { inflight.delete(uid); }
}

function notConnected(msg = 'WHOOP is not connected for this profile. Connect it in the app: Settings → WHOOP.') {
  return Object.assign(new Error(msg), { code: 'WHOOP_NOT_CONNECTED' });
}

/* ---------- reading the API ---------- */

// A burst of tool calls in one assistant turn asks for the same pages; WHOOP rate-limits per
// app (100/min), so one minute of memory per (profile, URL) keeps a busy chat well under it.
const cache = new Map();
const CACHE_TTL = 60_000;

async function apiGet(uid, pathname, query = {}) {
  const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== ''));
  const url = API + pathname + (q.size ? '?' + q : '');
  const hit = cache.get(uid + ' ' + url);
  if (hit && hit.exp > Date.now()) return hit.body;
  let tok = await freshToken(uid);
  let r = await net(url, { headers: { Authorization: 'Bearer ' + tok.access, Accept: 'application/json' } });
  // The clock said the token was good and WHOOP disagrees: refresh once, then believe WHOOP.
  if (r.status === 401) {
    tok = await freshToken(uid, { stale: tok.access });
    r = await net(url, { headers: { Authorization: 'Bearer ' + tok.access, Accept: 'application/json' } });
  }
  if (r.status === 429) throw Object.assign(new Error('WHOOP is rate-limiting requests — try again in a minute.'), { code: 'WHOOP_RATE_LIMIT' });
  if (!r.ok) throw Object.assign(new Error(`WHOOP answered ${r.status} for ${pathname}`), { code: 'WHOOP_ERROR' });
  const body = await r.json();
  cache.set(uid + ' ' + url, { body, exp: Date.now() + CACHE_TTL });
  if (cache.size > 500) for (const [k, v] of cache) if (v.exp < Date.now()) cache.delete(k);
  return body;
}

/**
 * Every record of a WHOOP collection between two instants, following next_token. Capped so a
 * question about "all time" cannot walk years of nightly records page by page.
 */
async function collection(uid, pathname, { start, end, maxPages = 12 } = {}) {
  const out = [];
  let nextToken = null;
  for (let page = 0; page < maxPages; page++) {
    const body = await apiGet(uid, pathname, { start, end, limit: 25, nextToken });
    out.push(...(body?.records || []));
    nextToken = body?.next_token || null;
    if (!nextToken) break;
  }
  return out;
}

/**
 * What the MCP tools get: a reader bound to one profile, or null when that profile has no
 * WHOOP connection. The tools never see a token.
 */
export function readerFor(uid) {
  if (!whoopEnabled() || !uidSafe(uid) || !load(uid)) return null;
  return {
    cycles: range => collection(uid, '/v2/cycle', range),
    recoveries: range => collection(uid, '/v2/recovery', range),
    sleeps: range => collection(uid, '/v2/activity/sleep', range),
    workouts: range => collection(uid, '/v2/activity/workout', range),
    body: () => apiGet(uid, '/v2/user/measurement/body'),
  };
}

/* ---------- status / disconnect ---------- */

export function status(uid) {
  if (!whoopEnabled()) return { available: false, connected: false };
  const rec = uidSafe(uid) ? load(uid) : null;
  return rec
    ? { available: true, connected: true, since: rec.connectedAt || null, name: rec.name || null }
    : { available: true, connected: false };
}

/** Revoke on WHOOP's side (best effort), then forget the tokens here regardless. */
export async function disconnect(uid) {
  const rec = load(uid);
  if (!rec) return false;
  try {
    const tok = await freshToken(uid);
    await net(API + '/v2/user/access', { method: 'DELETE', headers: { Authorization: 'Bearer ' + tok.access } });
  } catch { /* WHOOP unreachable or already revoked — the local forget is what matters */ }
  forget(uid);
  for (const k of cache.keys()) if (k.startsWith(uid + ' ')) cache.delete(k);
  return true;
}

/* ---------- HTTP surface ---------- */

// The page a phone lands on after WHOOP's consent. The app was left behind in the background,
// so there is nowhere to redirect to — say what happened and how to get back.
function landingPage(ok, message) {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WHOOP · My Gym Bro</title><style>body{font:17px/1.5 -apple-system,system-ui,sans-serif;background:#0b0b0c;color:#f2f2f2;margin:0;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box;text-align:center}h1{font-size:22px;margin:0 0 8px}p{color:#a1a1aa;margin:0}</style></head>
<body><main><h1>${ok ? 'WHOOP connected' : 'WHOOP not connected'}</h1><p>${esc(message)}</p></main></body></html>`;
}

/** Routes, as a factory over server.js's helpers — the same shape as coach/routes.js. */
export function whoopRoutes({ json, readBody, readSession, audit }) {
  return {
    'GET /api/whoop/status': async (req, res) => {
      const user = await readSession(req);
      if (!user) return json(res, 401, { error: 'not signed in' });
      json(res, 200, status(user.id));
    },

    'POST /api/whoop/connect': async (req, res) => {
      const user = await readSession(req);
      if (!user) return json(res, 401, { error: 'not signed in' });
      if (!whoopEnabled()) return json(res, 503, { error: 'WHOOP is not set up on this server' });
      const body = await readBody(req).catch(() => ({}));
      json(res, 200, { url: authorizeUrl(user.id, { app: !!body.app }) });
    },

    // Reached by the browser coming back from WHOOP — no session needed or wanted: the state
    // value is the proof of who started this, and the native app's bearer is not here anyway.
    'GET /api/whoop/callback': async (req, res) => {
      const q = new URL(req.url, 'http://x').searchParams;
      let ok = true, msg = 'You can go back to My Gym Bro now.', app = false;
      try {
        const r = await completeAuthorization({ code: q.get('code'), state: q.get('state'), error: q.get('error') });
        app = r.app;
        audit?.(req, 'auth.whoop.connect.ok', { user: { id: r.uid } });
      } catch (e) {
        ok = false; app = !!e.app;
        msg = /^(This WHOOP|WHOOP )/.test(e.message) ? e.message : 'Something went wrong talking to WHOOP — try again from the app.';
        if (!/^This WHOOP/.test(e.message)) console.error('[whoop] callback', e.message);
        audit?.(req, 'auth.whoop.connect.fail', { ok: false, ...(e.uid ? { user: { id: e.uid } } : {}) });
      }
      if (app) {
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(landingPage(ok, msg));
      }
      // The web app: straight back to Settings, which reads the flag, says so and reopens the sheet.
      res.writeHead(302, { Location: ORIGIN + '/#/settings?whoop=' + (ok ? 'connected' : 'failed'), 'Cache-Control': 'no-store' });
      res.end();
    },

    'POST /api/whoop/disconnect': async (req, res) => {
      const user = await readSession(req);
      if (!user) return json(res, 401, { error: 'not signed in' });
      const removed = await disconnect(user.id);
      if (removed) audit?.(req, 'auth.whoop.disconnect', { user });
      json(res, 200, { ok: true, removed });
    },
  };
}

// Test seam: forget in-memory state between cases.
export function _reset() { pending.clear(); inflight.clear(); cache.clear(); keyCache = null; }
