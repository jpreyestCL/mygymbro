import { create } from 'zustand'
import { api, clearAuthToken } from '../lib/api.js'
import { localTZ } from '../lib/format.js'
import { registerCustom } from '../lib/exercises.js'
import { restoreCatalogue, refreshCatalogue } from '../lib/catalogue.js'
import { DEMO, DEMO_SEEDED } from '../lib/demo.js'
import { guestAllowed } from '../lib/guest.js'
import { MOBILE, nativeLoad, nativeSave, syncReminder } from '../lib/mobile.js'
import { API_BASE } from '../lib/api.js'
import { applyRoutineSync } from '../lib/routine-sync.js'

const KEY = 'gym_state_v1'
export const DEF = {
  unit: 'kg', restSec: 90, sound: true, keepAwake: true, lang: 'en',
  theme: 'dark', accent: 'lime', body: 'male', targetW: null,
  bodyweight: [], routines: [], week: {}, dayPlan: {},
  exWeights: {}, workouts: [], active: null, customEx: [], gifSize: 'full',
  // Which unit each exercise is logged in, when it differs from `unit` — the dumbbells in
  // one gym are labelled in lb and the plates in the next are in kg, and doing that
  // arithmetic in your head is how a training log stops being true. Absent for an exercise
  // means "the profile's unit", which is what every profile written before this meant.
  exUnit: {},
  // effort: which per-set effort scale is logged — 'none' | 'rir' | 'rpe'. null, not 'none', so
  // that a profile which never chose (loaded state is overlaid on DEF, on every path: local,
  // server pull, backup import) still falls back to the `showRir` boolean this replaced and
  // keeps the column it had. See effortOf.
  reminder: { on: false, time: '08:00', tz: null }, effort: null,
  // healthWorkouts: save each finished workout to Apple Health (and from there to WHOOP).
  // Off unless switched on in the Health sheet; absent reads as off, which is what every
  // profile before it meant. Only the iOS app acts on it — see lib/health-workouts.js.
  healthWorkouts: false,
  // deletedWorkouts: [{ id, t }] — tombstones of deleted workouts, so a deletion reaches Apple
  // Health from wherever it was made (see lib/health-workouts.js). Absent reads as none.
  deletedWorkouts: []
}
const clone = o => JSON.parse(JSON.stringify(o))

function loadState() {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return Object.assign(clone(DEF), JSON.parse(raw))
  } catch (e) { /* ignore */ }
  return clone(DEF)
}

// A deletion tombstone counts: a profile whose only content is "I deleted my last workout" is
// not empty. Treated as empty, a pull would adopt the server's older copy and bring the deleted
// workout back — and its copy in Apple Health with it.
const hasData = st => !!((st.workouts || []).length || (st.routines || []).length || (st.bodyweight || []).length || (st.deletedWorkouts || []).length)

export const useStore = create((set, get) => {
  let pushTm = null
  let saveTm = null

  // Mobile build: mirror the state into a file in the app's data directory (survives WebView
  // storage eviction) and keep the native reminder schedule in step with the weekly plan.
  const nativePersist = () => {
    clearTimeout(saveTm)
    saveTm = setTimeout(() => { saveTm = null; nativeSave(get().S); syncReminder(get().S) }, 800)
  }

  const persist = (S, push = true, stamp = true) => {
    if (stamp) S._ts = Date.now()
    registerCustom(S.customEx)
    localStorage.setItem(KEY, JSON.stringify(S))
    set({ S })
    if (MOBILE) nativePersist()
    if (push && get().user) {
      clearTimeout(pushTm)
      pushTm = setTimeout(() => get().pushState(), 1500)
    }
  }

  // A setting changed right before switching away/closing the tab must not get lost mid-debounce
  // (e.g. setting the reminder time then immediately backgrounding to test it). On mobile the
  // same applies to the file mirror — backgrounding is often the last thing before the OS
  // kills the app.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return
    if (MOBILE && saveTm) {
      clearTimeout(saveTm)
      saveTm = null
      nativeSave(get().S)
    }
    if (pushTm) {
      clearTimeout(pushTm)
      pushTm = null
      get().pushState()
    }
  })

  // Everything a sign-out leaves behind on this device, whichever way it was triggered.
  const clearLocalSession = () => {
    get().setUser(null)
    clearAuthToken()          // native builds hold a bearer token; a cookie clears itself
    localStorage.removeItem('gym_guest')
    localStorage.removeItem('gym_dirty')
    localStorage.removeItem(KEY)
    persist(clone(DEF), false)
  }

  return {
    S: (() => { const s = loadState(); restoreCatalogue(); registerCustom(s.customEx); return s })(),
    user: (() => { try { return JSON.parse(localStorage.getItem('gym_user')) || null } catch { return null } })(),
    ready: false,

    // Mutate a draft of S via producer fn, then persist + schedule sync.
    update(mut, push = true) {
      const S = clone(get().S)
      mut(S)
      persist(S, push)
    },
    replaceState(S, push = false) { persist(clone(S), push) },

    isGuest: () => localStorage.getItem('gym_guest') === '1',
    setGuest(v) { if (v) localStorage.setItem('gym_guest', '1'); else localStorage.removeItem('gym_guest'); set({}) },

    // Public config from /api/config (invite_only, recovery, allow_guest). null until the first
    // successful fetch — boot and the login screen both read it, so it is fetched once and
    // cached here rather than by each screen that happens to need it.
    config: null,
    async loadConfig() {
      if (get().config) return get().config
      try { const c = await api('/api/config'); set({ config: c }); return c }
      catch { return null }
    },

    setUser(u) {
      if (u) { localStorage.setItem('gym_user', JSON.stringify(u)); localStorage.removeItem('gym_guest') }
      else localStorage.removeItem('gym_user')
      set({ user: u })
    },

    async pushState() {
      const userId = get().user?.id
      if (!userId) return
      clearTimeout(pushTm)
      pushTm = null
      try {
        const { routineSync, ts } = await api('/api/data', { method: 'PUT', body: JSON.stringify({ state: get().S }) })
        if (get().user?.id !== userId) return
        if (routineSync) {
          const next = clone(get().S)
          if (applyRoutineSync(next, routineSync)) {
            next._ts = Math.max(next._ts || 0, ts || 0)
            persist(next, false, false)
          }
        }
        localStorage.removeItem('gym_dirty')
      } catch (e) {
        if (get().user?.id === userId) localStorage.setItem('gym_dirty', '1')
      }
    },
    async pullState() {
      const userId = get().user?.id
      try {
        const { state } = await api('/api/data')
        if (get().user?.id !== userId) return
        const S = get().S
        const dirty = localStorage.getItem('gym_dirty') === '1'
        const localRevision = S._mcpRoutineRevision || 0
        const serverRevision = state?._mcpRoutineRevision || 0
        if (state && (!hasData(S) || (serverRevision >= localRevision && !pushTm && !dirty &&
          (state._ts || 0) >= (S._ts || 0)))) {
          const active = S.active
          const next = Object.assign(clone(DEF), state)
          if (active) next.active = active
          persist(next, false, false)
        } else if (hasData(S)) { await get().pushState() }
      } catch (e) { /* offline — keep local */ }
    },

    // Exercises added on the server since this build shipped. A new S identity is what makes the
    // lists on screen read the catalogue again; nothing in S changed, so nothing is saved.
    async syncCatalogue() {
      if (DEMO || (MOBILE && !API_BASE)) return   // no server to ask
      if (await refreshCatalogue()) set({ S: { ...get().S } })
    },

    // Coming back to the foreground on the phone: anything typed just before leaving goes up
    // first, then whatever was logged elsewhere in the meantime — on the web, say — comes down.
    // pullState already refuses to overwrite newer or unsynced local data, so this is the same
    // reconciliation boot does, run again. Without it the phone works from the state it had
    // when it was backgrounded, and a workout finished on the web never reaches Health.
    async resumeSync() {
      if (!get().user) return
      // Push first whenever there is something unsent: a debounce still pending, or an earlier
      // push that failed offline (gym_dirty) — the latter has no timer left to flush.
      if (pushTm || localStorage.getItem('gym_dirty') === '1') {
        clearTimeout(pushTm); pushTm = null
        await get().pushState()
      }
      await get().pullState()
    },

    async signOut() {
      try { await get().pushState(); await api('/api/auth/sign-out', { method: 'POST', body: '{}' }) } catch (e) { /* */ }
      clearLocalSession()
    },

    // "Sign out everywhere": the server bumps this profile's session version, which kills every
    // session it has on any device — this browser included, so the app has to end up exactly
    // where a normal signOut leaves it. Unlike signOut the request is NOT swallowed: if it fails
    // the sessions elsewhere are all still valid, and wiping this device's copy of the data
    // would sign the user out of the one place the bump didn't reach. Caller reports the error.
    async signOutAll() {
      await get().pushState()   // never throws — stores gym_dirty and moves on when offline
      // Better Auth revokes every session row for this user, which is what the old `sv`
      // counter bump did — this device included, hence the local wipe below.
      await api('/api/auth/revoke-sessions', { method: 'POST', body: '{}' })
      clearLocalSession()
    },

    // Demo build only: drop the seeded example profile back in (Settings → "Reset demo data").
    // Dynamic import so the generator never ships in a self-hosted bundle.
    async resetDemo() {
      const { buildDemoState } = await import('../lib/demoSeed.js')
      localStorage.removeItem('gym_dirty')
      persist(Object.assign(clone(DEF), buildDemoState()), false)
    },

    // Boot: ask the server who we are, then pull.
    async boot() {
      // Native build WITH a server (the App Store one): it is a real account, so boot like
      // the web does — ask who we are, then pull. The file mirror below still runs on every
      // persist, which is what keeps a session's work safe if iOS evicts WebView storage
      // mid-workout; it is a local cache here rather than the only copy.
      //
      // Native build WITHOUT a server (the sideloaded, account-free flavour) keeps the old
      // path: no sign-in, the phone is the account.
      if (MOBILE && !API_BASE) {
        const saved = await nativeLoad()
        const S = get().S
        if (saved && (!hasData(S) || (saved._ts || 0) >= (S._ts || 0))) {
          persist(Object.assign(clone(DEF), saved), false)
        } else if (hasData(S)) {
          nativeSave(S)   // first run after an update from a file-less version: seed the mirror
        }
        get().setGuest(true)
        syncReminder(get().S)
        set({ ready: true })
        return
      }
      // Demo build (GitHub Pages): no backend at all — seed once, stay in guest mode.
      if (DEMO) {
        if (!localStorage.getItem(DEMO_SEEDED)) {
          localStorage.setItem(DEMO_SEEDED, '1')
          await get().resetDemo()
        }
        get().setGuest(true)
        set({ ready: true })
        return
      }
      // Guests never authenticate, so an instance that turned guest mode off has no request to
      // refuse — the only way the switch reaches someone already inside is here, on their next
      // boot. Ending the session needs a positive `allow_guest: false`; see lib/guest.js for why
      // an unreachable server must not be allowed to lock anyone out.
      get().syncCatalogue()   // not awaited: a slow answer must not hold up opening the app
      const cfg = await get().loadConfig()
      if (!guestAllowed(cfg)) get().setGuest(false)
      try {
        const me = await api('/api/me')
        get().setUser(me.user)
        await get().pullState()
        if (MOBILE) syncReminder(get().S)   // native reminders, now driven by synced data
        // Re-stamp the reminder's timezone on every load — keeps it correct if you're travelling,
        // without needing to revisit Settings.
        const tz = localTZ()
        if (get().S.reminder?.on && get().S.reminder.tz !== tz) {
          get().update(s => { s.reminder = { ...s.reminder, tz } })
        }
      } catch (e) {
        if (e.status === 401) get().setUser(null)
      }
      set({ ready: true })
    }
  }
})

export { hasData }
