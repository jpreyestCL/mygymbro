import { describe, expect, it } from 'vitest'
import { toHealthWorkout, healthBackfill, summarizeHealthSave, MAX_WORKOUT_MS, BACKFILL_DAYS } from './health-workouts.js'

// What reaches Health reaches WHOOP, which turns the window into strain on someone's wrist.
// A wrong window is not a cosmetic bug there, and nothing in a browser can show it — so the
// rules about which sessions are sent live here.

const T0 = Date.UTC(2026, 11, 1, 18, 0, 0)
const MIN = 60000
const done = { done: true, w: 60, r: 8 }
const workout = over => ({
  id: 'w1', d: '2026-12-01', start: T0, end: T0 + 55 * MIN, name: 'Push',
  entries: [{ id: '0025', sets: [done] }],
  ...over,
})

describe('toHealthWorkout', () => {
  it('sends the window and name as ISO strings, with the id as a string', () => {
    expect(toHealthWorkout(workout())).toEqual({
      id: 'w1',
      start: '2026-12-01T18:00:00.000Z',
      end: '2026-12-01T18:55:00.000Z',
      name: 'Push',
      kind: 'strength',
    })
    // HKMetadataKeyExternalUUID must be a string, and older records may carry numeric ids.
    expect(toHealthWorkout(workout({ id: 42 })).id).toBe('42')
  })

  it('skips records without a real start and end (imports carry only a date)', () => {
    expect(toHealthWorkout(workout({ start: undefined }))).toBeNull()
    expect(toHealthWorkout(workout({ end: null }))).toBeNull()
    expect(toHealthWorkout(workout({ start: '2026-12-01' }))).toBeNull()
    expect(toHealthWorkout(workout({ end: NaN }))).toBeNull()
  })

  it('skips an empty or reversed window', () => {
    expect(toHealthWorkout(workout({ end: T0 }))).toBeNull()
    expect(toHealthWorkout(workout({ end: T0 - MIN }))).toBeNull()
  })

  it('skips a session left running for longer than the cap, but keeps one right at it', () => {
    expect(toHealthWorkout(workout({ end: T0 + MAX_WORKOUT_MS + 1 }))).toBeNull()
    expect(toHealthWorkout(workout({ end: T0 + MAX_WORKOUT_MS }))).not.toBeNull()
  })

  it('skips a workout finished with nothing checked off', () => {
    expect(toHealthWorkout(workout({ entries: [] }))).toBeNull()
    expect(toHealthWorkout(workout({ entries: [{ id: 'x', sets: [{ done: false, w: 60, r: 8 }] }] }))).toBeNull()
    expect(toHealthWorkout(workout({ entries: undefined }))).toBeNull()
  })

  it('skips a record without an id, since it could never be de-duplicated', () => {
    expect(toHealthWorkout(workout({ id: undefined }))).toBeNull()
    expect(toHealthWorkout(workout({ id: '' }))).toBeNull()
    expect(toHealthWorkout(null)).toBeNull()
  })

  it('labels a cardio-only session as cardio, and anything with a lift in it as strength', () => {
    const cardio = { id: 'row', sets: [{ done: true, min: 20 }] }
    const lift = { id: 'bench', sets: [done] }
    expect(toHealthWorkout(workout({ entries: [cardio] })).kind).toBe('cardio')
    expect(toHealthWorkout(workout({ entries: [cardio, lift] })).kind).toBe('strength')
    // Only what was done counts: a lift that was skipped does not make a run "strength".
    expect(toHealthWorkout(workout({ entries: [cardio, { id: 'bench', sets: [{ done: false, w: 60, r: 8 }] }] })).kind).toBe('cardio')
    expect(toHealthWorkout(workout({ entries: [{ id: 'run', target: { mode: 'cardio' }, sets: [{ done: true }] }] })).kind).toBe('cardio')
  })

  it('sends an empty name rather than a non-string one', () => {
    expect(toHealthWorkout(workout({ name: undefined })).name).toBe('')
  })
})

describe('healthBackfill', () => {
  const now = T0 + 2 * 3600 * 1000
  const day = 86400000

  it('reaches back BACKFILL_DAYS and returns oldest first', () => {
    const S = {
      workouts: [
        workout({ id: 'recent', start: now - 2 * day, end: now - 2 * day + 40 * MIN }),
        workout({ id: 'old', start: now - (BACKFILL_DAYS + 1) * day, end: now - (BACKFILL_DAYS + 1) * day + 40 * MIN }),
        workout({ id: 'older-recent', start: now - 10 * day, end: now - 10 * day + 40 * MIN }),
      ],
    }
    expect(healthBackfill(S, now).map(w => w.id)).toEqual(['older-recent', 'recent'])
  })

  it('drops the records toHealthWorkout would refuse', () => {
    const S = { workouts: [workout({ id: 'ok' }), workout({ id: 'imported', start: undefined }), workout({ id: 'empty', entries: [] })] }
    expect(healthBackfill(S, now).map(w => w.id)).toEqual(['ok'])
  })

  it('handles a profile with no workouts', () => {
    expect(healthBackfill({}, now)).toEqual([])
    expect(healthBackfill(undefined, now)).toEqual([])
  })
})

describe('summarizeHealthSave', () => {
  it('counts saved, already-present and failed sessions', () => {
    expect(summarizeHealthSave({
      denied: false,
      results: [{ status: 'saved' }, { status: 'saved' }, { status: 'exists' }, { status: 'invalid' }, { status: 'error' }],
    })).toEqual({ saved: 2, existing: 1, failed: 2, denied: false, unknown: false })
  })

  it('reports a denial and tolerates no answer at all', () => {
    expect(summarizeHealthSave({ denied: true, results: [] })).toEqual({ saved: 0, existing: 0, failed: 0, denied: true, unknown: false })
    // No answer at all (the plugin threw) must not be mistaken for "nothing needed saving".
    expect(summarizeHealthSave(null)).toEqual({ saved: 0, existing: 0, failed: 0, denied: false, unknown: true })
  })
})
