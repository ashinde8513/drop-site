import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { verifyAndroidAssetLinks } from '../scripts/verify-android-assetlinks.mjs';

const EXPECTED_ASSETLINKS = `${JSON.stringify([
  {
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'app.resonanceventures.drop',
      sha256_cert_fingerprints: [
        'E3:15:2D:04:79:CB:20:91:35:16:7C:88:DA:77:07:AE:3D:71:E5:87:C5:97:94:7C:EA:BC:E2:2D:77:5F:A1:F2',
      ],
    },
  },
], null, 2)}\n`;

test('Android DAL deploy verification rejects a missing built artifact', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'drop-dal-contract-'));
  const sourcePath = join(fixture, 'assetlinks.json');
  const missingDeployPath = join(fixture, 'dist-assetlinks.json');

  try {
    writeFileSync(sourcePath, EXPECTED_ASSETLINKS);
    assert.throws(
      () => verifyAndroidAssetLinks(sourcePath, missingDeployPath),
      /ENOENT/,
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('CI browser image matches the locked Playwright version and pins its digest', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const workflow = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  const image = workflow.match(/image: mcr\.microsoft\.com\/playwright:v([\d.]+)-noble@sha256:[a-f0-9]{64}(?=\s|$)/);
  assert.ok(image, 'Use the official Playwright image with an immutable digest');
  assert.equal(image[1], lock.packages['node_modules/@playwright/test'].version);
});

test('deploy ships only the newest main: a stale run skips every deploy step', () => {
  const workflow = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  const job = workflow.slice(workflow.indexOf('\n  deploy:'));
  assert.match(job, /git fetch -q --depth=1 origin main/);
  const steps = job.split('\n      - ').slice(3); // after the job header, checkout and the head check
  assert.ok(steps.length >= 4);
  for (const step of steps) assert.match(step, /if: steps\.head\.outputs\.stale != 'true'/, step.split('\n')[0]);
});

const readRepo = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('static and Function responses share one security header baseline', async () => {
  const { SECURITY_HEADERS, htmlResponse } = await import('../src/entity-seo.mjs');
  const block = readRepo('_headers').match(/^\/\*\n((?:[ \t]+[^\n]+\n)+)/m)?.[1] || '';
  const response = htmlResponse('<p>x</p>');
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(response.headers.get(name), value, name);
    // Pages already sends nosniff + strict-origin-when-cross-origin on static files.
    if (name === 'X-Content-Type-Options' || name === 'Referrer-Policy') continue;
    assert.ok(block.includes(`${name}: ${value}`), name);
  }
});

test('partner upload short links redirect to the two Google Forms', () => {
  const redirects = readRepo('_redirects');
  assert.match(redirects, /^\/submit\s+https:\/\/docs\.google\.com\/forms\/d\/e\/[\w-]+\/viewform\s+302$/m);
  assert.match(redirects, /^\/send\s+https:\/\/docs\.google\.com\/forms\/d\/e\/[\w-]+\/viewform\s+302$/m);
});

test('legacy routes land on pages that exist', () => {
  const redirects = readRepo('_redirects');
  assert.match(redirects, /^\/plan\/\*\s+\/share-plan\s+200$/m);
  assert.match(redirects, /^\/onboarding\s+\/download\s+302$/m);
  assert.doesNotMatch(readRepo('data.js'), /\/venue\.html\?name=/);
});

test('app shell enforces a script CSP that allows exactly its inline scripts', async () => {
  const { createHash } = await import('node:crypto');
  const block = readRepo('_headers').match(/^\/app\/\*\n((?:[ \t]+[^\n]+\n)+)/m)?.[1] || '';
  const csp = block.match(/^\s+Content-Security-Policy: (.+)$/m)?.[1] || '';
  assert.match(csp, /script-src 'self' /);
  assert.match(csp, /report-uri https:\/\/trydropapp\.com\/csp-report/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  const inline = [...readRepo('app/index.html').matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(inline.length > 0);
  const hashes = inline.map((body) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`);
  for (const hash of hashes) assert.ok(csp.includes(hash), `missing ${hash} for an app/index.html inline script`);
  assert.equal((csp.match(/'sha256-/g) || []).length, hashes.length, 'stale hash left in the app CSP');
});

test('profile edit form is prefilled from stored fields only, never from display fallbacks', () => {
  // prof.name falls back to the account email and prof.bio to placeholder copy. Bound into the
  // edit form, Save wrote the email as the public display name.
  const html = readRepo('app/index.html');
  assert.match(html, /<input id="edit-name" type="text" value="\{\{ prof\.editName \}\}"/);
  assert.match(html, /<textarea id="edit-bio"[^>]*>\{\{ prof\.editBio \}\}<\/textarea>/);
  const app = readRepo('app/app.js');
  assert.match(app, /editName: \(profileSrc && profileSrc\.display_name\) \|\| '',/);
  assert.match(app, /editBio: \(profileSrc && profileSrc\.bio\) \|\| '',/);
  // A failed profile load leaves the form blank: Save must refuse, not wipe the profile.
  assert.match(app, /if \(!profileSrc \|\| profileSrc\.id !== uid\) \{\n\s+this\.loadProfile\(uid\);/);
  assert.match(app, /if \(cityState !== prof\.cityState\) \{ patch\.city = city; patch\.state = state_; \}/);
  assert.doesNotMatch(app, /\.update\(\{ display_name: name \|\| null, username: uname \|\| null, bio, city, state: state_ \}\)/);
});

test('no Function directory shadows a sibling Function file (functions/x/[[path]].js also matches /x)', async () => {
  const { readdirSync, existsSync: exists } = await import('node:fs');
  const dir = new URL('../functions/', import.meta.url);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const catchAll = readdirSync(new URL(entry.name + '/', dir)).some((file) => file.startsWith('[['));
    assert.ok(!(catchAll && exists(new URL(entry.name + '.js', dir))), `functions/${entry.name}/ has a catch-all and functions/${entry.name}.js exists: the catch-all shadows it`);
  }
});
