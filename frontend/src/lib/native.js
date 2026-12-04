// The native capabilities the web version cannot have, behind one guard each.
//
// Both are optional everywhere: on the web, on Android, on an iPhone where the user said no.
// Nothing here throws into the app — a missing capability returns a falsy result and the
// caller carries on with the in-app behaviour it already had. That is deliberate: the same
// bundle runs as a PWA, a sideloaded app and an App Store app, and only the last one has any
// of this.

import { MOBILE } from './mobile.js'

// A plugin compiled into the app (ios/App/App/Plugins) is only reachable from JS once
// registerPlugin() has named it. Reading `Capacitor.Plugins[name]` instead, as this file once
// did, finds nothing — that map is filled by registerPlugin itself — so every capability here
// reported "unavailable" in the shipped app with no error anywhere.
//
// The proxy is returned BOXED, never as a bare value from an async function: a Capacitor
// plugin answers every property with a callable, `then` included, so resolving a promise with
// one makes JavaScript adopt it as a thenable and wait forever for a native `then` that does
// not exist (see CLAUDE.md, and social.test.js for the same trap).
const cache = new Map()
const plugin = async name => {
  if (!MOBILE) return { p: null }
  if (!cache.has(name)) {
    cache.set(name, import('@capacitor/core').then(({ registerPlugin }) => {
      // The native side announces each plugin it registered in PluginHeaders before the page
      // loads. No header means no native implementation — the mobile flavour run in a plain
      // browser, or an older app binary without this plugin — and a proxy would only reject
      // every call. Checked directly rather than via Capacitor.isPluginAvailable, whose
      // definition differs between the injected native bridge and @capacitor/core.
      const headers = globalThis.Capacitor?.PluginHeaders || []
      if (!headers.some(h => h?.name === name)) return { p: null }
      return { p: registerPlugin(name) }
    }).catch(() => ({ p: null })))
  }
  return cache.get(name)
}

/* ------------------------------------------------------------------ Health -- */

export async function healthAvailable() {
  const { p: h } = await plugin('Health')
  if (!h) return false
  try { return !!(await h.isAvailable()).available } catch { return false }
}

export async function healthAuthorize() {
  const { p: h } = await plugin('Health')
  if (!h) return false
  try { return !!(await h.requestAuthorization()).granted } catch { return false }
}

/**
 * Whether finished workouts may be written to Health on this phone: 'authorized', 'denied',
 * 'notDetermined', or 'unavailable' (web, Android, iPad without Health, plugin missing).
 * Unlike reads, write permission is not secret, so the settings switch can show the truth.
 */
export async function healthWorkoutStatus() {
  const { p: h } = await plugin('Health')
  if (!h) return 'unavailable'
  try {
    const r = await h.isAvailable()
    return r.available ? (r.workouts || 'notDetermined') : 'unavailable'
  } catch { return 'unavailable' }
}

/** Ask to save workouts. Resolves to the resulting status (see healthWorkoutStatus). */
export async function healthAuthorizeWorkouts() {
  const { p: h } = await plugin('Health')
  if (!h) return 'unavailable'
  try { return (await h.requestAuthorization({ workouts: true })).workouts || 'notDetermined' }
  // A failed request says nothing about the permission itself; report what iOS currently
  // has rather than "unavailable", which would disable the switch for the wrong reason.
  catch { return healthWorkoutStatus() }
}

/**
 * Write finished workouts to Health. `items` come from toHealthWorkout() / healthBackfill()
 * in health-workouts.js. Never prompts for permission and never throws:
 * resolves to `{ denied, results: [{ id, status }] }`, or null when there is no Health here.
 */
export async function healthSaveWorkouts(items) {
  const { p: h } = await plugin('Health')
  if (!h || !items?.length) return null
  try { return await h.saveWorkouts({ workouts: items }) } catch { return null }
}

/** Remove workouts this app saved to Health, by workout id. Resolves to the count removed. */
export async function healthDeleteWorkouts(ids) {
  const { p: h } = await plugin('Health')
  const list = (ids || []).filter(id => id != null && id !== '').map(String)
  if (!h || !list.length) return 0
  try { return (await h.deleteWorkouts({ ids: list })).deleted || 0 } catch { return 0 }
}

/**
 * Body-weight samples from Health, newest first, as the app's own shape.
 *
 * HealthKit never says whether READ access was granted — that would leak the existence of
 * data the user chose to withhold — so an empty list is a normal answer, not an error, and
 * callers must not report it as a failure.
 */
export async function healthReadWeights({ since } = {}) {
  const { p: h } = await plugin('Health')
  if (!h) return []
  try {
    const { samples } = await h.readBodyWeight({ since, limit: 400 })
    return (samples || []).map(s => ({ d: s.date.slice(0, 10), kg: s.kg, t: Date.parse(s.date), source: s.source }))
  } catch { return [] }
}

export async function healthWriteWeight(kg, date) {
  const { p: h } = await plugin('Health')
  if (!h || !(kg > 0)) return false
  try { return !!(await h.writeBodyWeight({ kg, date })).saved } catch { return false }
}

/* ------------------------------------------------------- rest Live Activity -- */

const restPlugin = () => plugin('RestTimer')

export async function restActivitySupported() {
  const { p: r } = await restPlugin()
  if (!r) return false
  try { return !!(await r.isSupported()).supported } catch { return false }
}

// Start, update and stop are fire-and-forget, and they go through one queue: the plugin
// lookup is async, and without ordering a stop issued right after a start could reach native
// first and leave a countdown stranded on the Lock Screen.
let restQueue = Promise.resolve()
const restCall = (method, args) => {
  restQueue = restQueue
    .then(() => restPlugin())
    .then(({ p: r }) => r ? r[method](args) : null)
    .catch(() => {})
}

/**
 * Hand the countdown to the system so it keeps ticking on the Lock Screen with the app
 * suspended. Only the END TIME is sent, never a per-second tick: Live Activities are rate
 * limited, and a timer pushed every second would be throttled into uselessness inside a
 * minute. See RestAttributes.swift.
 */
export function restActivityStart(seconds, info = {}) {
  if (!MOBILE) return
  restCall('start', { seconds, ...info })
}

export function restActivityUpdate(seconds, info = {}) {
  if (!MOBILE) return
  restCall('update', { seconds, ...info })
}

export function restActivityStop() {
  if (!MOBILE) return
  restCall('stop', {})
}
