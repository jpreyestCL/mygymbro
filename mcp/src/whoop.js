/* WHOOP tools — recovery, sleep, strain and WHOOP-tracked activities, and the one that is the
 * reason this exists: training_vs_recovery, which lines each day's gym session up against that
 * morning's recovery and the night before it.
 *
 * The data comes from a reader the api hands in per request (api/whoop.js → readerFor), already
 * bound to the profile and holding no token the tools can see. Over stdio there is no reader:
 * these tools then say how to get one rather than pretending the person has no WHOOP data.
 *
 * Dates are the thing to get right here. WHOOP keys everything by instants with an offset; the
 * app keys a workout by the local calendar date it was done on (w.d). The bridge is the SLEEP:
 * a night's sleep belongs to the morning it ended on, its recovery is that morning's recovery,
 * and its cycle is that day's strain. A cycle's own `start` is no good on its own — WHOOP's docs
 * don't promise when in the night it begins, and a cycle that starts at 23:40 belongs to the
 * next day. Joining through the sleep sidesteps that; `fallbackDay` covers a cycle or recovery
 * whose sleep is missing (no strap overnight), by shifting the start six hours forward, which
 * maps any evening start onto the next day and any small-hours start onto the same one.
 */
import { z } from 'zod'
import { getState, getWhoop } from './state.js'
import { workoutVolume, setsDone } from '../../frontend/src/lib/history.js'

const ISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const RANGE = {
  from: ISO.optional().describe('Inclusive start date YYYY-MM-DD. Defaults to 13 days before `to`.'),
  to: ISO.optional().describe('Inclusive end date YYYY-MM-DD. Defaults to today.'),
}
const MAX_SPAN_DAYS = 90
const DAY = 86_400_000

/* ---------- pure helpers (exported for tests) ---------- */

/** '+hh:mm' | '-hh:mm' | 'Z' → minutes east of UTC. Anything unreadable reads as UTC. */
export function offsetMinutes(tz) {
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(String(tz || ''))
  if (!m) return 0
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]))
}

/** The local calendar date of an instant, in the offset WHOOP recorded it with. */
export function localDate(iso, tz, shiftMs = 0) {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return new Date(t + offsetMinutes(tz) * 60_000 + shiftMs).toISOString().slice(0, 10)
}

/** Local HH:MM of an instant. */
export function localTime(iso, tz) {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return new Date(t + offsetMinutes(tz) * 60_000).toISOString().slice(11, 16)
}

/** The day a cycle or recovery belongs to when no sleep says so — see the header. */
export const fallbackDay = (startIso, tz) => localDate(startIso, tz, 6 * 3_600_000)

const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10)

/** Resolve {from,to} to a validated inclusive date window. `today` is injectable for tests. */
export function resolveRange({ from, to } = {}, today = new Date().toISOString().slice(0, 10)) {
  // UTC "today" lags the local date east of Greenwich; one day of slack keeps this morning's
  // recovery in a default window everywhere. A window running a day into the future is harmless.
  const end = to || addDays(today, 1)
  const start = from || addDays(end, -13)
  if (start > end) throw Object.assign(new Error(`from (${start}) is after to (${end})`), { code: 'EINVAL' })
  const span = Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1
  if (span > MAX_SPAN_DAYS) throw Object.assign(new Error(`at most ${MAX_SPAN_DAYS} days per call — narrow from/to`), { code: 'EINVAL' })
  // What to ask WHOOP for: a day wider on both sides, since the night that belongs to `start`
  // began the evening before it, and offsets move instants across midnight.
  return { from: start, to: end, query: { start: addDays(start, -1) + 'T00:00:00.000Z', end: addDays(end, 2) + 'T00:00:00.000Z' } }
}

const round = (n, d = 0) => (n == null || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 10 ** d) / 10 ** d)
const hours = ms => round((Number(ms) || 0) / 3_600_000, 2)
const minutes = ms => round((Number(ms) || 0) / 60_000, 0)
const kcal = kj => round(Number(kj) / 4.184, 0)
const scored = r => (r && r.score_state === 'SCORED' && r.score ? r.score : null)
const mean = xs => { const v = xs.filter(x => x != null); return v.length ? round(v.reduce((a, b) => a + b, 0) / v.length, 1) : null }

export function sleepView(s) {
  const sc = scored(s)
  const st = sc?.stage_summary || {}
  const asleep = sc ? (st.total_light_sleep_time_milli || 0) + (st.total_slow_wave_sleep_time_milli || 0) + (st.total_rem_sleep_time_milli || 0) : null
  const need = sc?.sleep_needed
  return {
    date: localDate(s.end || s.start, s.timezone_offset),   // the morning it ended on
    nap: !!s.nap,
    bed: localTime(s.start, s.timezone_offset),
    wake: s.end ? localTime(s.end, s.timezone_offset) : null,
    scored: !!sc,
    hours_in_bed: sc ? hours(st.total_in_bed_time_milli) : null,
    hours_asleep: sc ? hours(asleep) : null,
    performance_pct: round(sc?.sleep_performance_percentage),
    efficiency_pct: round(sc?.sleep_efficiency_percentage, 1),
    consistency_pct: round(sc?.sleep_consistency_percentage),
    respiratory_rate: round(sc?.respiratory_rate, 1),
    stages_min: sc ? {
      awake: minutes(st.total_awake_time_milli), light: minutes(st.total_light_sleep_time_milli),
      deep: minutes(st.total_slow_wave_sleep_time_milli), rem: minutes(st.total_rem_sleep_time_milli),
    } : null,
    disturbances: sc ? (st.disturbance_count ?? null) : null,
    need_hours: need ? hours((need.baseline_milli || 0) + (need.need_from_sleep_debt_milli || 0) + (need.need_from_recent_strain_milli || 0) + (need.need_from_recent_nap_milli || 0)) : null,
  }
}

export function recoveryView(r, sleepById) {
  const sc = scored(r)
  const sl = sleepById.get(r.sleep_id)
  return {
    date: sl ? localDate(sl.end || sl.start, sl.timezone_offset) : (r._cycle ? fallbackDay(r._cycle.start, r._cycle.timezone_offset) : localDate(r.created_at, 'Z')),
    scored: !!sc,
    recovery_pct: round(sc?.recovery_score),
    hrv_ms: round(sc?.hrv_rmssd_milli, 1),
    resting_hr: round(sc?.resting_heart_rate),
    spo2_pct: round(sc?.spo2_percentage, 1),
    skin_temp_c: round(sc?.skin_temp_celsius, 1),
    calibrating: !!sc?.user_calibrating,
  }
}

export function cycleView(c, dayOfCycle) {
  const sc = scored(c)
  return {
    date: dayOfCycle.get(c.id) || fallbackDay(c.start, c.timezone_offset),
    in_progress: !c.end,
    strain: round(sc?.strain, 1),
    calories_kcal: sc ? kcal(sc.kilojoule) : null,
    avg_hr: round(sc?.average_heart_rate),
    max_hr: round(sc?.max_heart_rate),
  }
}

export function activityView(w) {
  const sc = scored(w)
  const z = sc?.zone_durations || {}
  return {
    id: w.id,
    sport: w.sport_name || null,
    date: localDate(w.start, w.timezone_offset),
    start: localTime(w.start, w.timezone_offset),
    duration_min: w.end ? minutes(Date.parse(w.end) - Date.parse(w.start)) : null,
    strain: round(sc?.strain, 1),
    avg_hr: round(sc?.average_heart_rate),
    max_hr: round(sc?.max_heart_rate),
    calories_kcal: sc ? kcal(sc.kilojoule) : null,
    distance_km: sc?.distance_meter ? round(sc.distance_meter / 1000, 2) : null,
    hr_zones_min: sc ? [z.zone_zero_milli, z.zone_one_milli, z.zone_two_milli, z.zone_three_milli, z.zone_four_milli, z.zone_five_milli].map(minutes) : null,
    _t: [Date.parse(w.start), Date.parse(w.end || w.start)],
  }
}

/** Which main (non-nap) sleep ended each cycle's night: cycle id → local date. */
export function daysOfCycles(sleeps) {
  const m = new Map()
  for (const s of sleeps) if (!s.nap && s.cycle_id != null) m.set(s.cycle_id, localDate(s.end || s.start, s.timezone_offset))
  return m
}

/**
 * The WHOOP activity a logged gym session was recorded as, if any: the one overlapping it most.
 * WHOOP's own detection and the phone's Health export both produce one, minutes apart from the
 * app's start/end — overlap, not equality, is the only test that holds.
 */
export function matchActivity(gym, activities) {
  if (!gym.start || !gym.end) return null
  let best = null, bestOverlap = 0
  for (const a of activities) {
    const ov = Math.min(gym.end, a._t[1]) - Math.max(gym.start, a._t[0])
    if (ov > bestOverlap) { best = a; bestOverlap = ov }
  }
  // Under five minutes of overlap is two different things that happened to touch.
  return bestOverlap >= 5 * 60_000 ? best : null
}

const strip = a => { const { _t, ...rest } = a; return rest }
const inRange = (d, r) => d && d >= r.from && d <= r.to
const byDate = (a, b) => (a.date || '').localeCompare(b.date || '')

/* ---------- reading ---------- */

function reader() {
  const w = getWhoop()
  if (!w) {
    throw Object.assign(new Error(
      'WHOOP is not connected for this profile. In the My Gym Bro app open Settings → WHOOP and connect it, then ask again. ' +
      '(Over a local stdio connection WHOOP is never available — it needs the hosted connector.)'), { code: 'WHOOP_NOT_CONNECTED' })
  }
  return w
}

async function sleepsAndRecoveries(w, range) {
  const [sleeps, recs, cycles] = await Promise.all([w.sleeps(range.query), w.recoveries(range.query), w.cycles(range.query)])
  const sleepById = new Map(sleeps.map(s => [s.id, s]))
  const cycleById = new Map(cycles.map(c => [c.id, c]))
  for (const r of recs) r._cycle = cycleById.get(r.cycle_id) || null
  return { sleeps, recs, cycles, sleepById }
}

/* ---------- tools ---------- */

export const whoopRecovery = {
  name: 'whoop_recovery',
  description: 'WHOOP recovery per day from the person\'s WHOOP strap: recovery % (0–100; green ≥67, yellow 34–66, red ≤33), HRV (rMSSD, ms), resting heart rate, SpO2 and skin temperature. Each day is the morning the recovery was measured, as a local date. Includes the period averages.',
  schema: RANGE,
  handler: async (params) => {
    const range = resolveRange(params)
    const { recs, sleepById } = await sleepsAndRecoveries(reader(), range)
    const days = recs.map(r => recoveryView(r, sleepById)).filter(d => inRange(d.date, range)).sort(byDate)
    return {
      from: range.from, to: range.to, days,
      averages: { recovery_pct: mean(days.map(d => d.recovery_pct)), hrv_ms: mean(days.map(d => d.hrv_ms)), resting_hr: mean(days.map(d => d.resting_hr)) },
    }
  },
}

export const whoopSleep = {
  name: 'whoop_sleep',
  description: 'WHOOP sleep per night: bed and wake time (local), hours asleep vs in bed, hours WHOOP said were needed, sleep performance / efficiency / consistency %, stage minutes (light, deep, REM, awake), respiratory rate and disturbances. A night is dated by the morning it ended. Naps are left out unless include_naps is true.',
  schema: { ...RANGE, include_naps: z.boolean().optional().describe('Include naps as separate entries. Default false.') },
  handler: async ({ include_naps, ...params }) => {
    const range = resolveRange(params)
    const sleeps = await reader().sleeps(range.query)
    const nights = sleeps.map(sleepView).filter(s => inRange(s.date, range) && (include_naps || !s.nap)).sort(byDate)
    const main = nights.filter(n => !n.nap)
    return {
      from: range.from, to: range.to, nights,
      averages: { hours_asleep: mean(main.map(n => n.hours_asleep)), performance_pct: mean(main.map(n => n.performance_pct)) },
    }
  },
}

export const whoopStrain = {
  name: 'whoop_strain',
  description: 'WHOOP day strain (0–21 scale, cardiovascular load for the whole day), calories and average / max heart rate, one entry per WHOOP day, dated by local calendar date. in_progress marks today\'s still-open day.',
  schema: RANGE,
  handler: async (params) => {
    const range = resolveRange(params)
    const w = reader()
    const [cycles, sleeps] = await Promise.all([w.cycles(range.query), w.sleeps(range.query)])
    const dayOf = daysOfCycles(sleeps)
    const days = cycles.map(c => cycleView(c, dayOf)).filter(d => inRange(d.date, range)).sort(byDate)
    return { from: range.from, to: range.to, days, average_strain: mean(days.filter(d => !d.in_progress).map(d => d.strain)) }
  },
}

export const whoopWorkouts = {
  name: 'whoop_workouts',
  description: 'Activities WHOOP recorded (its own detection, manual entries, and workouts the app exported via Apple Health): sport, local date and start time, duration, strain, heart rate, calories, distance and minutes in each heart-rate zone (zones 0–5). gym_workout_id names the matching session in the gym log when the times overlap.',
  schema: RANGE,
  handler: async (params) => {
    const range = resolveRange(params)
    const acts = (await reader().workouts(range.query)).map(activityView).filter(a => inRange(a.date, range)).sort(byDate)
    const S = getState()
    const gym = (S?.workouts || []).filter(g => inRange(g.d, range))
    const matched = new Map()
    for (const g of gym) { const a = matchActivity(g, acts); if (a) matched.set(a.id, g.id) }
    return { from: range.from, to: range.to, activities: acts.map(a => ({ ...strip(a), gym_workout_id: matched.get(a.id) || null })) }
  },
}

export const trainingVsRecovery = {
  name: 'training_vs_recovery',
  description: 'The gym log and WHOOP side by side, one row per calendar day: that morning\'s recovery %, HRV and resting HR, the night\'s sleep, the day\'s strain, every gym session logged that day (routine, sets, volume in the profile\'s unit, duration, PRs, and the WHOOP strain of that session when WHOOP recorded it) and any other WHOOP activities. The summary compares recovery on training vs rest days and the morning after training. Use this for questions that connect how someone trained with how they recovered or slept.',
  schema: RANGE,
  handler: async (params) => {
    const range = resolveRange(params)
    const w = reader()
    const [{ recs, cycles, sleeps, sleepById }, rawActs] = await Promise.all([sleepsAndRecoveries(w, range), w.workouts(range.query)])
    const S = getState()
    const unit = S?.unit || 'kg'
    const dayOf = daysOfCycles(sleeps)
    const rec = new Map(recs.map(r => recoveryView(r, sleepById)).map(r => [r.date, r]))
    const night = new Map(sleeps.filter(s => !s.nap).map(sleepView).map(s => [s.date, s]))
    const strain = new Map(cycles.map(c => cycleView(c, dayOf)).map(c => [c.date, c]))
    const acts = rawActs.map(activityView)
    const gymByDay = new Map()
    for (const g of (S?.workouts || [])) if (inRange(g.d, range)) (gymByDay.get(g.d) || gymByDay.set(g.d, []).get(g.d)).push(g)

    const used = new Set()
    const days = []
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
      const r = rec.get(d), n = night.get(d), c = strain.get(d)
      const gym = (gymByDay.get(d) || []).map(g => {
        const a = matchActivity(g, acts)
        if (a) used.add(a.id)
        return {
          id: g.id || null, routine: g.name || null, sets_done: setsDone(g), volume: workoutVolume(g, S),
          duration_min: g.start && g.end ? minutes(g.end - g.start) : null, prs: (g.prs || []).length,
          whoop_strain: a?.strain ?? null, avg_hr: a?.avg_hr ?? null,
        }
      })
      const other = acts.filter(a => a.date === d && !used.has(a.id)).map(a => ({ sport: a.sport, start: a.start, duration_min: a.duration_min, strain: a.strain }))
      // Rows with nothing on either side are noise in a 90-day window; days are still contiguous
      // enough to read because every row carries its date.
      if (!r && !n && !c && !gym.length && !other.length) continue
      days.push({
        date: d,
        recovery_pct: r?.recovery_pct ?? null, hrv_ms: r?.hrv_ms ?? null, resting_hr: r?.resting_hr ?? null,
        sleep_hours: n?.hours_asleep ?? null, sleep_performance_pct: n?.performance_pct ?? null,
        day_strain: c?.strain ?? null,
        gym, other_activities: other,
      })
    }

    const trained = days.filter(d => d.gym.length)
    const rest = days.filter(d => !d.gym.length)
    const dayAfter = trained.map(d => rec.get(addDays(d.date, 1))?.recovery_pct ?? null)
    return {
      from: range.from, to: range.to, unit,
      summary: {
        training_days: trained.length,
        rest_days_with_data: rest.length,
        avg_recovery_on_training_days: mean(trained.map(d => d.recovery_pct)),
        avg_recovery_on_rest_days: mean(rest.map(d => d.recovery_pct)),
        avg_recovery_morning_after_training: mean(dayAfter),
        avg_sleep_hours_before_training: mean(trained.map(d => d.sleep_hours)),
      },
      days,
    }
  },
}

export const WHOOP_TOOLS = [whoopRecovery, whoopSleep, whoopStrain, whoopWorkouts, trainingVsRecovery]
