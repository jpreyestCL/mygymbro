#!/usr/bin/env node
/* Generates api/coach/library.json from the frontend's exercise dataset.
 *
 *   node scripts/build-coach-library.mjs           # write
 *   node scripts/build-coach-library.mjs --check   # fail if stale (CI)
 *
 * The API needs the catalogue for two things the client cannot do for it: validating that
 * every exercise id a proposal references actually exists (FR-16), and building payloads for
 * scheduled reviews, which run with nobody's browser open. Rather than teach the api build to
 * reach into frontend/, the index is generated and committed — the same arrangement the
 * translated instruction packs in src/instr/ already use.
 *
 * Only the fields the Coach reasons over are kept: an id, a name, and the three taxonomy
 * fields it filters on. Instructions, images and secondary muscles stay out — they would
 * quadruple a payload the model has no use for.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// exercises.js, not exercises-data.js: it appends the fork's additions to the dataset, and
// the API must accept their ids too.
const src = join(root, 'frontend', 'src', 'lib', 'exercises.js');
const out = join(root, 'api', 'coach', 'library.json');

const { EXDB } = await import(pathToFileURL(src).href);
const index = EXDB.map(e => ({ id: e.id, n: e.n, bp: e.bp, tg: e.tg, eq: e.eq }));
// The fork's own exercises, whole: GET /api/exercises serves these to apps installed before the
// exercise existed. The rest of the catalogue never changes between builds.
const additions = EXDB.filter(e => e.own);
const json = JSON.stringify({ generated_from: 'frontend/src/lib/exercises.js', count: index.length, exercises: index, additions }) + '\n';

if (process.argv.includes('--check')) {
  let current = null;
  try { current = readFileSync(out, 'utf8'); } catch { /* missing counts as stale */ }
  if (current !== json) {
    console.error('api/coach/library.json is out of date — run: node scripts/build-coach-library.mjs');
    process.exit(1);
  }
  console.log(`api/coach/library.json in sync (${index.length} exercises).`);
} else {
  writeFileSync(out, json);
  console.log(`Wrote ${out} — ${index.length} exercises, ${(json.length / 1024).toFixed(0)} KB.`);
}
