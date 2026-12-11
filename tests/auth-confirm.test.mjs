import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onRequest } from '../functions/auth/confirm.js';

const go = (url, method = 'GET') => onRequest({ request: new Request(url, { method }) });

test('confirm link forwards token_hash and type to the web confirm page only', async () => {
  const r = await go('https://trydropapp.com/auth/confirm?token_hash=pkce_a%2Bb&type=email&mode=login&next=https://evil.example');
  assert.equal(r.status, 302);
  const to = new URL(r.headers.get('location'));
  assert.equal(to.origin, 'https://app.trydropapp.com');
  assert.deepEqual([...to.searchParams], [['mode', 'signup-complete'], ['token_hash', 'pkce_a+b'], ['type', 'email']]);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await go('https://trydropapp.com/auth/confirm', 'POST')).status, 405);
});

test('route is a Function and the AASA hands /auth/confirm to the app', () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.ok(JSON.parse(read('_routes.json')).include.includes('/auth/confirm'));
  const paths = JSON.parse(read('.well-known/apple-app-site-association')).applinks.details[0].components.map((c) => c['/']);
  assert.ok(paths.includes('/auth/confirm'));
});
