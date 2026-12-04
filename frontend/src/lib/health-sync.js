// Keeps Apple Health caught up with the training log, when the user switched that on.
//
// A single fire-and-forget save on finishing a workout is not enough: the save can fail, the
// app can be killed mid-save, and a workout finished on the web never passes through the
// phone at all. So every run re-sends the whole back-fill window, and the native side skips
// what is already there (HKMetadataKeyExternalUUID, plus a sync identifier as backstop). That
// makes this idempotent, and makes "retry" simply "run it again".
//
// Deletions ride the same run: every tombstone in the profile (see healthDeletions) is removed
// from Health first, so a workout deleted on the web, or a delete that failed, is caught up
// the same way a save is.
//
// Runs are chained rather than overlapped, and each reads the state when it actually starts,
// so a sync requested on finish includes the workout just pushed even if an earlier run was
// still in flight.

import { healthBackfill, healthDeletions } from './health-workouts.js'
import { healthSaveWorkouts, healthDeleteWorkouts } from './native.js'

/** Unforced runs (launch, returning to the foreground) at most this often. */
export const SYNC_THROTTLE_MS = 10 * 60 * 1000

let tail = Promise.resolve(null)
let last = 0

/**
 * Queue a sync. `getS` is called when the run starts, not now. Resolves to the native answer
 * (see healthSaveWorkouts), or null when there was nothing to do. Never rejects.
 */
export function syncHealthWorkouts(getS, { force = false, now = Date.now() } = {}) {
  if (!force && now - last < SYNC_THROTTLE_MS) return tail
  last = now
  tail = tail.then(async () => {
    const S = getS()
    if (!S?.healthWorkouts) return null
    const gone = healthDeletions(S)
    if (gone.length) await healthDeleteWorkouts(gone)
    const items = healthBackfill(S)
    return items.length ? healthSaveWorkouts(items) : null
  }).catch(() => null)
  return tail
}

/** For tests: forget the throttle and any queued run. */
export function resetHealthSync() {
  tail = Promise.resolve(null)
  last = 0
}
