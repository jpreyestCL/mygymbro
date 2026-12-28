import { useEffect } from 'react'
import { HashRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { bindUI } from './components/ui.jsx'
import { ACCENTS } from './lib/format.js'
import { setLang, useLang } from './lib/i18n.js'
import { setNav } from './lib/nav.js'
import { initBackButton } from './lib/back.js'
import { useWakeLock } from './lib/wakelock.js'
import { MOBILE } from './lib/mobile.js'
import { syncHealthWorkouts } from './lib/health-sync.js'
import { startFlow } from './sheets.jsx'
import Icon from './components/Icon.jsx'
import TabBar from './components/TabBar.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import Modals from './components/Modals.jsx'
import Toast from './components/Toast.jsx'
import RestTimer from './components/RestTimer.jsx'
import Login from './views/Login.jsx'
import Home from './views/Home.jsx'
import Plan from './views/Plan.jsx'
import RoutineEdit from './views/RoutineEdit.jsx'
import Workout from './views/Workout.jsx'
import Stats from './views/Stats.jsx'
import History from './views/History.jsx'
import Library from './views/Library.jsx'
import Settings from './views/Settings.jsx'
import Admin from './views/Admin.jsx'
import Coach from './views/Coach.jsx'
import CoachIntake from './views/CoachIntake.jsx'
import CoachProposal from './views/CoachProposal.jsx'
import OAuth from './views/OAuth.jsx'
import { takePending, resumeUrl } from './lib/oauth-flow.js'
import { API_BASE } from './lib/api.js'

bindUI(useUI)   // lets the shared controls open sheets without importing the store at module scope

function applyPrefs(theme, accent) {
  const de = document.documentElement
  de.dataset.theme = theme === 'light' ? 'light' : 'dark'
  de.dataset.accent = ACCENTS[accent] ? accent : 'lime'
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.content = de.dataset.theme === 'light' ? '#f2f2f7' : '#000000'
}

function Shell() {
  const navigate = useNavigate()
  const loc = useLocation()
  const { S, user, ready } = useStore()
  const isGuest = useStore(s => s.isGuest())
  const langV = useLang()   // re-renders the whole shell when the language (pack) changes
  useEffect(() => { setNav(navigate) }, [navigate])
  useEffect(() => { applyPrefs(S.theme, S.accent) }, [S.theme, S.accent])
  useEffect(() => { setLang(S.lang || 'en') }, [S.lang])
  useEffect(() => { document.documentElement.lang = S.lang || 'en' }, [langV, S.lang])
  // every tab/route change starts at the top of the page
  useEffect(() => { window.scrollTo(0, 0) }, [loc.pathname])
  // bound to the workout, not to the route — checking Stats mid-session keeps the screen on
  useWakeLock(!!S.active && S.keepAwake !== false)

  // Claude / ChatGPT asking for access over MCP (views/OAuth.jsx). Web only: the assistant opens
  // this in a browser, never inside the native app.
  const isOAuth = !MOBILE && loc.pathname.startsWith('/oauth/')
  // Apple and Google sign-in leave the page and come back to "/", dropping the OAuth screen they
  // started from. The request was stashed before leaving; once signed in, pick it back up.
  useEffect(() => {
    if (MOBILE || !user || isOAuth) return
    const q = takePending(sessionStorage)
    if (q) window.location.assign(resumeUrl(q, API_BASE))
  }, [user, isOAuth])

  // No tab bar, no rest timer: this screen belongs to the assistant's flow, not to the app.
  if (isOAuth) return (
    <>
      <div id="app" className="vfade"><ErrorBoundary><OAuth /></ErrorBoundary></div>
      <Modals />
      <Toast />
    </>
  )

  const authed = user || isGuest
  if (!ready && !authed) return (
    <div id="app">
      <div style={{ paddingTop: '44vh', display: 'flex', justifyContent: 'center', fontSize: 34, color: 'var(--label-3)' }}>
        <Icon name="dumbbell" />
      </div>
    </div>
  )

  return (
    <>
      {/* keyed on the route: a view that throws is contained, and switching tabs
          re-mounts the boundary, so the tab bar is always a way out */}
      <div id="app" className="vfade" key={loc.pathname}>
        <ErrorBoundary>
          {!authed ? <Login /> : (
            <Routes>
              <Route path="/home" element={<Home />} />
              <Route path="/plan" element={<Plan />} />
              <Route path="/plan/r/:id" element={<RoutineEdit />} />
              <Route path="/workout" element={<Workout />} />
              <Route path="/stats" element={<Stats />} />
              <Route path="/history" element={<History />} />
              <Route path="/library" element={<Library />} />
              <Route path="/settings" element={<Settings />} />
              {/* The Coach screens gate themselves (signed-in user + instance config; guests
                  never see it). Routes exist unconditionally so a deep link from a
                  notification lands somewhere sane rather than on the catch-all. Hash
                  routes work on file:// / Capacitor. */}
              <Route path="/coach" element={<Coach />} />
              <Route path="/coach/intake" element={<CoachIntake />} />
              <Route path="/coach/proposal" element={<CoachProposal />} />
              <Route path="/admin" element={user?.admin ? <Admin /> : <Navigate to="/home" replace />} />
              <Route path="*" element={<Navigate to="/home" replace />} />
            </Routes>
          )}
        </ErrorBoundary>
      </div>
      <TabBar onStart={startFlow} />
      <RestTimer />
      <Modals />
      <Toast />
    </>
  )
}

export default function App() {
  const boot = useStore(s => s.boot)
  useEffect(() => { boot() }, [boot])
  // Android system back — sheet, then page, then press-again-to-exit (see lib/back.js).
  // No-op on iOS and on the web, where there is no such event to intercept.
  useEffect(() => {
    let stop = null, gone = false
    initBackButton().then(fn => { if (gone) fn(); else stop = fn })
    return () => { gone = true; stop?.() }
  }, [])
  // Catch Apple Health up once the log is loaded, and again whenever the app comes back to the
  // foreground: that is when a save that failed is retried, and when work done on the web —
  // a workout finished, or deleted — reaches the phone (see lib/health-sync.js). On resume the
  // server state is pulled first, or the phone would sync from what it had when backgrounded.
  // Throttled, unless the pull brought in a change to the log; a no-op unless switched on.
  const ready = useStore(s => s.ready)
  useEffect(() => {
    if (!ready) return
    const getS = () => useStore.getState().S
    const logKey = () => { const S = getS(); return JSON.stringify([(S.workouts || []).map(w => w.id), S.deletedWorkouts || []]) }
    if (MOBILE) syncHealthWorkouts(getS)
    const onVisible = async () => {
      if (document.visibilityState !== 'visible') return
      useStore.getState().syncCatalogue()
      const before = MOBILE ? logKey() : null
      await useStore.getState().resumeSync()
      if (MOBILE) syncHealthWorkouts(getS, { force: logKey() !== before })
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [ready])
  return <HashRouter><Shell /></HashRouter>
}
