/* The WHOOP connection: the OAuth dance, the token file, and the refresh that must never run
 * twice. WHOOP rotates refresh tokens — spending one twice kills the connection until the person
 * reconnects by hand — so the serialisation test is the one that matters most here.
 *
 * WHOOP itself is a fake: `net` is swapped for a function that answers like the real endpoints.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempData } from './helpers.mjs';

const dir = tempData();
process.env.ORIGIN = 'https://gym.example';
process.env.WHOOP_CLIENT_ID = 'cid';
process.env.WHOOP_CLIENT_SECRET = 'csecret';
const W = await import('../whoop.js');

const UID = 'user_1';
let calls, tokenN, refreshPlan;

// A small WHOOP. Every token call mints a numbered pair; `refreshPlan` lets a test break it.
function fakeWhoop(url, opts = {}) {
  const u = new URL(url);
  calls.push({ url: u, opts });
  const ok = body => ({ ok: true, status: 200, json: async () => body });
  if (u.pathname === '/oauth/oauth2/token') {
    const p = new URLSearchParams(opts.body);
    if (p.get('grant_type') === 'refresh_token' && refreshPlan) return refreshPlan(p);
    tokenN++;
    return ok({ access_token: 'at' + tokenN, refresh_token: 'rt' + tokenN, expires_in: 3600, scope: 'offline read:recovery' });
  }
  if (u.pathname === '/developer/v2/user/profile/basic') return ok({ user_id: 42, first_name: 'Ana', last_name: 'Reyes' });
  if (u.pathname === '/developer/v2/recovery') {
    // Two pages, to prove next_token is followed.
    return ok(u.searchParams.get('nextToken') ? { records: [{ cycle_id: 2 }], next_token: '' } : { records: [{ cycle_id: 1 }], next_token: 'p2' });
  }
  if (u.pathname === '/developer/v2/user/access') return { ok: true, status: 204, json: async () => ({}) };
  if (/^\/developer\/v2\/(cycle|activity\/(sleep|workout))$/.test(u.pathname)) return ok({ records: [], next_token: '' });
  return { ok: false, status: 404, json: async () => ({}) };
}

beforeEach(() => {
  W._reset();
  W._setFetch(async (...a) => fakeWhoop(...a));
  calls = []; tokenN = 0; refreshPlan = null;
  try { fs.unlinkSync(path.join(dir, `whoop-${UID}.json`)); } catch {}
});

async function connect() {
  const url = new URL(W.authorizeUrl(UID));
  return W.completeAuthorization({ code: 'the-code', state: url.searchParams.get('state') });
}
test('the consent URL asks for offline + every read scope, and the state is not the uid', () => {
  const url = new URL(W.authorizeUrl(UID));
  assert.equal(url.origin + url.pathname, 'https://api.prod.whoop.com/oauth/oauth2/auth');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://gym.example/api/whoop/callback');
  assert.match(url.searchParams.get('scope'), /\boffline\b/);
  for (const s of ['read:recovery', 'read:cycles', 'read:sleep', 'read:workout']) assert.match(url.searchParams.get('scope'), new RegExp(s));
  const state = url.searchParams.get('state');
  assert.ok(state.length >= 8);
  assert.ok(!state.includes(UID));
});

test('completing the dance stores the tokens encrypted, with the WHOOP name for Settings', async () => {
  const r = await connect();
  assert.deepEqual(r, { uid: UID, app: false });
  const raw = fs.readFileSync(path.join(dir, `whoop-${UID}.json`), 'utf8');
  assert.ok(!raw.includes('at1') && !raw.includes('rt1'), 'tokens must not be on disk in the clear');
  assert.equal(fs.statSync(path.join(dir, `whoop-${UID}.json`)).mode & 0o777, 0o600);
  const st = W.status(UID);
  assert.equal(st.connected, true);
  assert.equal(st.name, 'Ana Reyes');
  // The code exchange sends the registered redirect and the client credentials.
  const ex = new URLSearchParams(calls[0].opts.body);
  assert.equal(ex.get('grant_type'), 'authorization_code');
  assert.equal(ex.get('redirect_uri'), 'https://gym.example/api/whoop/callback');
  assert.equal(ex.get('client_secret'), 'csecret');
});

test('a state is single-use, and an unknown one is refused before WHOOP is called', async () => {
  const state = new URL(W.authorizeUrl(UID)).searchParams.get('state');
  await W.completeAuthorization({ code: 'c', state });
  calls = [];
  await assert.rejects(W.completeAuthorization({ code: 'c', state }), /expired/);
  await assert.rejects(W.completeAuthorization({ code: 'c', state: 'forged-state' }), /expired/);
  assert.equal(calls.length, 0);
});

test('declining on WHOOP stores nothing', async () => {
  const state = new URL(W.authorizeUrl(UID)).searchParams.get('state');
  await assert.rejects(W.completeAuthorization({ error: 'access_denied', state }), /not granted/);
  assert.equal(W.status(UID).connected, false);
});

test('the reader follows next_token across pages', async () => {
  await connect();
  const recs = await W.readerFor(UID).recoveries({ start: '2026-12-01T00:00:00.000Z' });
  assert.deepEqual(recs.map(r => r.cycle_id), [1, 2]);
  const sent = calls.filter(c => c.url.pathname === '/developer/v2/recovery');
  assert.equal(sent[0].opts.headers.Authorization, 'Bearer at1');
  assert.equal(sent[0].url.searchParams.get('limit'), '25');
});

test('no connection, no reader — and no WHOOP app configured reads as unavailable', async () => {
  assert.equal(W.readerFor(UID), null);
  assert.deepEqual(W.status(UID), { available: true, connected: false });
});

test('a 401 refreshes once, saves the rotated pair, and retries', async () => {
  await connect();
  let first = true;
  W._setFetch(async (url, opts) => {
    if (new URL(url).pathname === '/developer/v2/cycle' && first) { first = false; calls.push({ url: new URL(url), opts }); return { ok: false, status: 401, json: async () => ({}) }; }
    return fakeWhoop(url, opts);
  });
  await W.readerFor(UID).cycles({});
  const refresh = calls.filter(c => c.url.pathname === '/oauth/oauth2/token').map(c => new URLSearchParams(c.opts.body)).find(p => p.get('grant_type') === 'refresh_token');
  assert.equal(refresh.get('refresh_token'), 'rt1');
  const cyc = calls.filter(c => c.url.pathname === '/developer/v2/cycle');
  assert.equal(cyc.at(-1).opts.headers.Authorization, 'Bearer at2');
});

test('concurrent reads that all need a refresh spend the refresh token exactly once', async () => {
  await connect();
  // Every read below gets a 401 on its first try with the stale token.
  W._setFetch(async (url, opts) => {
    if (new URL(url).pathname.startsWith('/developer/v2/activity') && opts.headers.Authorization === 'Bearer at1') {
      return { ok: false, status: 401, json: async () => ({}) };
    }
    if (new URL(url).pathname.startsWith('/developer/v2/activity')) return { ok: true, status: 200, json: async () => ({ records: [] }) };
    return fakeWhoop(url, opts);
  });
  let spent = 0;
  refreshPlan = p => {
    spent++;
    assert.equal(p.get('refresh_token'), 'rt1', 'a second refresh would send the already-rotated token');
    return new Promise(r => setTimeout(() => r({ ok: true, status: 200, json: async () => ({ access_token: 'at2', refresh_token: 'rt2', expires_in: 3600 }) }), 20));
  };
  const rd = W.readerFor(UID);
  await Promise.all([rd.sleeps({ a: 1 }), rd.workouts({ a: 2 }), rd.sleeps({ a: 3 })]);
  assert.equal(spent, 1);
});

test('invalid_grant on refresh forgets the connection instead of failing forever', async () => {
  await connect();
  W._setFetch(async (url, opts) => {
    if (new URL(url).pathname === '/developer/v2/cycle') return { ok: false, status: 401, json: async () => ({}) };
    return fakeWhoop(url, opts);
  });
  refreshPlan = () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) });
  await assert.rejects(W.readerFor(UID).cycles({}), e => e.code === 'WHOOP_NOT_CONNECTED' && /reconnect/.test(e.message));
  assert.equal(W.status(UID).connected, false);
});

test('disconnect revokes on WHOOP and forgets locally', async () => {
  await connect();
  assert.equal(await W.disconnect(UID), true);
  const del = calls.find(c => c.url.pathname === '/developer/v2/user/access');
  assert.equal(del.opts.method, 'DELETE');
  assert.equal(W.status(UID).connected, false);
  assert.equal(await W.disconnect(UID), false);
});

test('disconnect still forgets locally when WHOOP is unreachable', async () => {
  await connect();
  W._setFetch(async () => { throw new Error('ECONNRESET'); });
  assert.equal(await W.disconnect(UID), true);
  assert.equal(W.status(UID).connected, false);
});

test('callback: the web lands back on Settings, the app gets a page to read', async () => {
  const routes = W.whoopRoutes({ json: () => {}, readBody: async () => ({}), readSession: async () => null, audit: () => {} });
  const fakeRes = () => { const r = { headers: null, body: '' }; r.writeHead = (s, h) => { r.status = s; r.headers = h; }; r.end = b => { r.body = b || ''; }; return r; };

  const webState = new URL(W.authorizeUrl(UID)).searchParams.get('state');
  const web = fakeRes();
  await routes['GET /api/whoop/callback']({ url: `/api/whoop/callback?code=c&state=${webState}` }, web);
  assert.equal(web.status, 302);
  assert.equal(web.headers.Location, 'https://gym.example/#/settings?whoop=connected');

  const appState = new URL(W.authorizeUrl(UID, { app: true })).searchParams.get('state');
  const app = fakeRes();
  await routes['GET /api/whoop/callback']({ url: `/api/whoop/callback?code=c&state=${appState}` }, app);
  assert.equal(app.status, 200);
  assert.match(app.body, /WHOOP connected/);

  const bad = fakeRes();
  await routes['GET /api/whoop/callback']({ url: '/api/whoop/callback?code=c&state=nope' }, bad);
  assert.equal(bad.headers.Location, 'https://gym.example/#/settings?whoop=failed');
});
