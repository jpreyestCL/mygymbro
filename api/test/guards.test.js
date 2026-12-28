import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, pushEndpointOk } from '../guards.js';
import { recoveryEmail, confirmEmail } from '../email.js';

test('a request target that is not a URL is refused, never thrown', () => {
  for (const bad of ['//', '//[/../api/health', 'http://']) assert.equal(parseTarget(bad), null, bad);
  assert.equal(parseTarget('/api/data?x=1').pathname, '/api/data');
});

test('push endpoints of the real services are accepted', () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://web.push.apple.com/QGx',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
    'https://wns2-by3p.notify.windows.com/w/?token=x',
  ]) assert.equal(pushEndpointOk(ok), true, ok);
});

test('a push endpoint cannot aim the server at its own network', () => {
  for (const bad of [
    'http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://2130706433/x',
    'https://169.254.169.254/latest', 'https://localhost/x', 'https://db/x', 'https://nas.local/x',
    'https://api.internal./x', 'https://example.com:8443/x', 'https://u:p@example.com/x', 'nope', null, {},
  ]) assert.equal(pushEndpointOk(bad), false, String(bad));
});

test('a display name cannot put markup in a mail', () => {
  for (const mail of [recoveryEmail, confirmEmail]) {
    const { html } = mail('https://x.example/?a=1&b=2', '<a href="https://evil.example">x</a>');
    assert.ok(!html.includes('<a href="https://evil'));
    assert.ok(html.includes('href="https://x.example/?a=1&amp;b=2"'));
  }
});
