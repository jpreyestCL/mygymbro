import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api, API_BASE } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { oauthQuery, isExpired, redirectHost, stashPending, takePending, clearPending, resumeUrl, CLOCK_GRACE_MS } from '../lib/oauth-flow.js'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'
import Login from './Login.jsx'

// Where Claude or ChatGPT sends a person while asking for access to their profile over MCP.
// Better Auth's OAuth provider redirects to #/oauth/login when nobody is signed in and to
// #/oauth/consent to ask "allow?" — see api/auth.js and lib/oauth-flow.js. Rendered outside the
// app's signed-in gate (App.jsx), since half of its job is to be the sign-in.
export default function OAuth() {
  const loc = useLocation()
  const user = useStore(s => s.user)
  const ready = useStore(s => s.ready)
  const search = loc.search
  const consent = loc.pathname === '/oauth/consent'
  // The server checks `exp` itself; this is only for the obviously stale, with room for a
  // device clock that runs fast (see CLOCK_GRACE_MS).
  const expired = isExpired(search, Date.now(), CLOCK_GRACE_MS)

  // Who was signed in once boot had asked the server. The login screen resumes the flow only
  // after a sign-in that happens HERE: if someone was already signed in when it opened, the
  // provider sent them to it because that session did not satisfy the request (prompt=login,
  // max_age), and resuming with the same session would bounce straight back — forever.
  const baseline = useRef(undefined)
  if (ready && baseline.current === undefined) baseline.current = user || null
  const freshSignIn = !!user && baseline.current !== undefined && user !== baseline.current

  // Only the login screen needs the request to survive a full reload — Apple and Google sign-in
  // leave the page and come back to "/", where App.jsx picks it up — and only for someone who
  // was signed OUT when it opened. For anyone else App.jsx's pick-up would be the same loop as
  // above, triggered by merely opening the app. The consent screen clears it: a request left
  // behind there would pull the person back to consent from anywhere in the app.
  const signedOut = baseline.current === null
  useEffect(() => {
    if (consent) clearPending(sessionStorage)
    else if (!expired && signedOut) stashPending(sessionStorage, search)
  }, [search, expired, consent, signedOut])

  const resume = !consent && freshSignIn && !expired
  useEffect(() => {
    if (!resume) return
    takePending(sessionStorage)
    window.location.assign(resumeUrl(search, API_BASE))
  }, [resume, search])

  if (expired) return <Expired />
  if (!consent) {
    // Until boot has asked the server, "no user" may only mean "not known yet".
    if (!ready) return <Spinner />
    if (resume) return <Spinner />
    return <Login hideGuest intro={t('Sign in to connect an AI assistant to your training data.')} />
  }
  if (!user) {
    if (!ready) return <Spinner />
    return <Login hideGuest intro={t('Sign in to connect an AI assistant to your training data.')} />
  }
  return <Consent search={search} user={user} />
}

function Spinner() {
  return <div style={{ paddingTop: '40vh', display: 'flex', justifyContent: 'center', fontSize: 34, color: 'var(--label-3)' }}>
    <Icon name="dumbbell" />
  </div>
}

function Expired() {
  return <div className="narrow" style={{ paddingTop: '22vh', textAlign: 'center' }}>
    <div style={{ fontSize: 44, color: 'var(--orange)', display: 'flex', justifyContent: 'center' }}><Icon name="clock" /></div>
    <h2 style={{ margin: '12px 0 6px' }}>{t('This connection request expired')}</h2>
    <div className="muted">{t('Go back to Claude or ChatGPT and connect again — the request is only valid for a few minutes.')}</div>
  </div>
}

// What the eight MCP tools can read — said in the person's terms, not the tools'.
const READS = [
  ['list', 'Your routines and weekly plan'],
  ['history', 'Your workout history, set by set'],
  ['scale', 'Your body-weight log'],
  ['trophy', 'Estimated 1RMs and muscle balance'],
]

function Consent({ search, user }) {
  const params = new URLSearchParams(search)
  const clientId = params.get('client_id') || ''
  const host = redirectHost(search)
  const [client, setClient] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api('/api/auth/oauth2/public-client?client_id=' + encodeURIComponent(clientId))
      .then(setClient).catch(() => setClient({}))
  }, [clientId])

  // The name is whatever the assistant registered itself as. Claude and ChatGPT register
  // honestly, but registration is open, so the host the code is sent to is shown as well: that
  // part an impostor cannot fake.
  const name = client?.client_name || t('An app')

  const answer = async accept => {
    setBusy(true)
    try {
      const r = await api('/api/auth/oauth2/consent', {
        method: 'POST',
        body: JSON.stringify({ accept, oauth_query: oauthQuery(search) }),
      })
      clearPending(sessionStorage)
      if (r?.url) { window.location.assign(r.url); return }
      throw new Error(t('Something went wrong — try connecting again.'))
    } catch (e) {
      setBusy(false)
      useUI.getState().toast(e.message || t('Something went wrong — try connecting again.'))
    }
  }

  return <div className="narrow" style={{ paddingTop: '8vh' }}>
    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 14, fontSize: 40 }}>
      <span style={{ color: 'var(--acc)', display: 'flex' }}><Icon name="dumbbell" /></span>
      <span style={{ color: 'var(--label-3)', display: 'flex', fontSize: 24 }}><Icon name="link" /></span>
      <span style={{ color: 'var(--indigo)', display: 'flex' }}><Icon name="sparkles" /></span>
    </div>
    <h2 style={{ textAlign: 'center', margin: '16px 0 6px' }}>
      {client ? t('{0} wants to read your training data', name) : ' '}
    </h2>
    <div className="muted small" style={{ textAlign: 'center', marginBottom: 20 }}>
      {t('Signed in as {0}', user.name)}{host ? ' · ' + t('access goes to {0}', host) : ''}
    </div>

    <div className="card">
      <div className="small" style={{ fontWeight: 600, marginBottom: 10 }}>{t('It will be able to see:')}</div>
      {READS.map(([icon, text]) => (
        <div key={icon} className="small" style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '5px 0' }}>
          <span style={{ color: 'var(--acc)', display: 'flex' }}><Icon name={icon} /></span>{t(text)}
        </div>
      ))}
      <div className="dim small" style={{ marginTop: 10, lineHeight: 1.5 }}>
        {t('Read-only: it cannot change, add or delete anything. You can disconnect it any time in Settings.')}
      </div>
    </div>

    <div style={{ height: 18 }} />
    <Button variant="primary" disabled={busy || !client} onClick={() => answer(true)}>{t('Allow')}</Button>
    <div style={{ height: 10 }} />
    <Button disabled={busy} onClick={() => answer(false)}>{t('Deny')}</Button>
  </div>
}
