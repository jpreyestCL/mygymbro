import { describe, it, expect } from 'vitest'
import { auditCat, auditLabel, auditReason, auditLine, fmtWhen } from './audit.js'

// Every event name the server can emit, read out of api/server.js rather than restated here.
// A hardcoded list is the thing this test exists to prevent: it drifts silently, and then the
// dashboard prints a dotted identifier at a person. Two shapes to collect:
//   - literal calls, `audit(req, 'admin.user.disable', …)`
//   - the AUTH_EVENTS table, whose base names the server suffixes with .ok / .fail
import fs from 'node:fs'
import path from 'node:path'

const SERVER = fs.readFileSync(path.join(process.cwd(), '..', 'api', 'server.js'), 'utf8')
const COACH_ROUTES = (() => {
  try { return fs.readFileSync(path.join(process.cwd(), '..', 'api', 'coach', 'routes.js'), 'utf8') }
  catch { return '' }
})()

const WHOOP = (() => {
  try { return fs.readFileSync(path.join(process.cwd(), '..', 'api', 'whoop.js'), 'utf8') }
  catch { return '' }
})()

const literalEvents = [...`${SERVER}\n${COACH_ROUTES}\n${WHOOP}`.matchAll(/\baudit(?:\?.)?\(\s*req\s*,\s*'([a-z][a-z0-9.]*)'/g)].map(m => m[1])
const authBases = [...SERVER.matchAll(/^\s*\[\/.*?\/,\s*'([a-z][a-z0-9.]*)'\],\s*$/gm)].map(m => m[1])
const EVENTS = [...new Set([
  ...literalEvents,
  ...authBases.flatMap(base => [base + '.ok', base + '.fail']),
])]

// Reason codes: the fixed vocabulary the server stores in `msg` on a failure.
const REASONS = [
  'challenge-expired', 'unknown-credential', 'verify-error', 'not-verified',
  'user-missing', 'account-disabled', 'credential-exists', 'invite-invalid', 'invite-rejected',
  ...[...SERVER.matchAll(/'http-' \+ res\.statusCode/g)].length
    ? ['http-400', 'http-401', 'http-403', 'http-404', 'http-409', 'http-422', 'http-429', 'http-500']
    : [],
]

describe('auditLabel', () => {
  it('actually found the server\u2019s events (guards the scrape itself)', () => {
    // A regex that silently matches nothing would make every assertion below vacuous.
    expect(EVENTS.length).toBeGreaterThan(10)
    expect(EVENTS).toContain('admin.denied')
    expect(EVENTS).toContain('auth.login.ok')
    expect(EVENTS).toContain('auth.login.fail')
  })

  it('has a sentence for every event the server emits', () => {
    for (const ev of EVENTS) {
      expect(auditLabel(ev), ev).not.toBe(ev)
      expect(auditLabel(ev)).toMatch(/^[A-Z]/)
    }
  })

  it('shows an unknown event raw instead of rendering undefined', () => {
    // A dashboard one version behind the server must still say something truthful.
    expect(auditLabel('auth.something.new')).toBe('auth.something.new')
    expect(auditLabel(undefined)).toBe('Unknown event')
    expect(auditLabel('')).toBe('Unknown event')
  })
})

describe('auditCat', () => {
  it('takes the filter category from the first segment', () => {
    expect(auditCat('auth.login.ok')).toBe('auth')
    expect(auditCat('admin.invite.create')).toBe('admin')
  })
  it('survives a missing event name', () => {
    expect(auditCat(undefined)).toBe('')
  })
  it('puts every known event in exactly auth or admin', () => {
    expect([...new Set(EVENTS.map(auditCat))].sort()).toEqual(['admin', 'auth'])
  })
})

describe('auditReason', () => {
  it('has plain English for every reason code', () => {
    for (const m of REASONS) {
      expect(auditReason(m), m).not.toBe(m)
      expect(auditReason(m).length).toBeGreaterThan(3)
    }
  })
  it('falls back to the raw code and tolerates none at all', () => {
    expect(auditReason('brand-new-code')).toBe('brand-new-code')
    expect(auditReason(undefined)).toBe('')
  })
})

describe('auditLine', () => {
  it('names the person who did it', () => {
    expect(auditLine({ ev: 'auth.login.ok', ok: true, uid: 'u1', name: 'Duarte' }))
      .toEqual({ title: 'Signed in', sub: 'Duarte' })
  })

  it('shows both sides of an admin action', () => {
    const l = auditLine({ ev: 'admin.user.disable', ok: true, uid: 'a', name: 'Duarte', tgt: 'b', tname: 'Ana' })
    expect(l.title).toBe('Disabled an account')
    expect(l.sub).toBe('Duarte · → Ana')
  })

  it('translates the reason on a failure but not the invite code on a success', () => {
    expect(auditLine({ ev: 'auth.login.fail', ok: false, msg: 'unknown-credential' }).sub)
      .toBe('unknown caller · unknown passkey')
    // admin.invite.* put the actual code in msg — that must not be run through auditReason.
    expect(auditLine({ ev: 'admin.invite.create', ok: true, name: 'Duarte', msg: 'A1B2C3D4' }).sub)
      .toBe('Duarte · A1B2C3D4')
  })

  it('says "unknown caller" only when a failure carries no identity', () => {
    expect(auditLine({ ev: 'auth.login.fail', ok: false }).sub).toBe('unknown caller')
    // A successful event without a name is not an anonymous attacker, so it stays blank.
    expect(auditLine({ ev: 'auth.logout', ok: true }).sub).toBe('')
  })

  it('falls back to the uid when the name was never recorded', () => {
    expect(auditLine({ ev: 'auth.login.fail', ok: false, uid: 'Xy1', msg: 'user-missing' }).sub)
      .toBe('Xy1 · the passkey points at a profile that no longer exists')
  })

  it('appends the network when the operator opted into IPs', () => {
    expect(auditLine({ ev: 'auth.login.ok', ok: true, name: 'Duarte', ip: '203.0.113.0/24' }).sub)
      .toBe('Duarte · 203.0.113.0/24')
  })

  it('renders nothing rather than throwing on a missing record', () => {
    expect(auditLine(undefined)).toEqual({ title: '', sub: '' })
  })
})

describe('fmtWhen', () => {
  const at = (y, m, d, h, min) => new Date(y, m - 1, d, h, min).getTime()
  const now = at(2026, 8, 23, 15, 0)   // Sunday

  it('says "today" for the same calendar day', () => {
    expect(fmtWhen(at(2026, 8, 23, 9, 5), now)).toMatch(/^today /)
    expect(fmtWhen(at(2026, 8, 23, 0, 1), now)).toMatch(/^today /)
  })

  it('uses the weekday inside the last six days', () => {
    const s = fmtWhen(at(2026, 8, 21, 18, 30), now)
    expect(s).not.toMatch(/^today/)
    expect(s).toMatch(/^[A-Za-zÀ-ÿ.]+ \d/)
  })

  it('falls back to a date once it is older', () => {
    expect(fmtWhen(at(2026, 8, 12, 14, 32), now)).toMatch(/\d/)
    expect(fmtWhen(at(2026, 8, 12, 14, 32), now)).not.toMatch(/^today/)
  })

  it('always carries a time of day — that is the whole point of not reusing fmtDate', () => {
    for (const ts of [at(2026, 8, 23, 9, 5), at(2026, 8, 21, 18, 30), at(2026, 8, 12, 14, 32)]) {
      expect(fmtWhen(ts, now)).toMatch(/\d{1,2}[:.]\d{2}/)
    }
  })

  it('does not call a future timestamp "3 days ago"', () => {
    // Clock skew between server and browser is real; a tomorrow must not read as a weekday.
    expect(fmtWhen(at(2026, 8, 30, 10, 0), now)).not.toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/)
  })

  it('returns an empty string for a missing timestamp', () => {
    expect(fmtWhen(0)).toBe('')
    expect(fmtWhen(undefined)).toBe('')
  })
})
