import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { webauthnOK, passkeyLogin, passkeyRegister, BIO } from '../lib/api.js'
import { hasData } from '../store/useStore.js'
import { t } from '../lib/i18n.js'
import { DEMO, REPO } from '../lib/demo.js'
import { MOBILE } from '../lib/mobile.js'
import { guestAllowed } from '../lib/guest.js'
import { socialLogin, socialProviders } from '../lib/social.js'
import { useState, useRef, useEffect } from 'react'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

function RegisterSheet({ close }) {
  const { setUser, pushState, pullState, loadConfig } = useStore()
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [inviteOnly, setInviteOnly] = useState(false)
  const ref = useRef(null)
  useEffect(() => { setTimeout(() => ref.current?.focus(), 250) }, [])
  useEffect(() => { loadConfig().then(c => setInviteOnly(!!c?.invite_only)) }, [loadConfig])
  const go = async () => {
    const n = name.trim()
    if (!n) { useUI.getState().toast(t('Enter a name')); return }
    if (inviteOnly && !code.trim()) { useUI.getState().toast(t('An invite code is required')); return }
    try {
      const u = await passkeyRegister(n, code.trim())
      setUser(u); close()
      if (hasData(useStore.getState().S)) { await pushState(); useUI.getState().toast(t('Profile created — data from this device moved into it')) }
      else { await pullState(); useUI.getState().toast(t('Welcome, {0}', u.name)) }
    } catch (e) { if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') useUI.getState().toast(e.message || t('Registration failed')) }
  }
  return <>
    <h3>{t('Create your profile')}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>{t('Pick a name, then confirm with {0}. The passkey is saved in your device — no password needed.', BIO)}</div>
    <input ref={ref} className="input" placeholder={t('Your name')} maxLength={40} value={name} onChange={e => setName(e.target.value)} />
    {inviteOnly && <>
      <div style={{ height: 10 }} />
      <input className="input" placeholder={t('Invite code')} maxLength={40} value={code}
        onChange={e => setCode(e.target.value.toUpperCase())} style={{ letterSpacing: '.14em', fontWeight: 600, textAlign: 'center' }} />
      <div className="dim small" style={{ marginTop: 6 }}>{t('This app is invite-only — enter the code you were given.')}</div>
    </>}
    <div style={{ height: 12 }} />
    <Button variant="primary" onClick={go}>{t('Create passkey')}</Button>
  </>
}

// `intro` replaces the tagline and `hideGuest` drops "Continue without account" — both for the
// OAuth sign-in (views/OAuth.jsx), where the person came to connect an assistant to their
// profile and a guest session would leave them nowhere.
export default function Login({ intro, hideGuest = false } = {}) {
  const { setUser, pullState, setGuest, config, loadConfig } = useStore()
  // Guests are allowed unless the server positively says otherwise, so an instance whose config
  // has not arrived yet (offline, restarting) still shows the entrance — see lib/guest.js.
  useEffect(() => { loadConfig() }, [loadConfig])
  const canGuest = guestAllowed(config)
  const providers = socialProviders(config)
  // Passkeys are a web affordance here. In the native shell the WebView signs an assertion with
  // the capacitor://localhost origin, which no rpID of ours can ever match — see lib/social.js.
  const canPasskey = !MOBILE && webauthnOK()

  // Both entrances land in the same place: adopt the user, pull their profile down, greet them.
  const enter = async (run, failMsg) => {
    try {
      const u = await run()
      setUser(u); await pullState()
      useUI.getState().toast(t('Welcome back, {0}', u.name))
    } catch (e) {
      // Dismissing the OS sheet is a choice, not a failure — saying "sign-in failed" after
      // someone deliberately taps Cancel reads as a bug in the app.
      if (e.name === 'NotAllowedError' || e.name === 'AbortError') return
      if (/cancel/i.test(e.message || '')) return
      useUI.getState().toast(e.message || failMsg)
    }
  }
  const signIn = () => enter(passkeyLogin, t('Sign-in failed'))
  const social = provider => enter(() => socialLogin(provider, config), t('Sign-in failed'))

  const socialButtons = providers.length ? <>
    {providers.includes('apple') && <>
      <Button variant="primary" icon="apple" onClick={() => social('apple')}>{t('Continue with Apple')}</Button>
      <div style={{ height: 10 }} />
    </>}
    {providers.includes('google') && <>
      <Button icon="google" onClick={() => social('google')}>{t('Continue with Google')}</Button>
      <div style={{ height: 10 }} />
    </>}
  </> : null
  const head = <>
    <div style={{ fontSize: 54, display: 'flex', justifyContent: 'center', color: 'var(--acc)' }}><Icon name="dumbbell" /></div>
    <h1 style={{ fontSize: 34, fontWeight: 700, letterSpacing: '-.028em', margin: '10px 0 4px' }}>MyGymBro</h1>
  </>
  const wrap = { display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: '78vh', textAlign: 'center' }

  // Demo build: no backend to sign in against — the only way in is the local guest profile.
  if (DEMO) return (
    <div className="narrow" style={wrap}>
      {head}
      <div className="muted" style={{ marginBottom: 30 }}>{t('Live demo — everything stays in this browser.')}</div>
      <Button variant="primary" icon="sparkles" onClick={() => setGuest(true)}>{t('Start the demo')}</Button>
      <div className="card small muted" style={{ textAlign: 'left', marginTop: 16 }}>
        {t('This demo runs entirely in your browser on example data — nothing is sent anywhere. Passkey sign-in and sync across your devices come with the openGym server, which you get by self-hosting it.')}
      </div>
      <div className="dim small" style={{ marginTop: 22, lineHeight: 1.6 }}>
        <a href={REPO} target="_blank" rel="noopener">{t('Self-host it in a minute →')}</a>
      </div>
    </div>
  )

  return (
    <div className="narrow" style={wrap}>
      {head}
      <div className="muted" style={{ marginBottom: 34 }}>{intro || t('Your workouts. Your weights. Your profile.')}</div>
      {socialButtons}
      {canPasskey ? <>
        {/* Once Apple/Google are on screen the passkey is one way in among several, so it drops
            to a secondary button rather than competing with them for the primary slot. */}
        <Button variant={providers.length ? 'plain' : 'primary'} icon="person" onClick={signIn}>{t('Sign in with passkey')}</Button>
        <div style={{ height: 10 }} />
        <Button icon="sparkles" onClick={() => useUI.getState().openSheet(close => <RegisterSheet close={close} />)}>{t('Create new profile')}</Button>
        <div style={{ height: 10 }} />
      </> : !providers.length && <div className="card small muted" style={{ textAlign: 'left' }}>{canGuest
        ? t("This browser doesn't support passkeys — you can still use openGym locally on this device.")
        : t("This browser doesn't support passkeys, and this instance requires an account. Try a browser or device with passkey support.")}</div>}
      {canGuest && !hideGuest && <Button variant="ghost" className="dim" onClick={() => setGuest(true)}>{t('Continue without account')}</Button>}
      <div className="dim small" style={{ marginTop: 26, lineHeight: 1.5 }}>
        {canPasskey && <>{t('Passkeys use {0} — no passwords.', BIO)}<br /></>}
        {t('Each profile keeps its own plan, workouts & body weight.')}
      </div>
    </div>
  )
}
