// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

// resumeSync is what lets the phone see work done on the web without a relaunch — the Apple
// Health catch-up depends on it. What has to hold: a signed-out device never calls the server,
// an edit still waiting for its debounced push goes up BEFORE the pull (or the pull could
// replace it with older server data), and the pull itself keeps its rules — a newer server
// copy is adopted, a newer local one is not overwritten.

const calls = []
let server = null
vi.mock('../lib/api.js', () => ({
  API_BASE: '',
  clearAuthToken: () => {},
  api: vi.fn(async (path, opts = {}) => {
    const method = opts.method || 'GET'
    calls.push(`${method} ${path}`)
    if (path === '/api/data' && method === 'GET') return { state: server }
    if (path === '/api/data' && method === 'PUT') { server = JSON.parse(opts.body).state; return {} }
    return {}
  }),
}))
vi.mock('../lib/mobile.js', () => ({ MOBILE: false, nativeLoad: async () => null, nativeSave: async () => {}, syncReminder: async () => {} }))
vi.mock('../lib/exercises.js', () => ({ registerCustom: () => {} }))

const { useStore } = await import('./useStore.js')
const store = () => useStore.getState()

beforeEach(() => {
  calls.length = 0
  server = null
  localStorage.clear()
  store().setUser({ id: 'u1' })
  store().replaceState({ ...store().S, workouts: [{ id: 'local', d: '2026-12-01' }], _ts: 1 })
})

describe('resumeSync', () => {
  it('does nothing without a signed-in user', async () => {
    store().setUser(null)
    await store().resumeSync()
    expect(calls).toEqual([])
  })

  it('adopts a newer server copy — a workout logged on the web arrives', async () => {
    server = { workouts: [{ id: 'local', d: '2026-12-01' }, { id: 'from-web', d: '2026-12-02' }], _ts: Date.now() + 60000 }
    await store().resumeSync()
    expect(store().S.workouts.map(w => w.id)).toEqual(['local', 'from-web'])
  })

  it('pushes a pending edit before pulling, so the edit is not lost to older server data', async () => {
    server = { workouts: [{ id: 'local', d: '2026-12-01' }], _ts: 1 }
    store().update(s => { s.workouts.push({ id: 'just-now', d: '2026-12-03' }) })   // debounced push pending
    await store().resumeSync()
    expect(calls.slice(0, 2)).toEqual(['PUT /api/data', 'GET /api/data'])
    expect(store().S.workouts.map(w => w.id)).toEqual(['local', 'just-now'])
    expect(server.workouts.map(w => w.id)).toEqual(['local', 'just-now'])
  })

  it('does not overwrite newer local data with an older server copy', async () => {
    server = { workouts: [], _ts: 1 }
    store().replaceState({ ...store().S, _ts: Date.now() })
    await store().resumeSync()
    expect(store().S.workouts.map(w => w.id)).toEqual(['local'])
  })

  it('retries an offline edit before pulling, and never resurrects a workout deleted offline', async () => {
    // The last workout is deleted while offline: the push fails and leaves only a tombstone
    // and the gym_dirty flag behind. The server still has the workout.
    server = { workouts: [{ id: 'local', d: '2026-12-01' }], _ts: 1 }
    store().replaceState({ ...store().S, workouts: [], deletedWorkouts: [{ id: 'local', t: Date.now() }] })
    localStorage.setItem('gym_dirty', '1')
    await store().resumeSync()
    expect(calls[0]).toBe('PUT /api/data')
    expect(store().S.workouts).toEqual([])
    expect(server.workouts).toEqual([])
    expect(store().S.deletedWorkouts.map(x => x.id)).toEqual(['local'])
  })

  it('keeps a tombstone-only profile even when the push keeps failing', async () => {
    server = { workouts: [{ id: 'local', d: '2026-12-01' }], _ts: Date.now() + 60000 }
    const { api } = await import('../lib/api.js')
    api.mockImplementation(async (path, opts = {}) => {
      const method = opts.method || 'GET'
      calls.push(`${method} ${path}`)
      if (method === 'PUT') throw new Error('offline')
      return { state: server }
    })
    store().replaceState({ ...store().S, workouts: [], deletedWorkouts: [{ id: 'local', t: Date.now() }] })
    localStorage.setItem('gym_dirty', '1')
    await store().resumeSync()
    expect(store().S.workouts).toEqual([])
  })
})
