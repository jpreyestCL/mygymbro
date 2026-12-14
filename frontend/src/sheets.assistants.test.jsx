import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The "Claude & ChatGPT" sheet: the URL to paste, the steps for both assistants, and the list of
// connected ones with a Disconnect that really calls the revoke route.

const mocks = vi.hoisted(() => ({ sheet: null, calls: [], confirm: null, connections: [] }))

vi.mock('./store/useUI.js', () => {
  const ui = { toast: () => {}, openSheet: (fn, opts) => { if (opts?.kind === 'center') mocks.confirm = fn; else mocks.sheet = fn } }
  return { useUI: Object.assign(sel => (sel ? sel(ui) : ui), { getState: () => ui }) }
})
vi.mock('./lib/api.js', () => ({
  api: async (path, opts) => {
    mocks.calls.push({ path, opts })
    if (path === '/api/mcp/connections') return { connections: mocks.connections }
    return { ok: true }
  },
}))
vi.mock('./components/Icon.jsx', () => ({ default: () => null }))

// sheets.jsx pulls in modules that touch `document` at import time, so the DOM exists first.
const boot = new Window()
global.window = boot
global.document = boot.document
const { assistantsSheet } = await import('./sheets.jsx')

let dom, root, box
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

beforeEach(() => {
  dom = new Window()
  global.window = dom
  global.document = dom.document
  box = dom.document.createElement('div')
  dom.document.body.appendChild(box)
  Object.assign(mocks, { sheet: null, calls: [], confirm: null, connections: [] })
})
afterEach(() => { act(() => root?.unmount()); root = null })

async function open() {
  assistantsSheet('https://gym.example/api/mcp')
  root = createRoot(box)
  act(() => root.render(mocks.sheet(() => {})))
  await flush()
  return box.textContent
}

describe('the Claude & ChatGPT sheet', () => {
  it('shows the URL and the steps for both assistants', async () => {
    const text = await open()
    expect(text).toContain('https://gym.example/api/mcp')
    expect(text).toContain('Settings → Connectors')
    expect(text).toContain('Apps & Connectors')
    expect(text).toContain('No assistant connected yet')
  })

  it('disconnects through the revoke route', async () => {
    mocks.connections = [{ id: 'c1', name: 'Claude', since: '2026-12-13T00:00:00Z' }]
    const text = await open()
    expect(text).toContain('Claude')
    const row = [...box.querySelectorAll('.lrow')].find(r => r.textContent.includes('Disconnect'))
    act(() => row.click())
    expect(mocks.confirm).toBeTypeOf('function')
    const dlg = dom.document.createElement('div')
    const dlgRoot = createRoot(dlg)
    act(() => dlgRoot.render(mocks.confirm(() => {})))
    const btn = [...dlg.querySelectorAll('button')].find(b => b.textContent === 'Disconnect')
    act(() => btn.click())
    await flush()
    const call = mocks.calls.find(c => c.path === '/api/mcp/connections/revoke')
    expect(JSON.parse(call.opts.body)).toEqual({ id: 'c1' })
    act(() => dlgRoot.unmount())
  })
})
