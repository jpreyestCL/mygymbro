# Self-hosting openGym

openGym is two small containers (a web server and an API) plus a folder of your data.
This guide takes you from "just cloned it" to "using it from my phone over the internet".

## 1. Run it locally (5 minutes)

Requirements: [Docker](https://docs.docker.com/get-docker/) with the Compose plugin.

```bash
git clone https://github.com/DuarteSantos8/gym-app opengym
cd opengym
cp .env.example .env
docker compose pull   # prebuilt images from ghcr.io (amd64 + arm64) — or skip and build from source
docker compose up -d
```

- First start downloads the exercise images/GIFs (~140 MB) once into `app/img` and `app/gif`.
- Open **http://localhost:8080** and create a profile with a passkey.
- Rather build from source than pull prebuilt images? Skip `docker compose pull` and run
  `docker compose up -d --build` instead — no Node needed locally either way.

Check it's healthy:

```bash
docker compose ps
curl http://localhost:8080/api/health      # {"ok":true,...}
```

Logs: `docker compose logs -f`. Stop: `docker compose down`.

## 2. Understand the passkey requirement (important)

openGym signs you in with **passkeys** (WebAuthn). Browsers enforce two rules:

1. Passkeys are bound to an exact **hostname** (`RP_ID`).
2. They only work over **HTTPS** — with one exception: `http://localhost`.

So `http://localhost:8080` works on the machine running Docker, but **another device (your
phone) cannot use `http://<your-LAN-ip>:8080`** — that's neither localhost nor HTTPS, so the
passkey prompt won't appear. To use openGym from your phone you need a real HTTPS hostname.

(You can still open it over LAN in **guest mode**, which stores data only in that browser.)

## 3. Expose it over HTTPS on your own domain

Put openGym behind something that terminates TLS for a hostname you control, then point it at
the `web` container. Pick whichever you already run:

### Option A — Cloudflare Tunnel (no open ports)

1. Create a tunnel and route `gym.example.com` → `http://<docker-host>:8080`.
2. Cloudflare gives you HTTPS automatically.

### Option B — Caddy (automatic Let's Encrypt)

```caddy
gym.example.com {
    reverse_proxy localhost:8080
}
```

### Option C — Traefik / nginx / Nginx Proxy Manager

Route `gym.example.com` (HTTPS) → `web:80` (or `<docker-host>:8080`). Any reverse proxy works —
openGym only needs the browser to reach it over `https://gym.example.com`.

Then set your domain in `.env` and restart:

```bash
# .env
RP_ID=gym.example.com
ORIGIN=https://gym.example.com
WEB_PORT=8080
RP_NAME=openGym
```

```bash
docker compose up -d
```

Visit `https://gym.example.com`, create your profile, and add it to your home screen
(iOS: Share → Add to Home Screen · Android: ⋮ → Add to Home screen).

> Changing `RP_ID` later invalidates existing passkeys (they were bound to the old hostname).
> Pick your domain before people register.

## 4. Multiple users

Anyone who can reach the URL can create their own profile — each gets isolated data. That's the
default: open signup, no admin.

If you'd rather control who gets in, two optional settings in `.env` turn that around:

```bash
ADMIN_UIDS=youruserid      # comma-separated; these users get the admin dashboard
INVITE_ONLY=1              # new profiles need an invite code
CLIENT_IP_HEADER=cf-connecting-ip   # only behind Cloudflare: whose sign-in attempts to count
ALLOW_GUEST=0              # hide "Continue without account" on the login screen
```

Register your own passkey profile first, then find your id — identity lives in Postgres in this
fork, so `select id, name from "user";` — and put it in `ADMIN_UIDS`.

## Sign in with Apple / Google (optional)

Passkeys are the way in on the web and need no configuration. The native app cannot use them:
inside the Capacitor WebView `navigator.credentials` signs the assertion with the
`capacitor://localhost` origin rather than the associated domain, so it can never match your
`RP_ID`. Social sign-in is how the app gets in, and it is off until you set these:

```bash
GOOGLE_CLIENT_ID=...apps.googleusercontent.com       # "Web" OAuth client
GOOGLE_CLIENT_SECRET=GOCSPX-...
GOOGLE_CLIENT_ID_IOS=...apps.googleusercontent.com   # "iOS" OAuth client — only for the app
APPLE_SERVICES_ID=your.services.id                   # Apple's web flow identifies the app by this
APPLE_BUNDLE_ID=your.bundle.id                       # the native flow uses the bundle id instead
APPLE_TEAM_ID=XXXXXXXXXX
APPLE_KEY_ID=XXXXXXXXXX
APPLE_KEY_PATH=/path/to/AuthKey_XXXXXXXXXX.p8        # or APPLE_PRIVATE_KEY with the contents
```

Redirect URIs are `https://<your host>/api/auth/callback/google` and `.../apple`. Each provider
appears only when its whole set is present, so a partial configuration shows no button rather
than a broken one, and `/api/config` tells the client which to draw.

Apple issues no static client secret: the server signs a short-lived JWT with your `.p8` on every
boot, so nothing expires silently six months later. Keep the key outside the checkout.

**`GOOGLE_CLIENT_ID_IOS` and the app's `Info.plist` must be changed together.** Google's iOS SDK
returns through a URL scheme that is that client id with its parts reversed
(`com.googleusercontent.apps.<id>`), and a URL scheme is baked into the bundle at build time — it
cannot be served from `/api/config` like the id itself. Change one without rebuilding the other
and the app terminates when someone taps the button.

`ALLOW_GUEST=0` removes the local-only guest entrance, for an instance where every profile should
be a real account. It is allowed by default, and the switch is deliberately asymmetric: a client
that cannot reach `/api/config` keeps showing the entrance, because "the server did not answer"
must not read the same as "guests are disabled" and lock people out of their own instance. Someone
already in guest mode is signed out on their next boot, since a guest never authenticates and so
has no request to refuse. You'll get an **Admin dashboard** link in Settings: who's training
right now, each user's workout history and body weight, the ability to disable an account (signed
out and locked out everywhere until you re-enable it), and — with `INVITE_ONLY=1` — generating and
revoking invite codes. Existing accounts keep working when you switch invite-only on. Admin access
is gated by your passkey and enforced server-side, so it needs no separate login.

### The activity log

The admin dashboard carries an **Activity log**: sign-ins, sign-outs, the attempts that failed,
passkey and recovery-address changes, and every admin action. It is on by default — it records
strictly less than the instance already holds, and a security feature that ships switched off
protects nobody.

It is one JSON object per line in `$DATA_DIR/audit.log`, appended and never rewritten, so `jq`
reads it directly. Four settings:

```bash
AUDIT_LOG=0                # switch the log off entirely (the card disappears too)
AUDIT_MAX=5000             # keep at most this many events; 0 = no count cap
AUDIT_DAYS=90              # discard events older than this; 0 = no age cap
AUDIT_IP=net               # off (default) | net (/24, /48) | full
```

`AUDIT_IP` is off by default because an address is the one field here that says where somebody
physically is. `net` keeps enough to tell one source from another without pointing at a person.
Behind Cloudflare — as `mygym.rlz.cl` is — the client comes from `CF-Connecting-IP`, which is
read first: a Cloudflare tunnel does not forward the client in `X-Forwarded-For`, and that header
then carries only the tunnel's own container, which looks like a valid answer and is not.

Clearing the log is itself logged, and the event counter is not reset, so a clear always leaves a
visible gap in the ids rather than a clean slate.

Prefer to keep the whole thing off the open internet? A VPN or an auth proxy (Authelia, Cloudflare
Access…) in front still works, and composes with the above.

## Claude & ChatGPT (MCP connector)

Each signed-in profile can let Claude or ChatGPT read its training data from
**Settings → Account → Claude & ChatGPT**, which shows the URL to paste
(`https://your-domain/api/mcp`) and the steps for both assistants. The assistant registers
itself, the person signs in the usual way and approves it on a consent screen; Better Auth is the
OAuth 2.1 server, so there are no API keys to hand out. Details in `mcp/README.md`.

It needs three things on top of a normal install:

1. **HTTPS.** OAuth clients refuse plain http, so the feature switches itself off on an http
   `ORIGIN` (and `MCP_OAUTH=0` switches it off on purpose).
2. **The new tables**, once after upgrading — with the same environment as the api:
   ```bash
   cd api && npm run migrate:auth          # --dry-run prints the SQL instead
   ```
3. **The MCP package next to the api** (`cd mcp && npm ci --omit=dev`) — the slim api Docker
   image does not contain it, and `/api/mcp` answers 503 there — and a reverse proxy that sends
   `/.well-known/oauth-authorization-server…`, `/.well-known/oauth-protected-resource…` and
   `/.well-known/openid-configuration…` to the api, not only `/api/`. The bundled `nginx.conf`
   already does; with Caddy, add `handle /.well-known/oauth-* { reverse_proxy api:3000 }`.

### Create routines from a connected assistant

In **Settings → Account → Claude & ChatGPT**, enable **Allow routine creation** for
the assistant you want to grant access to. Ask it to create a session using your
recent workouts and, if connected, your WHOOP recovery and sleep. The hosted MCP
can search the exercise catalog, save a new routine, and assign it to a calendar
date. Creating a routine does not log a workout. A date with an existing plan
requires an explicit replacement request.

### WHOOP (optional)

With WHOOP app credentials set, **Settings → Account → WHOOP** lets each profile connect its own
WHOOP account, and the connector gains five read-only tools — `whoop_recovery`, `whoop_sleep`,
`whoop_strain`, `whoop_workouts` and `training_vs_recovery`, which lines each day's gym session
up with that morning's recovery and the night before it.

1. Create an app at [developer.whoop.com](https://developer.whoop.com) with every `read:*` scope
   and the redirect URI `https://your-domain/api/whoop/callback` (exactly — WHOOP compares it
   byte for byte).
2. Set `WHOOP_CLIENT_ID` and `WHOOP_CLIENT_SECRET` on the api and restart it.
   `WHOOP_REDIRECT_URI` overrides the redirect if the api is not reached at `ORIGIN`.

Tokens are stored per profile in `$DATA_DIR/whoop-<uid>.json`, encrypted with a key derived from
`$DATA_DIR/secret` — back the two up together or the connection reads as gone and has to be made
again. Nothing is ever written to WHOOP (its API has no write scopes); finished workouts reach
WHOOP from the iPhone app through Apple Health instead.

## 5. Backups

Everything is in `./data`:

```bash
tar czf opengym-backup-$(date +%F).tar.gz data/
```

That archive contains all profiles, passkeys and workout history. Restore by unpacking it back
into the project folder. (Individual users can also export their own data as JSON from Settings.)

## 6. Notifications

openGym can push two kinds of alert to your phone/desktop, even when the app isn't open:
rest-timer-over, and a reminder on days you have a workout planned but haven't logged one yet.
Turn it on per-profile in **Settings → Notifications** (requires a signed-in passkey profile and
HTTPS — see section 3).

No setup needed server-side, and nothing to configure per timezone: VAPID keys are generated on
first run and saved to `./data/vapid.json`, and each user's browser reports its own timezone
automatically when they turn the reminder on — it fires at their local time, and follows them if
they travel, regardless of what timezone the server itself runs in.

**Keep screen awake** (Settings → *During a workout*) has the same transport requirement: the
Wake Lock API is only available over HTTPS or on `http://localhost`, so on a plain-LAN-IP
instance the switch shows as unsupported. Nothing to configure server-side either way, and iOS
refuses the lock while the phone is in Low Power Mode.

## 7. Updating

Running prebuilt images:

```bash
git pull                    # picks up compose/config changes
docker compose pull
docker compose up -d
```

Building from source instead:

```bash
git pull
docker compose up -d --build
```

The app shell is versioned (`?v=N`) so clients pick up changes on next load. Your `./data` and the
downloaded media are untouched.

**Running from a git checkout made before 2027?** `data/` used to be tracked, and the update that
stops tracking it deletes those files from the working copy. Copy the folder first and put it back:

```bash
docker compose down && cp -a data ../opengym-data-backup
git checkout -- data && git pull
mkdir -p data && cp -a ../opengym-data-backup/. data/ && docker compose up -d
```

If your `data/secret` or `data/vapid.json` came with the repository rather than being generated by
your server, delete both before starting: they are public. New ones are created on boot; people
turn notifications on again, and WHOOP and Coach accounts are reconnected.

## Troubleshooting

| Symptom | Fix |
|---|---|
| No passkey prompt on my phone | You're on `http://` or an IP, not HTTPS. Set up a domain (section 3). |
| "verification failed" on login | `RP_ID`/`ORIGIN` don't match the URL in the address bar. Make them exact, restart. |
| Media didn't download | `docker compose logs media`. Re-run `docker compose up -d`, or run `./scripts/fetch-media.sh`. |
| Port 8080 already used | Set `WEB_PORT=9090` in `.env` (and update `ORIGIN` for local testing). |
| No "Notifications" option in Settings | Requires a signed-in profile and HTTPS (or `localhost`) — guest mode and plain HTTP over LAN can't subscribe. |
| Day reminder fires at the wrong time | Toggle it off and on in Settings so it re-detects your browser's timezone (also happens automatically on every app load — see section 6). |
| Claude/ChatGPT says it cannot connect, or loops back to sign-in | `curl https://your-domain/.well-known/oauth-protected-resource/api/mcp` must return JSON from the api (not the app's HTML) — fix the proxy rule above. Then check `npm run migrate:auth` ran and `ORIGIN` is https. |
| Want to reset a stuck login | Delete the cookie in your browser; sessions are just signed cookies. |
| `docker compose pull` fails with "denied" / "unauthorized" | The prebuilt images aren't published yet, or need to be, or the GHCR package is still private — build from source instead (`docker compose up -d --build`). |
