// The app's side of "Connect Claude / ChatGPT": the two screens Better Auth's OAuth provider
// sends a person to while an assistant asks for access (see api/auth.js).
//
//   #/oauth/login?<signed query>     nobody is signed in yet
//   #/oauth/consent?<signed query>   signed in; asks "let Claude read your training data?"
//
// Both carry the assistant's authorization request, signed by the server (`sig`, `exp` and a
// few `ba_*` bookkeeping params) so it cannot be edited on the way through. Pure functions of
// that query string and a storage object, so the parts that can go wrong are testable without
// a browser.

// What the server adds when it signs a request; everything else is the assistant's own.
const SIGNED_PARAMS = ['sig', 'exp', 'ba_iat', 'ba_pl', 'ba_param']

const params = search => new URLSearchParams(String(search || '').replace(/^\?/, ''))

/** The signed query as the consent endpoint wants it: the raw string, no leading "?". */
export const oauthQuery = search => String(search || '').replace(/^\?/, '')

// Prompts the login screen itself satisfies. Once someone has signed in ON that screen, asking
// for them again would only send the browser straight back to it.
const SATISFIED_PROMPTS = new Set(['login', 'create'])

/**
 * The assistant's original authorization request, for re-entering the flow after a sign-in that
 * happened on the login screen (or on the Apple/Google round trip that started there).
 *
 * The app simply asks the authorize endpoint again — every sign-in method ends the same way, and
 * the social ones leave the page entirely, so this is the one continuation that works for all of
 * them. The signature params are dropped because the authorize endpoint validates the request
 * itself. `prompt=login`/`create` are dropped because the sign-in they asked for has just
 * happened; `max_age` is kept, and a session minutes old satisfies it.
 *
 * Only ever call this after a FRESH sign-in. Resuming for someone who was already signed in when
 * the login screen opened would loop: the provider sent them there precisely because that
 * session did not satisfy the request.
 */
export function authorizeQuery(search) {
  const p = params(search)
  for (const k of SIGNED_PARAMS) p.delete(k)
  const prompt = (p.get('prompt') || '').split(' ').filter(v => v && !SATISFIED_PROMPTS.has(v))
  if (prompt.length) p.set('prompt', prompt.join(' '))
  else p.delete('prompt')
  return p.toString()
}

/** Seconds-since-epoch expiry of the signed query, or 0 if there is none. */
export const queryExpiry = search => Number(params(search).get('exp')) || 0

/**
 * Whether the signed query is past its expiry by THIS device's clock, plus `graceMs`.
 *
 * The server is the authority — it checks `exp` when it verifies the signature — so the screens
 * only use this with a generous grace: a phone whose clock runs ten minutes fast must not be told
 * every fresh request has expired.
 */
export const isExpired = (search, now = Date.now(), graceMs = 0) => {
  const exp = queryExpiry(search)
  return !exp || exp * 1000 + graceMs <= now
}

/** Grace the screens allow for a device clock that runs fast. */
export const CLOCK_GRACE_MS = 60 * 60 * 1000

/** Who will receive the code: the redirect's host, shown on the consent screen. */
export function redirectHost(search) {
  try { return new URL(params(search).get('redirect_uri')).host } catch { return '' }
}

// A sign-in can leave the page (Apple and Google send the browser away and back to "/"), so the
// pending request has to survive a full reload. sessionStorage: one tab, gone when it closes.
const KEY = 'gym_oauth_pending'

export function stashPending(storage, search) {
  try { storage.setItem(KEY, oauthQuery(search)) } catch { /* private mode: resume just won't happen */ }
}

/**
 * The pending request, consumed. Null when there is none or it has expired — an old one must
 * never ride along on some later, unrelated sign-in.
 */
export function takePending(storage, now = Date.now()) {
  let q = null
  try { q = storage.getItem(KEY); storage.removeItem(KEY) } catch { return null }
  if (!q || isExpired(q, now, CLOCK_GRACE_MS)) return null
  return q
}

/** Forget any pending request without using it. */
export function clearPending(storage) {
  try { storage.removeItem(KEY) } catch { /* nothing to clear */ }
}

/** Where to send the browser to pick the flow back up, signed in this time. */
export const resumeUrl = (search, apiBase = '') => `${apiBase}/api/auth/oauth2/authorize?${authorizeQuery(search)}`
