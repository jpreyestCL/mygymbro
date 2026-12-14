import { describe, it, expect } from 'vitest'
import { authorizeQuery, isExpired, redirectHost, stashPending, takePending, clearPending, resumeUrl, oauthQuery, CLOCK_GRACE_MS } from './oauth-flow.js'

// A query shaped like the one Better Auth appends to the login and consent pages.
const signed = (extra = {}, exp = 2_000_000_000) => '?' + new URLSearchParams({
  response_type: 'code',
  client_id: 'abc',
  redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
  code_challenge: 'xyz',
  code_challenge_method: 'S256',
  state: 's1',
  resource: 'https://gym.example/api/mcp',
  exp: String(exp),
  ba_iat: '1999999000000',
  ba_param: 'client_id',
  sig: 'deadbeef',
  ...extra,
}).toString()

const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) } }

describe('authorizeQuery', () => {
  it('keeps the assistant’s request and drops the server’s signature', () => {
    const p = new URLSearchParams(authorizeQuery(signed()))
    expect(p.get('client_id')).toBe('abc')
    expect(p.get('code_challenge')).toBe('xyz')
    expect(p.get('resource')).toBe('https://gym.example/api/mcp')
    for (const k of ['sig', 'exp', 'ba_iat', 'ba_param']) expect(p.has(k)).toBe(false)
  })

  // Re-entering with prompt=login would bounce a person who just signed in back to sign-in.
  it('drops prompt=login but keeps any other prompt', () => {
    expect(new URLSearchParams(authorizeQuery(signed({ prompt: 'login' }))).has('prompt')).toBe(false)
    expect(new URLSearchParams(authorizeQuery(signed({ prompt: 'login consent' }))).get('prompt')).toBe('consent')
  })

  // prompt=create also sends the provider to the login page; resuming with it would loop.
  it('drops prompt=create, and keeps max_age (a fresh session satisfies it)', () => {
    const p = new URLSearchParams(authorizeQuery(signed({ prompt: 'create', max_age: '3600' })))
    expect(p.has('prompt')).toBe(false)
    expect(p.get('max_age')).toBe('3600')
  })

  it('builds the authorize URL on the given API base', () => {
    expect(resumeUrl(signed(), 'https://gym.example')).toMatch(/^https:\/\/gym\.example\/api\/auth\/oauth2\/authorize\?/)
  })
})

describe('expiry and display', () => {
  it('reads exp in seconds', () => {
    expect(isExpired(signed({}, 100), 99_000)).toBe(false)
    expect(isExpired(signed({}, 100), 100_000)).toBe(true)
  })
  // A device clock that runs fast must not make every fresh request look expired.
  it('allows a grace for a fast device clock', () => {
    expect(isExpired(signed({}, 100), 100_000 + 10 * 60_000, CLOCK_GRACE_MS)).toBe(false)
    expect(isExpired(signed({}, 100), 100_000 + CLOCK_GRACE_MS, CLOCK_GRACE_MS)).toBe(true)
  })
  it('treats a query with no exp as expired', () => {
    expect(isExpired('?client_id=abc')).toBe(true)
  })
  it('names the host the code goes to', () => {
    expect(redirectHost(signed())).toBe('claude.ai')
    expect(redirectHost('?redirect_uri=not%20a%20url')).toBe('')
  })
  it('hands the consent endpoint the raw query', () => {
    expect(oauthQuery('?a=1&b=2')).toBe('a=1&b=2')
  })
})

describe('pending request across a sign-in', () => {
  it('survives once, then is gone', () => {
    const s = mem()
    stashPending(s, signed())
    expect(takePending(s, 0)).toBe(oauthQuery(signed()))
    expect(takePending(s, 0)).toBe(null)
  })

  // A stale request must not ride along on a later, unrelated sign-in.
  it('is discarded once expired', () => {
    const s = mem()
    stashPending(s, signed({}, 100))
    expect(takePending(s, 100_000 + CLOCK_GRACE_MS)).toBe(null)
  })

  it('can be cleared without being used', () => {
    const s = mem()
    stashPending(s, signed())
    clearPending(s)
    expect(takePending(s, 0)).toBe(null)
  })

  it('tolerates a storage that throws', () => {
    const broken = { getItem() { throw new Error('no') }, setItem() { throw new Error('no') }, removeItem() {} }
    stashPending(broken, signed())
    expect(takePending(broken)).toBe(null)
  })
})
