// Identity: Better Auth over Postgres.
//
// The self-hosted flavour of this app signed people in with a hand-rolled passkey flow and
// an HMAC cookie, storing users in db.json. That is fine for a box you run for yourself and
// wrong for an App Store listing, for two reasons:
//
//   1. No account recovery. A passkey that never made it into iCloud is a lost account, and
//      "your six years of training are gone" is not an answer you can give a stranger.
//   2. A cookie cannot travel from a native app. Inside Capacitor the web view's origin is
//      capacitor://localhost, so a SameSite=Lax cookie for mygym.rlz.cl is simply not sent.
//
// So identity moves to Better Auth: passkeys (still SimpleWebAuthn underneath, so the keys
// already registered against this domain keep working), plus a bearer token for the native
// app. Training data does NOT move — it stays in state-<uid>.json exactly as before. This
// module owns *who you are*, nothing else.
import { betterAuth } from 'better-auth'
import { passkey } from '@better-auth/passkey'
import { bearer } from 'better-auth/plugins/bearer'
import { magicLink } from 'better-auth/plugins/magic-link'
import { jwt } from 'better-auth/plugins/jwt'
import { mcp } from '@better-auth/mcp'
import { send, recoveryEmail, confirmEmail } from './email.js'
import { Pool } from 'pg'
import crypto from 'node:crypto'
import fs from 'node:fs'

const ORIGIN = process.env.ORIGIN || 'http://localhost:8080'
const RP_ID = process.env.RP_ID || 'localhost'
const RP_NAME = process.env.RP_NAME || 'MyGymBro'

const INVITE_ONLY = /^(1|true|yes|on)$/i.test(process.env.INVITE_ONLY || '')

// Invite codes stayed in db.json when identity moved to Postgres: they are a property of the
// instance, not of a user, and nothing else needs them. server.js holds that file in memory and
// rewrites it whole, so it supplies these — a second writer here had its "used" mark undone
// by the next save, leaving the code good for another account.
// `created` tells it that a passkey ceremony made an account rather than adding a device.
const signup = { isOpen: () => false, burn: () => false, created: () => {} }
export const setSignup = impl => Object.assign(signup, impl)

// Internal: the caller's address, as server.js worked it out, for the sign-in rate limit.
export const CALLER_IP_HEADER = 'x-opengym-caller-ip'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
if (!process.env.BETTER_AUTH_SECRET) throw new Error('BETTER_AUTH_SECRET is required')

// Where a request is allowed to come from. The web app is same-origin, so it only needs
// ORIGIN; the rest are the native shells, whose "origin" is a scheme with no host.
// WebAuthn is NOT verified against this list — see `origin` on the passkey plugin below.
const TRUSTED = [
  ORIGIN,
  'capacitor://localhost',   // iOS
  'http://localhost',        // Android
  ...(process.env.EXTRA_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
]

/* ---------- social sign-in ---------- */
//
// Passkeys are the front door on the web and stay that way. They cannot be the front door in
// the native app: inside Capacitor the page is capacitor://localhost, and `navigator.credentials`
// signs the assertion with *that* origin, not with the domain in the Associated Domains
// entitlement — the entitlement only governs the native ASAuthorization API, which a WebView
// does not use. So an assertion made in the app can never satisfy an rpID of mygym.rlz.cl.
// Rather than widen the accepted origins (every Capacitor app on earth presents
// capacitor://localhost, so that trades away the phishing resistance passkeys exist for),
// the app signs in with Apple or Google, and the web keeps passkeys as well.
//
// Both are optional: with no credentials configured the providers simply do not appear, and
// /api/config tells the client which buttons to draw. That keeps a self-hosted instance
// working out of the box without anyone registering an OAuth app.

// Apple does not issue a client secret. It wants a short-lived ES256 JWT signed with a private
// key from the developer account, valid for at most 6 months — so it is generated here rather
// than pasted into the environment, where it would silently expire half a year later.
function appleClientSecret({ teamId, keyId, key, servicesId }) {
  const b64url = b => Buffer.from(b).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'ES256', kid: keyId }
  // Just under Apple's 6-month ceiling. A process living longer than that would need a restart;
  // deploys are far more frequent than that, and a wrong `exp` is rejected outright.
  const payload = { iss: teamId, iat: now, exp: now + 150 * 24 * 3600, aud: 'https://appleid.apple.com', sub: servicesId }
  const input = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(payload))
  // ieee-p1363 is raw r||s, the encoding JWS defines for ES256. Node's default DER is a valid
  // ECDSA signature that Apple rejects with an opaque invalid_client.
  const sig = crypto.sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' })
  return input + '.' + b64url(sig)
}

const socialProviders = {}
// On an invite-only instance these sign existing people in but never create an account: there is
// nowhere in the Apple or Google flow to ask for a code, so signing up starts with a passkey.

// clientId is a LIST on purpose. The web flow gets an id token addressed to the browser client,
// the native SDK one addressed to the iOS client; both are this same app, and a single string
// would reject whichever half it was not.
if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  socialProviders.google = {
    clientId: [process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_ID_IOS].filter(Boolean),
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    disableSignUp: INVITE_ONLY,
  }
}

// Apple's web flow identifies the app by a Services ID, the native one by the bundle id, and the
// id token's audience differs accordingly — appBundleIdentifier is what lets the same provider
// accept both.
const appleKey = process.env.APPLE_PRIVATE_KEY
  ? process.env.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n')
  : process.env.APPLE_KEY_PATH ? fs.readFileSync(process.env.APPLE_KEY_PATH, 'utf8') : null
if (appleKey && process.env.APPLE_TEAM_ID && process.env.APPLE_KEY_ID && process.env.APPLE_SERVICES_ID) {
  socialProviders.apple = {
    clientId: [process.env.APPLE_SERVICES_ID, process.env.APPLE_BUNDLE_ID].filter(Boolean),
    clientSecret: appleClientSecret({
      teamId: process.env.APPLE_TEAM_ID,
      keyId: process.env.APPLE_KEY_ID,
      key: appleKey,
      servicesId: process.env.APPLE_SERVICES_ID,
    }),
    disableSignUp: INVITE_ONLY,
    ...(process.env.APPLE_BUNDLE_ID ? { appBundleIdentifier: process.env.APPLE_BUNDLE_ID } : {}),
  }
}

/** Which social buttons the client should draw. Read by /api/config. */
export const socialEnabled = () => Object.keys(socialProviders)

// The native Google SDK has to be initialised with the iOS OAuth client, which is a different
// client id from the web one. It is not a secret (it ships inside every copy of the app), and
// serving it here keeps the app from hard-coding a value that belongs to the deployment.
export const googleIosClientId = () => process.env.GOOGLE_CLIENT_ID_IOS || null

/* ---------- MCP: Claude / ChatGPT as OAuth clients ---------- */
//
// Claude (custom connectors) and ChatGPT (connectors) talk to a *remote* MCP server, and both
// refuse one that is not behind OAuth 2.1: they discover the authorization server from the
// resource, register themselves (dynamic client registration — there is no developer console a
// user could paste a client id from), run PKCE, and send the token back as a bearer. Better
// Auth's `mcp()` is that authorization server, layered on the identity this file already owns,
// so connecting an assistant is "sign in the way you always do, then tap Allow" — no API keys
// for anyone to copy around.
//
// The resource identifier is the MCP endpoint's own public URL. Tokens are audience-bound to it,
// which is what stops a token minted for some other resource from being replayed at this one.
export const MCP_RESOURCE = ORIGIN.replace(/\/+$/, '') + '/api/mcp'

// `mcp()` throws at construction unless the resource is https (or http on loopback, for
// development). A self-hosted box reached at http://192.168.x.x would otherwise fail to boot at
// all — so the feature switches itself off there instead, loudly, and sign-in keeps working.
// MCP_OAUTH=0 turns it off on purpose.
const mcpResourceOk = (() => {
  try {
    const u = new URL(MCP_RESOURCE)
    return u.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  } catch { return false }
})()
export const MCP_OAUTH = mcpResourceOk && !/^(0|false|no|off)$/i.test(process.env.MCP_OAUTH || '')
if (!MCP_OAUTH) {
  console.warn(mcpResourceOk
    ? '[auth] MCP_OAUTH is off — Claude/ChatGPT cannot connect'
    : `[auth] MCP OAuth disabled: ${MCP_RESOURCE} is not https, and OAuth clients will not accept that`)
}

const mcpPlugins = MCP_OAUTH ? [
  // The OAuth provider signs its access tokens with the JWT plugin's keys (JWKS at
  // /api/auth/jwks). The header is off because nothing in this app wants a JWT on every
  // session read; the bearer() plugin below is what the native app uses.
  jwt({ disableSettingJwtHeader: true }),
  mcp({
    resource: MCP_RESOURCE,
    // Both pages are hash routes of the SPA rather than paths of their own: the app is built
    // with a relative base (it also ships inside Capacitor), so /oauth/login would try to load
    // /oauth/assets/… and get index.html back. The provider appends `?<signed query>` to these,
    // which lands inside the hash, where HashRouter hands it to the view as location.search.
    loginPage: '/#/oauth/login',
    consentPage: '/#/oauth/consent',
    // Claude and ChatGPT register themselves on first connect; neither can hold a secret, so
    // they register as public clients and PKCE (S256, required by default) is what protects
    // the code. Anyone can register a client this way — which is fine, because a client can do
    // nothing until a signed-in person approves it on the consent screen, which names it.
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    // Neither client reliably says application_type; "web" would reject a native loopback
    // redirect (Claude Desktop / Claude Code), so infer it from the redirect URIs instead.
    clientRegistrationDefaultApplicationType: 'infer',
    // offline_access is what earns a refresh token, so a connector keeps working past the
    // hour an access token lives without sending the person back through sign-in.
    scopes: ['openid', 'profile', 'email', 'offline_access'],
  }),
] : []

// Exported so the admin views can read the user table directly. Better Auth owns writes to
// identity; these are read-mostly views the app already had.
export const pool = new Pool({ connectionString: process.env.DATABASE_URL })

export const auth = betterAuth({
  database: pool,
  baseURL: ORIGIN,
  basePath: '/api/auth',
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins: TRUSTED,
  // Better Auth only limits attempts by itself when NODE_ENV is production, which is true in the
  // Docker image and nowhere else. server.js sets the header, replacing whatever a client sent.
  rateLimit: { enabled: true },
  advanced: { ipAddress: { ipAddressHeaders: [CALLER_IP_HEADER] } },
  // Resolving the address for the limiter would also write it into every session row. This app
  // keeps nobody's address unless asked to (AUDIT_IP), so it stops at the limiter's memory.
  databaseHooks: { session: { create: { before: async session => ({ data: { ...session, ipAddress: null } }) } } },
  // The JWT plugin's own /token mints a session JWT; the OAuth provider's token endpoint is
  // /oauth2/token, and the two must not both be reachable or clients get the wrong kind.
  ...(MCP_OAUTH ? { disabledPaths: ['/token'] } : {}),
  // Email/password is deliberately off: the whole point of this app's sign-in is that there
  // is no password to phish or reuse. Email exists only as a recovery channel, added later.
  emailAndPassword: { enabled: false },
  socialProviders,
  account: {
    accountLinking: {
      // Someone who signed up with a passkey and later taps "Sign in with Apple" on their phone
      // is the same person and must land in the same profile — a second account would strand
      // their training history behind a login they no longer use. Apple and Google both verify
      // the address before asserting it, which is what makes linking on email safe here.
      enabled: true,
      trustedProviders: ['apple', 'google'],
    },
  },
  emailVerification: {
    sendOnSignUp: false,
    sendVerificationEmail: async ({ user, url }) => {
      await send({ to: user.email, ...confirmEmail(url, user.name) })
    },
  },
  user: {
    additionalFields: {
      // Mirrors the old db.json `admin` flag. ADMIN_UIDS still works as an env-level
      // override so a fresh instance can promote its first user without SQL.
      admin: { type: 'boolean', required: false, defaultValue: false, input: false },
      // Locks an account out everywhere without deleting it or its training data. `input:
      // false` so it can never be set through the sign-up payload.
      banned: { type: 'boolean', required: false, defaultValue: false, input: false },
    },
  },
  session: {
    // 90 days, matching what the hand-rolled cookie did: someone training a few times a
    // week stays signed in, a stolen token does not stay good for a year.
    expiresIn: 60 * 60 * 24 * 90,
    updateAge: 60 * 60 * 24,
  },
  plugins: [
    passkey({
      rpID: RP_ID,
      rpName: RP_NAME,
      // The ONE value the native app hinges on. iOS signs the assertion with the domain
      // from the app's Associated Domains entitlement (https://mygym.rlz.cl), while the web
      // build signs with its page origin. Both must be accepted or one of the two clients
      // can never sign in. This is a list for exactly that reason.
      origin: [ORIGIN, `https://${RP_ID}`],
      authenticatorSelection: {
        residentKey: 'required',      // discoverable, so sign-in needs no username first
        userVerification: 'preferred',
      },
      registration: {
        // Sign-up IS the passkey ceremony — there is no account to log into first. This is
        // what the old POST /api/register/options did, and it is why the flow feels like
        // "tap once and you're in" rather than a form.
        requireSession: false,
        resolveUser: async ({ ctx, context }) => {
          const name = String(ctx.query?.name ?? '').trim().slice(0, 40)
          if (!name) throw ctx.error('BAD_REQUEST', { message: 'name required' })
          // The invite code travels as `context`: the endpoint's schema drops any parameter it
          // does not know, and `context` is the one it also hands to afterVerification. Only
          // checked here — a ceremony the person abandons must not cost them their code.
          if (INVITE_ONLY && !signup.isOpen(context)) {
            throw ctx.error('FORBIDDEN', { message: 'a valid invite code is required' })
          }
          return { id: crypto.randomUUID(), name, displayName: name }
        },
        // The plugin stores the passkey but never creates the account it belongs to, so without
        // this every sign-up ended in "User not found". It runs once the passkey is verified, in
        // the same transaction as the passkey and the session.
        afterVerification: async ({ ctx, user, context }) => {
          // Someone signed in and adding another passkey already has an account.
          if (await ctx.context.internalAdapter.findUserById(user.id)) return
          if (INVITE_ONLY && !signup.burn(context, user.id)) {
            throw ctx.error('FORBIDDEN', { message: 'a valid invite code is required' })
          }
          // Same reserved address migrated profiles carry: it reads as "no recovery email yet".
          await ctx.context.internalAdapter.createUser({
            id: user.id, name: user.name, email: `${user.id}@passkey.invalid`, emailVerified: false,
          })
          signup.created()
        },
      },
    }),
    // Recovery. A passkey that never reached iCloud is otherwise a dead account, and for a
    // public app that is a support burden measured in lost training histories. A signed link
    // to a verified address gets you back in, where you register a fresh passkey.
    //
    // NOT a second way to log in day to day: passkeys stay the front door. This is the
    // fire escape, which is why it is short-lived and single-use.
    magicLink({
      expiresIn: 600,                 // 10 minutes
      // Nobody signs up by email — an account only ever begins with a passkey ceremony, so a
      // link to an unknown address must not quietly mint an account.
      disableSignUp: true,
      sendMagicLink: async ({ email, url, token }, request) => {
        // Migrated accounts carry a reserved @passkey.invalid address. Sending there would
        // bounce; worse, it would tell the caller a mail is on its way when it never can be.
        if (email.endsWith('@passkey.invalid')) {
          console.warn('[auth] recovery requested for an account with no real email')
          return
        }
        // Only a PROVEN address opens the fire escape. Without this check, setting your
        // recovery address to someone else's mailbox would hand them your account — and
        // pointing it at a stranger's would hand yours to them.
        const row = (await pool.query('select name, "emailVerified" from "user" where email = $1', [email])).rows[0]
        if (!row?.emailVerified) {
          console.warn('[auth] recovery requested for an unverified address — not sending')
          return
        }
        const name = row.name
        await send({ to: email, ...recoveryEmail(url, name) })
      },
    }),
    // Native apps get a token in a `set-auth-token` response header and send it back as
    // `Authorization: Bearer …`, because cookies do not survive the origin change.
    bearer(),
    ...mcpPlugins,
  ],
})

export const ADMIN_UIDS = (process.env.ADMIN_UIDS || '').split(',').map(s => s.trim()).filter(Boolean)
export const isAdmin = user => !!user && (user.admin === true || ADMIN_UIDS.includes(user.id))
export { TRUSTED as TRUSTED_ORIGINS }

/* ---------- read-only views for the admin dashboard ---------- */
export const listUsers = async () => (await pool.query(
  `select u.id, u.name, u.email, u."createdAt", u.admin, u.banned,
          (select count(*) from passkey p where p."userId" = u.id)::int as passkeys
     from "user" u order by u."createdAt"`)).rows

export const findUser = async id =>
  (await pool.query('select id, name, email, "createdAt", admin, banned from "user" where id = $1', [id])).rows[0] || null

export const setBanned = async (id, banned) => {
  await pool.query('update "user" set banned = $2, "updatedAt" = now() where id = $1', [id, banned])
  // A banned account keeps its data but loses every live session, on every device.
  if (banned) await pool.query('delete from session where "userId" = $1', [id])
}

export const countUsers = async () => Number((await pool.query('select count(*)::int as n from "user"')).rows[0].n)

/** Set (or replace) the recovery address. Unverified until the owner clicks the link. */
export async function setRecoveryEmail(userId, email) {
  const clean = String(email || '').trim().toLowerCase()
  // Deliberately loose: the confirmation mail is the real validator. A regex that rejects a
  // deliverable address is worse than one that lets an undeliverable one through.
  if (!/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(clean)) return { ok: false, error: 'that does not look like an email address' }
  if (clean.endsWith('@passkey.invalid')) return { ok: false, error: 'reserved domain' }
  const taken = await pool.query('select id from "user" where lower(email) = $1 and id <> $2', [clean, userId])
  if (taken.rowCount) return { ok: false, error: 'that address is already on another account' }
  await pool.query('update "user" set email = $2, "emailVerified" = false, "updatedAt" = now() where id = $1', [userId, clean])
  return { ok: true, email: clean }
}
