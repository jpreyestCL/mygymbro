// Bring the Postgres schema up to what Better Auth and its plugins expect.
//
//   DATABASE_URL=... BETTER_AUTH_SECRET=... ORIGIN=... node migrate-auth.js [--dry-run]
//
// Needed once after an upgrade that adds a plugin — the MCP/OAuth provider added `jwks`,
// `oauthClient`, `oauthResource`, `oauthClientResource`, `oauthRefreshToken`,
// `oauthAccessToken`, `oauthConsent` and `oauthClientAssertion`. It only creates what is
// missing (tables, columns, indexes) and refuses to add a required column to a populated table,
// so it is safe to run on a live database and safe to run twice.
//
// Run it with the SAME environment the server uses: the plugin list depends on ORIGIN (MCP turns
// itself off on a non-https origin), and a migration planned without it would skip the tables
// the running server then looks for.
import { getMigrations } from 'better-auth/db/migration'
import { auth, pool } from './auth.js'

const dry = process.argv.includes('--dry-run')
try {
  const plan = await getMigrations(auth.options)
  const created = plan.toBeCreated.map(t => t.table)
  const added = plan.toBeAdded.map(t => `${t.table}(${Object.keys(t.fields).join(', ')})`)
  if (plan.unsafeChanges.length) console.error('refused:\n  ' + plan.unsafeChanges.join('\n  '))
  if (!created.length && !added.length && !plan.toBeAddedIndexes.length) {
    console.log('schema is up to date')
  } else if (dry) {
    console.log(await plan.compileMigrations())
  } else {
    await plan.runMigrations()
    console.log('created:', created.join(', ') || '—')
    console.log('added:  ', added.join(', ') || '—')
  }
} catch (e) {
  console.error('migration failed:', e.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
