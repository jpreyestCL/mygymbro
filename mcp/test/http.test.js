// The HTTP transport serves every profile from one process, so the property that matters is
// isolation: a request answers from the profile it was given, never from another request's,
// even when both are in flight at once. The stdio server never had to care — one process, one
// person — which is why this file exists and tools.test.js does not cover it.
import { describe, expect, test } from 'vitest'
import { handleMcpRequest } from '../src/http.js'
import { getState } from '../src/state.js'

const rpc = (method, params, id = 1) => new Request('https://gym.example/api/mcp', {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
})

const profile = (id, routine) => ({
  user: { id, name: id },
  state: { unit: 'kg', routines: [{ id: 'r-' + id, name: routine, ex: [] }], workouts: [] },
})

async function call(name, args, p) {
  const res = await handleMcpRequest(rpc('tools/call', { name, arguments: args }), p)
  expect(res.status).toBe(200)
  const body = await res.json()
  return JSON.parse(body.result.content[0].text)
}

describe('handleMcpRequest', () => {
  test('answers initialize with the server instructions', async () => {
    const res = await handleMcpRequest(rpc('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    }), profile('a', 'Push'))
    const body = await res.json()
    expect(body.result.serverInfo.name).toBe('opengym')
    expect(body.result.instructions).toMatch(/read-only/i)
  })

  test('lists all eight tools, each marked read-only', async () => {
    const res = await handleMcpRequest(rpc('tools/list'), profile('a', 'Push'))
    const { result } = await res.json()
    expect(result.tools).toHaveLength(8)
    for (const t of result.tools) expect(t.annotations?.readOnlyHint).toBe(true)
  })

  test('reads the profile it was handed', async () => {
    const out = await call('list_routines', {}, profile('ana', 'Push day'))
    expect(out.routines.map(r => r.name)).toEqual(['Push day'])
  })

  test('concurrent requests for two people never see each other', async () => {
    const [a, b] = await Promise.all([
      call('list_routines', {}, profile('ana', 'Ana legs')),
      call('list_routines', {}, profile('ben', 'Ben arms')),
    ])
    expect(a.routines.map(r => r.name)).toEqual(['Ana legs'])
    expect(b.routines.map(r => r.name)).toEqual(['Ben arms'])
  })

  test('a profile that never synced reads as no state, not as someone else’s', async () => {
    const out = await call('list_routines', {}, { user: { id: 'new' }, state: null })
    expect(out.routines).toBeUndefined()
    expect(out.error).toMatch(/no synced state/)
  })

  test('the scope ends with the request', async () => {
    await call('list_routines', {}, profile('ana', 'Push'))
    // Outside any request the module falls back to its stdio modes; it must not still be
    // holding the last caller's data.
    let leaked
    try { leaked = getState() } catch { leaked = null }
    expect(JSON.stringify(leaked || {})).not.toContain('Push')
  })
})
