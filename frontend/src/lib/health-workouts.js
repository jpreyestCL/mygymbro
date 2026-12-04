// Which finished workouts go to Apple Health, and in what shape.
//
// Health — and through it WHOOP, which has no write API of its own but imports workouts from
// Health and scores strain from its own heart-rate data over the window — needs only "a
// strength session, from here to here". So this sends the time window and the routine name,
// nothing about sets or weights: those stay in this app, and WHOOP's import ignores them.
//
// Pure functions of a workout record, so the rules about what counts are testable without a
// phone. The native side (HealthPlugin.swift) re-checks the same bounds, because it is the
// last line before a bad window becomes a day of bogus strain on someone's wrist.

import { modeForEntry } from './workout-model.js'

const DAY = 86400000

/** Matches maxWorkoutSeconds in HealthPlugin.swift. */
export const MAX_WORKOUT_MS = 6 * 3600 * 1000

/** How far back switching the setting on reaches. WHOOP itself back-fills 30 days. */
export const BACKFILL_DAYS = 30

const isTime = n => typeof n === 'number' && Number.isFinite(n) && n > 0

/**
 * The Health payload for one finished workout, or null when it should not be sent.
 *
 * Not sent: a record with no real start/end (CSV imports from other apps carry only a date,
 * and a midnight-to-midnight guess would be invented data), a window that is empty or longer
 * than MAX_WORKOUT_MS (a session left running overnight), and a session with nothing done in
 * it — "finish anyway" on an empty workout is not training.
 */
export function toHealthWorkout(w) {
  if (!w || w.id == null || w.id === '') return null
  if (!isTime(w.start) || !isTime(w.end)) return null
  const span = w.end - w.start
  if (!(span > 0) || span > MAX_WORKOUT_MS) return null
  const worked = (w.entries || []).filter(e => (e.sets || []).some(s => s && s.done))
  if (!worked.length) return null
  return {
    // Health keeps this as HKMetadataKeyExternalUUID, which must be a string; it is what lets
    // the native side skip a workout it already saved.
    id: String(w.id),
    start: new Date(w.start).toISOString(),
    end: new Date(w.end).toISOString(),
    name: typeof w.name === 'string' ? w.name : '',
    // A session of nothing but cardio goes to Health as cardio: labelled strength training,
    // a rowing session would reach WHOOP as weight training. Anything with a lift in it — or
    // an entry whose mode cannot be told — stays strength, which is what this app is for.
    kind: worked.every(e => modeForEntry(e) === 'cardio') ? 'cardio' : 'strength',
  }
}

/** Every sendable workout that ended within the last `days`, oldest first. */
export function healthBackfill(S, now = Date.now(), days = BACKFILL_DAYS) {
  const since = now - days * DAY
  return (S?.workouts || [])
    .filter(w => isTime(w?.end) && w.end >= since && w.end <= now)
    .sort((a, b) => a.end - b.end)
    .map(toHealthWorkout)
    .filter(Boolean)
}

/**
 * Tally a saveWorkouts() answer for a one-line toast. `unknown` is a call that produced no
 * answer at all (the plugin threw) — it must not read as success.
 */
export function summarizeHealthSave(res) {
  const out = { saved: 0, existing: 0, failed: 0, denied: !!res?.denied, unknown: !res }
  for (const r of res?.results || []) {
    if (r.status === 'saved') out.saved++
    else if (r.status === 'exists') out.existing++
    else out.failed++
  }
  return out
}
