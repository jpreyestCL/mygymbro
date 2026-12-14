// The WHOOP tools: dating WHOOP's instants onto the gym log's calendar days, and joining the two.
// The failure mode worth pinning is silent: a night dated one day off makes "recovery before
// leg day" quietly mean the wrong morning, and nothing about the output looks broken.
import { describe, test, expect } from 'vitest'
import { withProfile } from '../src/state.js'
import {
  offsetMinutes, localDate, fallbackDay, resolveRange, matchActivity, activityView,
  WHOOP_TOOLS,
} from '../src/whoop.js'

const tool = Object.fromEntries(WHOOP_TOOLS.map(t => [t.name, t.handler]))

// Chile in summer: UTC-3. A night from 23:30 Sunday to 07:10 Monday, local.
const TZ = '-03:00'
const sleep = (id, cycle, startUtc, endUtc, over = {}) => ({
  id, cycle_id: cycle, start: startUtc, end: endUtc, timezone_offset: TZ, nap: false, score_state: 'SCORED',
  score: {
    stage_summary: { total_in_bed_time_milli: 8 * 3.6e6, total_awake_time_milli: 0.5 * 3.6e6, total_light_sleep_time_milli: 4 * 3.6e6, total_slow_wave_sleep_time_milli: 1.5 * 3.6e6, total_rem_sleep_time_milli: 2 * 3.6e6, disturbance_count: 7 },
    sleep_needed: { baseline_milli: 7.5 * 3.6e6, need_from_sleep_debt_milli: 0.5 * 3.6e6, need_from_recent_strain_milli: 0, need_from_recent_nap_milli: 0 },
    respiratory_rate: 15.2, sleep_performance_percentage: 91, sleep_efficiency_percentage: 93.75, sleep_consistency_percentage: 80,
  },
  ...over,
})
const cycle = (id, startUtc, endUtc, strain) => ({ id, start: startUtc, end: endUtc, timezone_offset: TZ, score_state: 'SCORED', score: { strain, kilojoule: 8368, average_heart_rate: 70, max_heart_rate: 160 } })
const recovery = (cycleId, sleepId, pct) => ({ cycle_id: cycleId, sleep_id: sleepId, score_state: 'SCORED', score: { recovery_score: pct, hrv_rmssd_milli: 55.5, resting_heart_rate: 52, spo2_percentage: 96, skin_temp_celsius: 33.2, user_calibrating: false } })

// Two nights. Sunday→Monday (Monday's recovery 82%), Monday→Tuesday (Tuesday's recovery 30%).
const SLEEPS = [
  sleep('s-mon', 1, '2026-12-07T02:30:00.000Z', '2026-12-07T10:10:00.000Z'),   // 23:30 Sun → 07:10 Mon local
  sleep('s-tue', 2, '2026-12-08T03:15:00.000Z', '2026-12-08T09:40:00.000Z'),   // 00:15 → 06:40 Tue local
  sleep('nap', 2, '2026-12-08T18:00:00.000Z', '2026-12-08T18:40:00.000Z', { nap: true }),
]
const CYCLES = [
  cycle(1, '2026-12-07T02:30:00.000Z', '2026-12-08T03:15:00.000Z', 14.2),
  cycle(2, '2026-12-08T03:15:00.000Z', null, 6.1),
]
const RECS = [recovery(1, 's-mon', 82), recovery(2, 's-tue', 30)]
// WHOOP recorded Monday's gym session (local 18:05–19:20) as a strength activity.
const ACTS = [{
  id: 'a1', sport_name: 'weightlifting', start: '2026-12-07T21:05:00.000Z', end: '2026-12-07T22:20:00.000Z', timezone_offset: TZ, score_state: 'SCORED',
  score: { strain: 9.8, average_heart_rate: 118, max_heart_rate: 171, kilojoule: 1255.2, zone_durations: { zone_zero_milli: 0, zone_one_milli: 6e5, zone_two_milli: 1.8e6, zone_three_milli: 1.2e6, zone_four_milli: 6e5, zone_five_milli: 0 } },
}, {
  id: 'a2', sport_name: 'running', start: '2026-12-08T11:00:00.000Z', end: '2026-12-08T11:30:00.000Z', timezone_offset: TZ, score_state: 'SCORED',
  score: { strain: 8.1, average_heart_rate: 150, max_heart_rate: 175, kilojoule: 1500, distance_meter: 5020, zone_durations: {} },
}]

const STATE = {
  unit: 'kg',
  workouts: [{
    id: 'w1', d: '2026-12-07', name: 'Leg Day', start: Date.parse('2026-12-07T21:00:00.000Z'), end: Date.parse('2026-12-07T22:15:00.000Z'),
    entries: [{ id: '0739', sets: [{ w: 100, r: 5, done: true }, { w: 100, r: 5, done: true }] }], prs: [{}],
  }],
}

function fakeReader() {
  const calls = []
  const rec = name => async q => { calls.push([name, q]); return { cycles: CYCLES, recoveries: RECS, sleeps: SLEEPS, workouts: ACTS }[name] }
  return { calls, reader: { cycles: rec('cycles'), recoveries: rec('recoveries'), sleeps: rec('sleeps'), workouts: rec('workouts') } }
}
const run = (name, params, whoop = fakeReader().reader) =>
  withProfile({ user: { id: 'u1' }, state: STATE, whoop }, () => tool[name](params))
const RANGE = { from: '2026-12-07', to: '2026-12-08' }

describe('dating', () => {
  test('offsets parse, and anything unreadable is UTC', () => {
    expect(offsetMinutes('-03:00')).toBe(-180)
    expect(offsetMinutes('+05:30')).toBe(330)
    expect(offsetMinutes('Z')).toBe(0)
    expect(offsetMinutes(undefined)).toBe(0)
  })
  test('an instant reads as the local date WHOOP recorded it in, not the UTC one', () => {
    // 01:00 UTC on the 8th is still the evening of the 7th in Santiago.
    expect(localDate('2026-12-08T01:00:00.000Z', '-03:00')).toBe('2026-12-07')
  })
  test('the fallback puts an evening start on the next day and a small-hours start on the same one', () => {
    expect(fallbackDay('2026-12-07T02:40:00.000Z', TZ)).toBe('2026-12-07')   // 23:40 Sun local → Mon
    expect(fallbackDay('2026-12-07T04:10:00.000Z', TZ)).toBe('2026-12-07')   // 01:10 Mon local → Mon
  })
  test('ranges default to two weeks, widen the WHOOP query a day each side, and cap at 90 days', () => {
    const r = resolveRange({}, '2026-12-14')
    expect(r).toMatchObject({ from: '2026-12-02', to: '2026-12-15' })
    expect(resolveRange(RANGE).query).toEqual({ start: '2026-12-06T00:00:00.000Z', end: '2026-12-10T00:00:00.000Z' })
    expect(() => resolveRange({ from: '2026-01-01', to: '2026-12-01' })).toThrow(/90 days/)
    expect(() => resolveRange({ from: '2026-12-09', to: '2026-12-01' })).toThrow(/after/)
  })
})

describe('matching a gym session to the WHOOP activity it was recorded as', () => {
  const acts = ACTS.map(activityView)
  test('the overlapping activity wins', () => {
    expect(matchActivity(STATE.workouts[0], acts)?.id).toBe('a1')
  })
  test('a few minutes of touching is not a match', () => {
    const g = { start: Date.parse('2026-12-07T22:17:00.000Z'), end: Date.parse('2026-12-07T23:00:00.000Z') }
    expect(matchActivity(g, acts)).toBeNull()
  })
  test('a session without times matches nothing', () => {
    expect(matchActivity({ d: '2026-12-07' }, acts)).toBeNull()
  })
})

describe('tools', () => {
  test('recovery is dated by the morning its sleep ended', async () => {
    const r = await run('whoop_recovery', RANGE)
    expect(r.days.map(d => [d.date, d.recovery_pct])).toEqual([['2026-12-07', 82], ['2026-12-08', 30]])
    expect(r.averages.recovery_pct).toBe(56)
  })

  test('sleep: naps are left out unless asked for, and hours add up from the stages', async () => {
    const r = await run('whoop_sleep', RANGE)
    expect(r.nights.map(n => n.date)).toEqual(['2026-12-07', '2026-12-08'])
    expect(r.nights[0]).toMatchObject({ bed: '23:30', wake: '07:10', hours_asleep: 7.5, need_hours: 8, performance_pct: 91 })
    const withNaps = await run('whoop_sleep', { ...RANGE, include_naps: true })
    expect(withNaps.nights.filter(n => n.nap)).toHaveLength(1)
  })

  test('strain: each cycle lands on the day its night ended, and the open one is in progress', async () => {
    const r = await run('whoop_strain', RANGE)
    expect(r.days.map(d => [d.date, d.strain, d.in_progress])).toEqual([['2026-12-07', 14.2, false], ['2026-12-08', 6.1, true]])
    expect(r.days[0].calories_kcal).toBe(2000)
    expect(r.average_strain).toBe(14.2)   // today's unfinished day does not drag the average
  })

  test('activities name the gym session they overlap', async () => {
    const r = await run('whoop_workouts', RANGE)
    expect(r.activities.map(a => [a.sport, a.gym_workout_id])).toEqual([['weightlifting', 'w1'], ['running', null]])
    expect(r.activities[0]).toMatchObject({ start: '18:05', duration_min: 75, hr_zones_min: [0, 10, 30, 20, 10, 0] })
    expect(r.activities[1].distance_km).toBe(5.02)
    expect(r.activities[0]).not.toHaveProperty('_t')
  })

  test('training_vs_recovery lines both sides up by day', async () => {
    const r = await run('training_vs_recovery', RANGE)
    expect(r.unit).toBe('kg')
    const [mon, tue] = r.days
    expect(mon).toMatchObject({ date: '2026-12-07', recovery_pct: 82, sleep_hours: 7.5, day_strain: 14.2 })
    expect(mon.gym).toEqual([{ id: 'w1', routine: 'Leg Day', sets_done: 2, volume: 1000, duration_min: 75, prs: 1, whoop_strain: 9.8, avg_hr: 118 }])
    // The lifting activity is accounted for by the gym row; only the run is "other".
    expect(mon.other_activities).toEqual([])
    expect(tue.other_activities.map(a => a.sport)).toEqual(['running'])
    expect(r.summary).toMatchObject({
      training_days: 1, avg_recovery_on_training_days: 82, avg_recovery_on_rest_days: 30, avg_recovery_morning_after_training: 30,
    })
  })

  test('the WHOOP query covers the night before the window', async () => {
    const { calls, reader } = fakeReader()
    await run('whoop_recovery', RANGE, reader)
    expect(calls.every(([, q]) => q.start === '2026-12-06T00:00:00.000Z')).toBe(true)
  })

  test('without a connection every WHOOP tool says how to get one', async () => {
    for (const t of WHOOP_TOOLS) {
      await expect(withProfile({ user: { id: 'u1' }, state: STATE }, () => t.handler(RANGE)))
        .rejects.toMatchObject({ code: 'WHOOP_NOT_CONNECTED', message: expect.stringMatching(/Settings → WHOOP/) })
    }
  })

  test('unscored records read as nulls, not zeros', async () => {
    const pending = { ...fakeReader().reader, recoveries: async () => [{ cycle_id: 1, sleep_id: 's-mon', score_state: 'PENDING_SCORE' }] }
    const r = await run('whoop_recovery', RANGE, pending)
    expect(r.days[0]).toMatchObject({ date: '2026-12-07', scored: false, recovery_pct: null, hrv_ms: null })
  })
})
