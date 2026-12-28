import { EXDB as DATASET } from './exercises-data.js'
// i18n-core rather than i18n: this module is imported from plain Node by the MCP server,
// where `import.meta.glob` does not exist. The core half carries `t` without the Vite-only
// lazy loading.
import { t } from './i18n-core.js'

// Machines the upstream dataset has no entry for but real gyms do. After adding one, run
// scripts/build-coach-library.mjs: that is what the server hands to apps already installed.
// They live here, not in
// the generated exercises-data.js, so a dataset refresh cannot erase them — the same
// reasoning as SECONDARY_ADDITIONS below. Ids carry an `f` prefix: the dataset's ids are
// numeric and custom exercises use `c…`, so neither can ever collide with these. Their
// media is drawn for this fork and committed in media/ (`own: true`, see imgSrc below), and
// instrFor falls back to the English `st` for languages without a pack entry.
const FORK_ADDITIONS = [
  {
    // Plate-loaded hip thrust machine (Booty Builder and similar): seated on a low pad, back
    // against a bench, a padded lever belted across the hips, feet on a platform.
    id: 'f0001', n: 'lever hip thrust', bp: 'upper legs', eq: 'leverage machine',
    tg: 'glutes', mg: 'hamstrings', sm: ['hamstrings', 'quadriceps', 'adductors'],
    // The picker searches `desc` too, so the brand name people know it by finds it.
    desc: 'Plate-loaded hip thrust machine (e.g. Booty Builder).',
    img: 'f0001.jpg', gif: 'f0001.gif', own: true,
    st: [
      'Load the plates, then sit on the low seat with your upper back against the bench pad.',
      'Place your feet flat on the platform about hip-width apart, knees bent.',
      'Position the padded lever across your hips and fasten the belt.',
      'Drive through your heels and squeeze your glutes to push your hips up until your torso is in line with your thighs.',
      'Pause at the top, keeping your chin tucked and ribs down.',
      'Lower your hips under control to the starting position.',
      'Repeat for the desired number of repetitions.',
    ],
  },
  {
    // Plate-loaded squat machine (SL7034 and similar): standing on a low platform, back and
    // shoulders against a padded carriage that turns about a post behind you. Not the sled
    // hack squat, whose carriage slides on rails, so the two do not share working weights.
    // Muscles as printed on the machine: quads in front, glutes and hamstrings behind.
    id: 'f0002', n: 'lever squat', bp: 'upper legs', eq: 'leverage machine',
    tg: 'quads', mg: 'glutes', sm: ['glutes', 'hamstrings'],
    desc: 'Plate-loaded squat machine with back and shoulder pads (e.g. SL7034, V-squat).',
    img: 'f0002.jpg', gif: 'f0002.gif', own: true,
    st: [
      'Load the plates evenly, then step onto the platform with your feet about shoulder-width apart.',
      'Set your shoulders under the pads, press your back flat against the back pad and hold the handles.',
      'Start at the bottom, with your knees bent to about 90 degrees and your heels flat.',
      'Push through your whole foot to extend your knees and hips, letting the pad carry your torso up and back.',
      'Stop just short of locking your knees at the top.',
      'Lower under control until your knees are back at about 90 degrees, keeping your back on the pad.',
      'Repeat for the desired number of repetitions.',
    ],
  },
]

export const EXDB = [...DATASET, ...FORK_ADDITIONS]

// The generated dataset already supplies secondary muscles for most exercises. Keep the
// handful of conservative catalogue additions that are useful to the muscle map here so a
// dataset refresh does not erase them. Values follow the dataset's existing alias vocabulary.
const SECONDARY_ADDITIONS = {
  '0027': ['rear deltoids'], // barbell bent over row
  '0293': ['rear deltoids'], // dumbbell bent over row
  '0499': ['rear deltoids'], // inverted row
  '0861': ['rear deltoids'], // cable seated row
}

// Secondary muscles for an exercise, with the small conservative additions applied as an
// overlay. The raw dataset is never mutated — consumers that want the pristine catalogue
// (export, print, import) keep reading EXDB untouched, while the muscle map sees the
// enriched list. Values follow the dataset's existing alias vocabulary.
export const smOf = ex => {
  const base = Array.isArray(ex?.sm) ? ex.sm : (ex?.sm ? [ex.sm] : [])
  return [...new Set([...base, ...(SECONDARY_ADDITIONS[ex?.id] || [])])]
}

export const EXIDX = {}
EXDB.forEach(e => { EXIDX[e.id] = e })
export const BODYPARTS = [...new Set(EXDB.map(e => e.bp))].sort()

// Equipment options present in a given list of exercises, most common first (issue #6).
// Deriving them from the *already filtered* list keeps the chip row short and means
// every body-part × equipment combination on screen has results behind it.
export function equipmentOf(list) {
  const c = {}
  list.forEach(e => { if (e.eq) c[e.eq] = (c[e.eq] || 0) + 1 })
  return Object.keys(c).sort((a, b) => c[b] - c[a] || (a < b ? -1 : 1))
}

// Custom (user-created) exercises live in synced state S.customEx (issue #11) and are
// merged into the id index here so every EXIDX[id] lookup keeps working unchanged.
let customIds = []
export function registerCustom(list) {
  customIds.forEach(id => delete EXIDX[id])
  customIds = (list || []).map(e => e.id)
  ;(list || []).forEach(e => { EXIDX[e.id] = e })
}
// Exercises the server added after this build shipped (GET /api/exercises, see lib/catalogue.js).
// The installed app carries its catalogue inside, so without this each new machine would need a
// new version of the app. EXDB is extended in place because every reader holds that same array;
// an entry already here is updated, which is how a correction reaches an old build too.
// Returns whether anything changed.
const isText = s => typeof s === 'string' && s.trim() !== ''
const isTextList = l => Array.isArray(l) && l.every(isText)
export function registerCatalogue(list) {
  let changed = false
  for (const e of Array.isArray(list) ? list : []) {
    // Checked rather than trusted: a missing field would take down every list that filters on
    // it, on phones that cannot be updated to fix it. `bp` has to be a known one because the
    // chips, the muscle map and the recovery model are all built around that set.
    if (!e || !/^f\d{4}$/.test(e.id) || ![e.n, e.tg, e.eq].every(isText) || !BODYPARTS.includes(e.bp)
      || !isTextList(e.sm) || !isTextList(e.st)) continue
    const next = { id: e.id, n: e.n, bp: e.bp, eq: e.eq, tg: e.tg, mg: isText(e.mg) ? e.mg : '', sm: e.sm,
      ...(isText(e.desc) ? { desc: e.desc } : {}), img: e.id + '.jpg', gif: e.id + '.gif', own: true, st: e.st }
    const have = EXIDX[e.id]
    if (have && Object.keys(next).every(k => JSON.stringify(have[k]) === JSON.stringify(next[k]))) continue
    if (have) Object.assign(have, next)
    else { EXDB.push(next); EXIDX[next.id] = next }
    changed = true
  }
  return changed
}
// Full searchable catalogue — customs first so your own exercises are easy to find.
export const allExercises = st => [...(st.customEx || []), ...EXDB]

// Media normally sits next to the app (img/ and gif/, mounted into the web container).
// A build can point them somewhere else — the demo build pulls them off a CDN instead of
// shipping ~140 MB of images into the deployment. `import.meta.env` is undefined in plain
// Node; the guard keeps this module loadable without Vite (the MCP server imports it).
// The defaults are absolute on purpose (upstream #79). A bare 'img/' resolves against the
// current document's directory, so on the one two-segment route in the app, /plan/r/:id,
// every request went to /plan/r/img/… and 404'd — and nginx's extension block has no
// try_files, so it 404s rather than falling through to index.html, leaving a blank image
// and nothing in the console. The mobile build overrides both with a CDN, so the leading
// slash never reaches capacitor://localhost.
const ENV = import.meta.env || {}
const IMG_BASE = ENV.VITE_IMG_BASE || '/img/'
const GIF_BASE = ENV.VITE_GIF_BASE || '/gif/'
// Media for the fork's own additions does not exist on the upstream CDN the mobile build
// points IMG_BASE/GIF_BASE at, so it always comes from this app's own server, which serves
// the checkout's media/. VITE_API_BASE is that server for the native app and unset on the
// web, where the same-origin /img/ already is.
const OWN_BASE = (ENV.VITE_API_BASE || '').replace(/\/$/, '')
export const imgSrc = ex => (ex.own ? OWN_BASE + '/img/' : IMG_BASE) + ex.img
export const gifSrc = ex => (ex.own ? OWN_BASE + '/gif/' : GIF_BASE) + ex.gif

// Cardio exercises log time + speed instead of weight × reps.
export const isCardio = idOrEx => (typeof idOrEx === 'string' ? EXIDX[idOrEx] : idOrEx)?.bp === 'cardio'

// Exercises the dataset already knows carry no external load (issue #32) — a quarter of the
// catalogue. This seeds the `bw` flag on a fresh config so a push-up never asks for a weight
// nobody was going to enter. It is only the default: the flag lives on the config, so a dip
// done with a belt can turn it off and a custom exercise can turn it on.
export const isBodyweightEq = idOrEx =>
  (typeof idOrEx === 'string' ? EXIDX[idOrEx] : idOrEx)?.eq === 'body weight'

// An id that resolves to nothing — a plan file built against a different exercise dataset,
// a custom exercise deleted on another device before the sync arrived — still has to
// render. A placeholder keeps it visible (and removable) instead of taking the whole view
// down on the first `ex.n`.
export const exOr = id => EXIDX[id] ||
  { id, n: t('Unknown exercise'), bp: '', tg: '', eq: '', sm: [], st: [], missing: true }
