import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The screens Claude or ChatGPT send a person to while asking for access over MCP. Smoke tests:
// each state a person can land in comes up, says the right thing, and the consent buttons post
// the signed query back untouched — the server rejects anything else as `invalid_signature`.

const mocks = vi.hoisted(() => ({
  user: null,
  ready: true,
  path: '/oauth/consent',
  search: '',
  calls: [],
  assigned: null,
}))

vi.mock('../store/useStore.js', () => {
  const state = { get user() { return mocks.user }, get ready() { return mocks.ready } }
  return { useStore: Object.assign(sel => (sel ? sel(state) : state), { getState: () => state }) }
})
vi.mock('../store/useUI.js', () => {
  const ui = { toast: () => {}, openSheet: () => {} }
  return { useUI: Object.assign(sel => (sel ? sel(ui) : ui), { getState: () => ui }) }
})
vi.mock('react-router-dom', () => ({ useLocation: () => ({ pathname: mocks.path, search: mocks.search }) }))
vi.mock('../lib/api.js', () => ({
  API_BASE: '',
  api: async (path, opts) => {
    mocks.calls.push({ path, opts })
    if (path.startsWith('/api/auth/oauth2/public-client')) return { client_id: 'abc', client_name: 'Claude' }
    if (path === '/api/auth/oauth2/consent') return { redirect: true, url: 'https://claude.ai/api/mcp/auth_callback?code=c1' }
    return {}
  },
}))
vi.mock('./Login.jsx', () => ({ default: ({ intro }) => React.createElement('div', null, 'LOGIN ' + (intro || '')) }))
vi.mock('../components/Icon.jsx', () => ({ default: () => null }))

const { default: OAuth } = await import('./OAuth.jsx')

const SIGNED = '?' + new URLSearchParams({
  response_type: 'code', client_id: 'abc', redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
  code_challenge: 'x', code_challenge_method: 'S256', state: 's', exp: String(Math.floor(Date.now() / 1000) + 600),
  sig: 'sig1',
}).toString()

let dom, root, container
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

beforeEach(() => {
  dom = new Window()
  global.window = dom
  global.document = dom.document
  global.sessionStorage = dom.sessionStorage
  // window.location.assign is where every exit from these screens goes; record it instead.
  dom.location.assign = url => { mocks.assigned = url }
  container = dom.document.createElement('div')
  dom.document.body.appendChild(container)
  Object.assign(mocks, { user: null, ready: true, path: '/oauth/consent', search: SIGNED, calls: [], assigned: null })
})
afterEach(() => { act(() => root?.unmount()); root = null })

const render = async () => {
  root = createRoot(container)
  act(() => root.render(React.createElement(OAuth)))
  await flush()
  return container.textContent
}

describe('the OAuth screens', () => {
  it('says an expired request is expired instead of asking anything', async () => {
    mocks.search = SIGNED.replace(/exp=\d+/, 'exp=1')
    expect(await render()).toContain('This connection request expired')
  })

  it('asks a signed-out person to sign in, without a guest way out', async () => {
    mocks.path = '/oauth/login'
    expect(await render()).toContain('LOGIN Sign in to connect')
  })

  it('stashes the request so a sign-in that leaves the page can resume it', async () => {
    mocks.path = '/oauth/login'
    await render()
    expect(sessionStorage.getItem('gym_oauth_pending')).toBe(SIGNED.slice(1))
  })

  it('re-enters the flow once someone signs in on the login screen', async () => {
    mocks.path = '/oauth/login'
    await render()
    expect(mocks.assigned).toBe(null)
    mocks.user = { id: 'u1', name: 'Ada' }      // the sign-in completes
    act(() => root.render(React.createElement(OAuth)))
    await flush()
    expect(mocks.assigned).toMatch(/^\/api\/auth\/oauth2\/authorize\?/)
    expect(mocks.assigned).not.toContain('sig=')
  })

  // The provider sends a signed-in person here only when their session did not satisfy the
  // request (prompt=login, max_age). Resuming with that same session would loop forever.
  it('does not resume for someone already signed in when the screen opened', async () => {
    mocks.path = '/oauth/login'
    mocks.search = SIGNED + '&max_age=60'
    mocks.user = { id: 'u1', name: 'Ada' }
    const text = await render()
    expect(mocks.assigned).toBe(null)
    expect(text).toContain('LOGIN')
    expect(sessionStorage.getItem('gym_oauth_pending')).toBe(null)
  })

  it('the consent screen leaves nothing pending behind', async () => {
    sessionStorage.setItem('gym_oauth_pending', SIGNED.slice(1))
    mocks.user = { id: 'u1', name: 'Ada' }
    await render()
    expect(sessionStorage.getItem('gym_oauth_pending')).toBe(null)
  })

  // A device clock running fast must not turn every fresh request into "expired".
  it('tolerates a device clock that runs fast', async () => {
    mocks.search = SIGNED.replace(/exp=\d+/, 'exp=' + (Math.floor(Date.now() / 1000) - 15 * 60))
    mocks.user = { id: 'u1', name: 'Ada' }
    expect(await render()).not.toContain('expired')
  })

  it('names the assistant and where the code goes', async () => {
    mocks.user = { id: 'u1', name: 'Ada' }
    const text = await render()
    expect(text).toContain('Claude wants to read your training data')
    expect(text).toContain('claude.ai')
    expect(text).toContain('Read-only')
  })

  it('posts the signed query back verbatim and follows the redirect', async () => {
    mocks.user = { id: 'u1', name: 'Ada' }
    await render()
    const allow = [...container.querySelectorAll('button')].find(b => b.textContent === 'Allow')
    act(() => allow.click())
    await flush()
    const call = mocks.calls.find(c => c.path === '/api/auth/oauth2/consent')
    expect(JSON.parse(call.opts.body)).toEqual({ accept: true, oauth_query: SIGNED.slice(1) })
    expect(mocks.assigned).toBe('https://claude.ai/api/mcp/auth_callback?code=c1')
  })

  it('denies with accept: false', async () => {
    mocks.user = { id: 'u1', name: 'Ada' }
    await render()
    const deny = [...container.querySelectorAll('button')].find(b => b.textContent === 'Deny')
    act(() => deny.click())
    await flush()
    const call = mocks.calls.find(c => c.path === '/api/auth/oauth2/consent')
    expect(JSON.parse(call.opts.body).accept).toBe(false)
  })
})
