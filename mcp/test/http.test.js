// The HTTP transport serves every profile from one process, so the property that matters is
// isolation: a request answers from the profile it was given, never from another request's,
// even when both are in flight at once. The stdio server never had to care — one process, one
// person — which is why this file exists and tools.test.js does not cover it.
import { describe, expect, test } from 'vitest'
import { handleMcpRequest } from '../src/http.js'
import { getState } from '../src/state.js'
import { createMcpRoutine, mergeRoutineWrites } from '../src/routine-writes.js'
import { applyRoutineSync } from '../../frontend/src/lib/routine-sync.js'
import { buildSets } from '../../frontend/src/lib/history.js'
import { randomUUID } from 'node:crypto'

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
  test('takes a request_id with the shape of a UUID, whatever its version digits', async () => {
    const saved = []
    const res = await handleMcpRequest(rpc('tools/call', { name: 'create_routine', arguments: {
      request_id: '12345678-1234-1234-1234-123456789012', name: 'Legs',
      exercises: [{ exercise_id: 'f0002', mode: 'reps', sets: 3, reps: 8 }],
    } }), { ...profile('a', 'Push'), saveRoutine: async args => { saved.push(args); return { ok: true } } })
    expect((await res.json()).result.isError).toBeUndefined()
    expect(saved).toHaveLength(1)
  })

  test('answers initialize with the server instructions', async () => {
    const res = await handleMcpRequest(rpc('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    }), profile('a', 'Push'))
    const body = await res.json()
    expect(body.result.serverInfo.name).toBe('opengym')
    expect(body.result.instructions).toMatch(/read-only/i)
  })

  test('lists catalog search, gym-log and WHOOP tools as read-only when there is no write handler', async () => {
    const res = await handleMcpRequest(rpc('tools/list'), profile('a', 'Push'))
    const { result } = await res.json()
    expect(result.tools).toHaveLength(14)
    for (const t of result.tools) expect(t.annotations?.readOnlyHint).toBe(true)
    expect(result.tools.filter(t => t.annotations?.openWorldHint).map(t => t.name).sort())
      .toEqual(['training_vs_recovery', 'whoop_recovery', 'whoop_sleep', 'whoop_strain', 'whoop_workouts'])
  })

  test('searches the signed-in profile’s custom exercises without exposing them to another profile', async () => {
    const own = profile('ana', 'Push')
    own.state.customEx = [{ id: 'custom-press', n: 'Ana custom bench press', bp: 'chest', eq: 'dumbbell' }]
    const [a, b] = await Promise.all([
      call('search_exercises', { query: 'ana custom' }, own),
      call('search_exercises', { query: 'ana custom' }, profile('ben', 'Pull')),
    ])
    expect(a.exercises).toMatchObject([{ id: 'custom-press' }])
    expect(b.exercises).toEqual([])
  })

  test('creates, schedules and retries through the hosted transport; invalid requests never reach storage', async () => {
    const p = profile('ana', 'Push')
    p.state.customEx = [{ id: 'custom-press', n: 'Press', bp: 'chest' }]
    p.state.dayPlan = { '2026-12-14': 'r-ana' }
    p.saveRoutine = args => createMcpRoutine(p.state, args, 'claude', 'https://gym.example').result
    const args = {
      request_id: randomUUID(), name: 'Moderate push', date: '2026-12-14',
      exercises: [{ exercise_id: 'custom-press', mode: 'reps', sets: 3, reps: 8, weight: 100, weight_unit: 'lb', rest_seconds: 75 }],
    }
    const { result } = await (await handleMcpRequest(rpc('tools/list'), p)).json()
    expect(result.tools.find(t => t.name === 'create_routine')?.annotations).toMatchObject({
      readOnlyHint: false, destructiveHint: true, idempotentHint: true,
    })
    const create = params => handleMcpRequest(rpc('tools/call', { name: 'create_routine', arguments: params }), p)
      .then(res => res.json()).then(body => body.result)
    expect((await create(args)).content[0].text).toMatch(/^PLAN_CONFLICT:/)
    const approved = { ...args, replace_routine_id: 'r-ana' }
    expect((await create({ ...approved, date: '2026-02-30' })).isError).toBe(true)
    expect((await create({ ...approved, exercises: [{ ...args.exercises[0], weight_unit: undefined }] })).isError).toBe(true)
    expect((await create({ ...approved, exercises: [{ ...args.exercises[0], exercise_id: 'not-real' }] })).content[0].text).toMatch(/^UNKNOWN_EXERCISE:/)
    expect(p.state.routines).toHaveLength(1)

    const out = await call('create_routine', approved, p)
    const retry = await call('create_routine', approved, p)
    expect(retry).toEqual(out)
    expect((await create({ ...approved, name: 'Changed plan' })).content[0].text).toMatch(/^REQUEST_ID_REUSED:/)
    expect(out).toMatchObject({
      scheduled_date: args.date,
      routine_url: 'https://gym.example/#/plan/r/' + out.routine_id,
    })
    expect(p.state.dayPlan[args.date]).toBe(out.routine_id)
    expect(p.state.routines).toHaveLength(2)
    const saved = p.state.routines[1]
    expect(saved.ex[0]).toMatchObject({ sets: 3, reps: 8, weight: 45.36, restSec: 75 })
    expect(buildSets({ ...p.state, exWeights: { 'custom-press': { w: 70 } } }, saved.ex[0], { prescribed: true })[0])
      .toMatchObject({ r: 8, w: 45.36 })
    expect(p.state.workouts).toEqual([])
  })

  test('merges the current routine and plan into an older device without losing local changes', () => {
    const original = profile('ana', 'Push').state
    original.customEx = [{ id: 'c1', n: 'Custom press', bp: 'chest' }]
    const current = structuredClone(original)
    const args = { request_id: randomUUID(), name: 'Extra push', date: '2026-12-14',
      exercises: [{ exercise_id: 'c1', mode: 'reps', sets: 3, reps: 10 }] }
    const { result } = createMcpRoutine(current, args, 'claude', 'https://gym.example')
    current.routines[1].name = 'Renamed'
    const old = { ...structuredClone(original), workouts: [{ id: 'offline' }], active: { id: 'active-local' } }
    const incoming = structuredClone(old)
    const patch = mergeRoutineWrites(incoming, current)
    expect(incoming.routines[1].name).toBe('Renamed')
    expect(incoming.dayPlan[args.date]).toBe(result.routine_id)
    expect(incoming.workouts).toEqual(old.workouts)
    expect(applyRoutineSync(old, patch)).toBe(true)
    expect(old.active.id).toBe('active-local')
    expect(applyRoutineSync(old, patch)).toBe(false)

    current.routines.pop()
    delete current.dayPlan[args.date]
    const unseen = structuredClone(original)
    mergeRoutineWrites(unseen, current)
    expect(unseen.routines).toEqual(original.routines)
    expect(unseen.dayPlan[args.date]).toBeUndefined()
    const known = { ...structuredClone(original), _mcpRoutineRevision: 1 }
    expect(mergeRoutineWrites(known, current)).toBeNull()
  })

  test('a WHOOP tool reads through the reader handed in with the profile, and only that one', async () => {
    const reader = who => ({
      cycles: async () => [], sleeps: async () => [], workouts: async () => [],
      recoveries: async () => [{ cycle_id: 1, sleep_id: null, created_at: '2026-12-08T10:00:00.000Z', score_state: 'SCORED', score: { recovery_score: who === 'ana' ? 90 : 20 } }],
    })
    const args = { from: '2026-12-08', to: '2026-12-08' }
    const [a, b] = await Promise.all([
      call('whoop_recovery', args, { ...profile('ana', 'x'), whoop: reader('ana') }),
      call('whoop_recovery', args, { ...profile('ben', 'x'), whoop: reader('ben') }),
    ])
    expect(a.days[0].recovery_pct).toBe(90)
    expect(b.days[0].recovery_pct).toBe(20)
  })

  test('a WHOOP tool without a connection is a tool error that says what to do', async () => {
    const res = await handleMcpRequest(rpc('tools/call', { name: 'whoop_sleep', arguments: {} }), profile('a', 'Push'))
    const body = await res.json()
    expect(body.result.isError).toBe(true)
    expect(body.result.content[0].text).toMatch(/^WHOOP_NOT_CONNECTED: .*Settings → WHOOP/)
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
