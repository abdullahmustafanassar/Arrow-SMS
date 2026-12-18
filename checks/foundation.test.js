import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import health from '../api/health.js';
test('public shell labels planned features and collects no student data', () => {
  const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(page, /In development/);
  assert.match(page, /Do not send student information/);
  assert.doesNotMatch(page, /<(?:input|form|script\b[^>]*\bsrc)\b/i);
});
test('health handler works through HTTP and does not disclose environment', async (t) => {
  const server = createServer(health);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/health';
  const res = await fetch(url);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {service:'arrow-sms',status:'ok'});
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(url,{method:'HEAD'})).status, 200);
  assert.equal((await fetch(url,{method:'POST'})).status, 405);
});
