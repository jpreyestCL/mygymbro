# openGym MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) bridge that lets an external LLM
application (Claude Desktop, Cursor, Cline, Continue, etc.) read your openGym profile —
routines, workouts, body-weight log, estimated 1RMs, and muscle balance — from your own
self-hosted instance.

It supports two transports:

- **Streamable HTTP, behind OAuth** — the api mounts it at `https://<your-domain>/api/mcp` for
  **Claude** (custom connectors) and **ChatGPT** (connectors / developer mode). The person signs
  in with their usual passkey / Apple / Google and approves the assistant on a consent screen;
  Better Auth is the OAuth 2.1 authorization server. Nothing to install on the client side — see
  [Connect Claude or ChatGPT](#connect-claude-or-chatgpt-remote-oauth) below.
- **stdio** — a process spawned by a local LLM client (Claude Desktop, Cursor, …), pointed at a
  profile one of two ways:

- **local** — reads `state-<uid>.json` straight off the disk. For an LLM client running on the
  same box as the api. No authentication, because the filesystem is the boundary.
- **remote** — `GET /api/data` against the deployed instance with a bearer token. For a laptop
  talking to `https://mygym.rlz.cl`. This adds **no new server route**: `/api/data` is the
  endpoint the web client already syncs against, and Better Auth's `bearer()` plugin already
  accepts `Authorization: Bearer …` on it.

The LLM never sees passkeys, VAPID keys, or session secrets in either mode — only the training
state the app itself reads.

The numbers it answers with are computed by the **same pure functions the React UI uses**
(`frontend/src/lib/*.js`) — `estimate1RM`, `loadOfWorkouts`, `effectiveRoutine`, etc. — so a
"what's my bench 1RM?" answer matches the Stats screen exactly.

> Stdio is read-only. The hosted connector can create and schedule new routines when
> the profile grants that assistant permission in Settings.

## Connect Claude or ChatGPT (remote, OAuth)

In the app: **Settings → Account → Claude & ChatGPT** shows the URL to paste and the steps for
both assistants, and lists the ones already connected with a **Disconnect** button. The URL is
`ORIGIN + /api/mcp` — `https://mygym.rlz.cl/api/mcp` on the live instance.

What happens when someone pastes it:

1. The assistant calls `/api/mcp`, gets `401` with
   `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/api/mcp"`.
2. It reads that document (RFC 9728), then the authorization server's metadata at
   `/.well-known/oauth-authorization-server/api/auth` (RFC 8414).
3. It registers itself at `/api/auth/oauth2/register` (dynamic client registration — public
   client, no secret) and starts an authorization-code flow with PKCE S256.
4. The browser lands on `/#/oauth/login` (sign in the usual way) and `/#/oauth/consent`, which
   names the assistant and the host the code is sent to. **Allow** issues the code.
5. The access token is a JWT audience-bound to `ORIGIN/api/mcp`, verified in-process by
   `requireMcpAuth` (`@better-auth/mcp`) on every call; the refresh token keeps the connector
   alive past the hour.

Moving parts, all in this repo:

| Piece | Where |
|---|---|
| OAuth 2.1 server (`jwt()` + `mcp()` plugins) | `api/auth.js` |
| `/api/mcp`, `/.well-known/*` routing, connections list / revoke | `api/server.js` |
| MCP over HTTP (stateless, JSON responses, per-request profile) | `mcp/src/http.js` |
| Login / consent screens | `frontend/src/views/OAuth.jsx`, `frontend/src/lib/oauth-flow.js` |
| Settings sheet | `frontend/src/sheets.jsx` (`assistantsSheet`), opened from Settings |

Things worth knowing:

- **HTTPS only.** OAuth clients refuse a plain-http resource, so MCP switches itself off (with a
  warning at boot) when `ORIGIN` is not https — loopback excepted, for development.
  `MCP_OAUTH=0` turns it off on purpose. Either way `/api/config` then reports `mcp: null` and
  the app hides the Settings row.
- **The `mcp/` package must be installed next to the api** (`cd mcp && npm ci --omit=dev`): the
  api imports `mcp/src/http.js` lazily at boot. Without it `/api/mcp` answers `503` and
  `/api/config` reports `mcp: null`, so the app does not offer the connector. The slim Docker
  image builds from `./api` alone, so it has the OAuth server but not the tools.
- **Schema.** The provider adds tables (`jwks`, `oauthClient`, `oauthConsent`, …). Run
  `cd api && npm run migrate:auth` once, with the server's environment, after upgrading.
- **nginx** must send `/.well-known/oauth-*` and `/.well-known/openid-configuration*` to the api
  as well as `/api/` — see `nginx.conf`.
- **Disconnect is immediate.** It deletes the consent and the client's refresh and opaque
  access tokens; `/api/mcp` and `/api/auth/oauth2/userinfo` re-check the consent on every call,
  so a JWT access token that is still valid stops working too.
- **The login screen resumes only after a sign-in made on it.** The provider sends someone who
  is already signed in there only when their session does not satisfy the request (`max_age`,
  `prompt=login`); resuming with that session would loop.
- **Clients that omit `resource`** (pre-RFC 8707) get it filled in on the authorize request —
  query string for GET, form body for POST — because without it Better Auth issues an opaque
  token that `/api/mcp` cannot verify.

## Quick start (stdio)

### 1. Install

```bash
cd mcp
npm install
```

### 2. Point it at your data

### Local mode

The MCP server reads the same `DATA_DIR` the api writes to. Pick the profile to answer for.

> **This fork:** identity moved to Better Auth on Postgres, so `db.json` no longer lists users
> — it holds invites and push subscriptions. Training data did *not* move: it is still
> `state-<uid>.json`, which is why local mode works unchanged. With one profile the uid is
> auto-detected from the state file; with several, look it up with
> `select id, name from "user";` and set `OPENGYM_UID`.

```bash
# single-profile instance — the uid is auto-detected from the one state-*.json file:
OPENGYM_DATA=/path/to/data node src/index.js

# several profiles, or just to be explicit:
OPENGYM_UID=<your-uid> OPENGYM_DATA=/path/to/data node src/index.js
```

Point `OPENGYM_DATA` at the real data directory. On the deployed box that is
`/home/dev/apps/opengym-data`, **not** the repo's committed `./data` — see the deployment notes
in the root `CLAUDE.md`.

### Remote mode

Set `OPENGYM_URL` and the server switches to HTTP; `OPENGYM_DATA` is then ignored.

```bash
OPENGYM_URL=https://mygym.rlz.cl OPENGYM_TOKEN=<bearer-token> node src/index.js
```

`OPENGYM_TOKEN` is a Better Auth bearer token for the profile — the value of the
`set-auth-token` response header returned by a sign-in. The server calls `/api/me` once at
startup to resolve who the token belongs to, then `/api/data` per tool call, cached for
`OPENGYM_TTL_MS` (default 15000) so a burst of tool calls in one LLM turn costs one round trip.
Only GETs are ever issued.

### 3. Register with your LLM client

Add the server to your LLM client's MCP config. For Claude Desktop, edit
`claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`):

```jsonc
{
  "mcpServers": {
    "opengym": {
      "command": "node",
      "args": ["/absolute/path/to/openGym/mcp/src/index.js"],
      "env": {
        // local mode
        "OPENGYM_DATA": "/absolute/path/to/data",
        "OPENGYM_UID": "<your-uid>"   // optional — auto-detected with one profile

        // …or remote mode instead (OPENGYM_URL wins; OPENGYM_DATA is then ignored)
        // "OPENGYM_URL": "https://mygym.rlz.cl",
        // "OPENGYM_TOKEN": "<bearer-token>"
      }
    }
  }
}
```

For Cursor and other MCP-compatible clients, see the client's MCP docs — the same `command` +
`args` + `env` shape is what every stdio MCP server expects.

Restart the client; you should see the openGym tools appear with "serving profile \<name\>" on
the server's stderr.

## Tools

Gym-log tools:

| Tool | What it answers |
|---|---|
| `list_routines` | What routines are saved in my profile? (names + exercise counts) |
| `search_exercises` | Find exercise IDs by name, equipment or body part, including custom exercises. |
| `get_routine` | What does the Push Day routine prescribe? (sets/reps/weight per exercise) |
| `get_week_plan` | What's on my plan this week, including today with any date-specific override? |
| `list_workouts` | Recent sessions — newest first, with dates, sets done/planned, volume, duration, PRs. |
| `get_workout` | Full set-by-set breakdown of one session, by `workout_id` or by date. On a day with two sessions the date alone returns both ids to pick from rather than guessing at one. |
| `get_bodyweight` | Weigh-ins with the latest weight, the goal line, and deltas vs goal. |
| `estimate_1rm` | All-time best 1RM for an exercise + the trend, or a PR table across all exercises. |
| `muscle_balance` | Which muscles I've trained this week/month/all-time, ranked + which I've neglected. |

Each tool returns JSON the LLM can format as it likes; structured fields (sets, dates, levels)
are pre-formatted into human-readable labels in `src/labels.js` so the LLM doesn't need to
re-interpret them.

## How it reuses the training logic

The MCP server imports the training helpers under `frontend/src/lib/` directly as Node ESM
and calls the same functions the React UI does (`history.js`, `onerm.js`, `muscles.js`,
`exercises.js`). The numbers it returns match what the Stats screen shows, because they are
the same code.

The one lib file that wasn't Node-safe was `i18n.js` (Vite's `import.meta.glob` at module
top level) — split into `i18n-core.js` (pure, Node-safe) + `i18n.js` (Vite/React bits,
re-exports from core). `exercises.js` got a one-line `import.meta.env || {}` guard. No new
dependencies landed in `frontend/`, no public exports changed.

`scripts/check-node-loadable.mjs` guards that split. It runs under bare `node`, not vitest,
because being outside Vite *is* the check — a Vite-only import can land in a shared lib module,
leave every test green, and still kill this server at startup.

### Units

This fork stores the unit each set was logged in (`u`, absent meaning the profile's), so a raw
`s.w` is a number with no scale attached. Everything that leaves this server is therefore
normalised to the profile's unit first — via `wBase`/`setLabelIn`, the same helpers the UI uses
— and every payload names that unit. This matters more here than on screen: an LLM cannot see a
missing `u` and will happily average 100 kg with 225 lb into "162.5", with no error anywhere.
`test/units.test.js` pins it. Warm-up rows are reported as `warmup: true` and excluded from 1RM
estimates, matching the Stats screen.

## Design constraints honoured

- **One runtime dependency beyond the MCP SDK:** none. No database driver, no HTTP framework.
- **No new container.** stdio transport is spawned by the LLM client; the HTTP transport runs
  inside the existing api process. Nothing to add to `docker-compose.yml`.
- **No hand-rolled auth.** Local mode makes the filesystem the boundary. Remote mode reuses
  `/api/data` and Better Auth's existing bearer plugin. The HTTP transport's OAuth server is
  Better Auth too, on the same identity, so there is no second copy of the session logic to
  keep in step. No passkey material, VAPID keys, or session secrets ever cross any boundary.
- **Read-only.** Nothing here writes; remote mode issues GETs only, and there is a test that
  says so.
- **No telemetry.** Local mode makes no network calls at all; remote mode talks only to the
  `OPENGYM_URL` you set.

## Tests

```bash
cd mcp && npm test
```

70 cases across four files:

- `tools.test.js` (36) — JSON shape and the user-facing edge cases, seeded from
  `frontend/src/lib/demoSeed.js`: rest-day override, missing routine, zero-workout history, no
  synced state, superset links, three 1RM formulas. "Today" is pinned with
  `vi.useFakeTimers({ now: ..., toFake: ['Date'] })`.
- `units.test.js` (10) — mixed kg/lb histories, per-set `u` stamps, warm-up exclusion.
- `remote.test.js` (18) — mode selection, bearer auth, TTL caching, concurrent-refresh
  deduplication, and the error messages for a bad URL, a rejected token and a non-JSON body.
- `http.test.js` (6) — the HTTP transport: handshake, read-only annotations, and that two
  requests for two people in flight at once never read each other's profile.

The pure lib functions have their own tests in `frontend/src/lib/*.test.js`.

```bash
cd mcp && npm run check:node-loadable   # the import graph still loads under bare node
```

## Roadmap

- **Done (Phase 1):** read-only stdio, 8 tools, direct `./data` access.
- **Done (this fork):** remote mode over `/api/data` with a bearer token; per-set unit
  normalisation; warm-up-aware 1RM.
- **Phase 1.5:** a `progression_next` tool (what does the policy prescribe next?). No new
  deps; small surface area.
- **Done:** Hosted routine creation and one-off scheduling with `create_routine`.
  Enable **Allow routine creation** for the connected assistant in **Settings → Account →
  Claude & ChatGPT**. Existing plans are replaced only when explicitly requested.
- **Done:** Streamable HTTP transport behind OAuth (Better Auth), mounted by the api at
  `/api/mcp` — no extra container. Shares its read tools with stdio (`src/register.js`).

## License

AGPL-3.0-or-later, same as openGym.
