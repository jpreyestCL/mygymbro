import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The sync is what turns a lost save into a delayed one. What has to hold: it does nothing
// unless switched on, it reads the state when it runs (so a run queued on finish includes the
// workout just logged), runs never overlap, and the throttle only applies to unforced runs.

const saves = []
const calls = []
let release = null
vi.mock('./native.js', () => ({
  healthDeleteWorkouts: vi.fn(async ids => { calls.push(['delete', ids]); return ids.length }),
  healthSaveWorkouts: vi.fn(async items => {
    saves.push(items.map(i => i.id))
    calls.push(['save', items.map(i => i.id)])
    if (release) await new Promise(r => { release = r })
    return { denied: false, results: items.map(i => ({ id: i.id, status: 'saved' })) }
  }),
}))

const { syncHealthWorkouts, resetHealthSync, SYNC_THROTTLE_MS } = await import('./health-sync.js')

const now = Date.now()
const workout = id => ({ id, start: now - 3600e3, end: now - 3000e3, entries: [{ id: 'x', sets: [{ done: true }] }] })

beforeEach(() => { saves.length = 0; calls.length = 0; release = null; resetHealthSync() })
afterEach(() => vi.clearAllMocks())

describe('syncHealthWorkouts', () => {
  it('does nothing while the setting is off', async () => {
    expect(await syncHealthWorkouts(() => ({ healthWorkouts: false, workouts: [workout('a')] }), { force: true })).toBeNull()
    expect(await syncHealthWorkouts(() => ({ workouts: [workout('a')] }), { force: true })).toBeNull()
    expect(saves).toEqual([])
  })

  it('sends the whole back-fill window, read when the run starts', async () => {
    const S = { healthWorkouts: true, workouts: [workout('a')] }
    const run = syncHealthWorkouts(() => S, { force: true })
    S.workouts.push(workout('b'))   // logged after the request, before the run
    await run
    expect(saves).toEqual([['a', 'b']])
  })

  it('chains runs instead of overlapping them', async () => {
    release = () => {}
    const S = { healthWorkouts: true, workouts: [workout('a')] }
    const first = syncHealthWorkouts(() => S, { force: true })
    await Promise.resolve()
    S.workouts.push(workout('b'))
    const second = syncHealthWorkouts(() => S, { force: true })
    await new Promise(r => setTimeout(r, 0))
    expect(saves).toEqual([['a']])   // second has not started while first is in flight
    release()
    release = null
    await first
    await second
    expect(saves).toEqual([['a'], ['a', 'b']])
  })

  it('throttles unforced runs but never a forced one', async () => {
    const S = { healthWorkouts: true, workouts: [workout('a')] }
    await syncHealthWorkouts(() => S, { now })
    await syncHealthWorkouts(() => S, { now: now + 1000 })
    expect(saves.length).toBe(1)
    await syncHealthWorkouts(() => S, { force: true, now: now + 2000 })
    expect(saves.length).toBe(2)
    await syncHealthWorkouts(() => S, { now: now + 2000 + SYNC_THROTTLE_MS })
    expect(saves.length).toBe(3)
  })

  it('skips the native call when nothing in the window is sendable', async () => {
    expect(await syncHealthWorkouts(() => ({ healthWorkouts: true, workouts: [] }), { force: true })).toBeNull()
    expect(saves).toEqual([])
  })

  it('removes tombstoned workouts from Health before saving, every run', async () => {
    const S = { healthWorkouts: true, workouts: [workout('a')], deletedWorkouts: [{ id: 'gone', t: now - 1000 }] }
    await syncHealthWorkouts(() => S, { force: true })
    await syncHealthWorkouts(() => S, { force: true })
    expect(calls).toEqual([['delete', ['gone']], ['save', ['a']], ['delete', ['gone']], ['save', ['a']]])
  })

  it('still deletes when nothing is left to save', async () => {
    const S = { healthWorkouts: true, workouts: [], deletedWorkouts: [{ id: 'gone', t: now - 1000 }] }
    await syncHealthWorkouts(() => S, { force: true })
    expect(calls).toEqual([['delete', ['gone']]])
  })
})
