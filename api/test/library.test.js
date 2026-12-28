import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CATALOGUE_ADDITIONS } from '../coach/payload.js';

const root = new URL('../../', import.meta.url);

// Forgetting to regenerate is silent otherwise: the web has the new exercise, phones never do.
test('library.json was regenerated after the last catalogue change', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('scripts/build-coach-library.mjs', root)), '--check']);
});

test('every exercise sent to installed apps is whole and has its media', () => {
  assert.ok(CATALOGUE_ADDITIONS.some(e => e.id === 'f0002'));
  for (const e of CATALOGUE_ADDITIONS) {
    assert.ok(e.n && e.bp && e.tg && e.eq && e.st.length && Array.isArray(e.sm), e.id);
    for (const f of ['gif/' + e.gif, 'img/' + e.img]) assert.ok(existsSync(new URL('media/' + f, root)), f);
  }
});
