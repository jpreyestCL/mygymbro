import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, pushEndpointOk, callerIp } from '../guards.js';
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

test('the caller address cannot be chosen by the caller', () => {
  const xff = v => ({ 'x-forwarded-for': v });
  assert.equal(callerIp(xff('198.51.100.7')), '198.51.100.7');
  assert.equal(callerIp(xff('198.51.100.7, 172.18.0.2')), '198.51.100.7', 'a TLS proxy before nginx');
  assert.equal(callerIp(xff('1.2.3.4, 198.51.100.7, 172.18.0.2')), '198.51.100.7', 'a forged first entry');
  assert.equal(callerIp({ ...xff('198.51.100.7'), 'cf-connecting-ip': '1.2.3.4' }), '198.51.100.7', 'not opted in');
  assert.equal(callerIp({ ...xff('172.70.1.1'), 'cf-connecting-ip': '203.0.113.9' }, null, 'CF-Connecting-IP'), '203.0.113.9');
  assert.equal(callerIp(xff('192.168.1.5')), '192.168.1.5', 'all on the LAN');
  assert.equal(callerIp({}, '10.0.0.9'), '10.0.0.9');
});
