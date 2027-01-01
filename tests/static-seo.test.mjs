import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('signed-in app shell is never indexed', () => {
  assert.match(read('app/index.html'), /<meta name="robots" content="noindex, nofollow">/);
  assert.match(read('_headers'), /\/app\/\*\n  X-Robots-Tag: noindex, nofollow/);
});

test('sitemap lists no page that declares noindex', () => {
  const locs = [...read('sitemap.xml').matchAll(/<loc>https:\/\/trydropapp\.com\/([^<?]*)/g)].map((m) => m[1]);
  for (const path of locs) {
    const file = (path || 'index') + '.html';
    if (!existsSync(new URL('../' + file, import.meta.url))) continue;
    const robots = read(file).match(/<meta\b[^>]*name="robots"[^>]*>/i)?.[0] || '';
    assert.doesNotMatch(robots, /noindex/i, file);
  }
});

test('static sitemap carries no hand-typed lastmod (Google ignores lastmod on a site where it is wrong)', () => {
  assert.doesNotMatch(read('sitemap.xml'), /<lastmod>/);
});

test('download FAQ schema mirrors the visible FAQ', () => {
  const html = read('download.html');
  const visible = [...html.matchAll(/<summary>([^<]+)<\/summary>\s*<p>([^<]+)<\/p>/g)].map((m) => [m[1], m[2]]);
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1])).find((doc) => doc['@type'] === 'FAQPage');
  assert.ok(visible.length > 0);
  assert.deepEqual(ld.mainEntity.map((q) => [q.name, q.acceptedAnswer.text]), visible);
});

test('crawler guide states what Drop is not and where entity pages live', () => {
  const guide = read('llms.txt');
  assert.match(guide, /not a ticket seller/);
  assert.match(guide, /sitemap-entities\.xml/);
  assert.doesNotMatch(guide, /trydropapp\.com\/link\)/);
});

test('OKF bundle files carry frontmatter and only link to files that exist', async () => {
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(new URL('../okf/', import.meta.url)).filter((f) => f.endsWith('.md'));
  assert.ok(files.includes('index.md'));
  for (const file of files) {
    const text = read('okf/' + file);
    const front = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(front, file + ' frontmatter');
    assert.match(front[1], /^type: \S+/m, file + ' type');
    assert.match(front[1], /^resource: https:\/\/trydropapp\.com\//m, file + ' resource');
    for (const [, target] of text.matchAll(/\]\(([^)#]+\.md)\)/g)) assert.ok(files.includes(target), `${file} → ${target}`);
  }
  assert.match(read('scripts/build-dist.sh'), /cp -R [^\n]*\bokf\b[^\n]* dist\//);
  assert.match(read('llms.txt'), /trydropapp\.com\/okf\/index\.md/);
  const { CITIES } = await import('../src/acquisition-seo.mjs');
  const listed = [...read('okf/city-guides.md').matchAll(/^- \[([^\]]+)\]\(https:\/\/trydropapp\.com\/city\?city=/gm)].map((m) => m[1]);
  assert.deepEqual(listed, CITIES, 'OKF city guides must list exactly CITIES');
});

test('every page opts out of Cloudflare email obfuscation (its /cdn-cgi link 404s for crawlers)', async () => {
  const { readdirSync } = await import('node:fs');
  const pages = readdirSync(new URL('../', import.meta.url)).filter((f) => f.endsWith('.html') && !f.startsWith('google'))
    .concat(['app/index.html'], readdirSync(new URL('../guides/', import.meta.url)).filter((f) => f.endsWith('.html')).map((f) => 'guides/' + f));
  for (const page of pages) {
    const html = readFileSync(new URL('../' + page, import.meta.url), 'utf8');
    assert.match(html, /<body[^>]*>\n<!--email_off-->/, page);
    assert.match(html, /<!--\/email_off-->\n<\/body>/, page);
  }
});

test('internal links use clean URLs (a .html href costs every crawl a 308 hop)', async () => {
  const { readdirSync } = await import('node:fs');
  const files = [
    ...readdirSync(new URL('../', import.meta.url)).filter((f) => /\.(html|js)$/.test(f)),
    ...readdirSync(new URL('../guides/', import.meta.url)).filter((f) => f.endsWith('.html')).map((f) => 'guides/' + f),
    ...readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.mjs')).map((f) => 'src/' + f),
  ];
  for (const file of files) {
    // event/venue/artist.html?id= are the client fallbacks for the /event/{id} routes.
    const stale = read(file).match(/["'(=]\/(?!event\.|venue\.|artist\.)[a-z-]+\.html\b/g);
    assert.equal(stale, null, file);
  }
});

test('Google Fonts CSS never blocks first paint: async link, site.js flips it, noscript fallback', () => {
  const pages = ['index', 'events', 'city', 'event', 'venue', 'venues', 'artist', 'artists', 'genre', 'guides'];
  for (const page of pages) {
    const html = readFileSync(new URL(`../${page}.html`, import.meta.url), 'utf8');
    const link = html.match(/<link href="https:\/\/fonts\.googleapis\.com\/css2[^"]+" rel="stylesheet" media="print" data-async-css \/>/);
    assert.ok(link, `${page}: fonts link must load with media=print`);
    assert.match(html, /<noscript><link href="https:\/\/fonts\.googleapis\.com\/css2[^"]+" rel="stylesheet" \/><\/noscript>/, `${page}: noscript fallback`);
    assert.match(html, /src="\/site\.js"/, `${page}: site.js applies the stylesheet`);
  }
  assert.match(readFileSync(new URL('../site.js', import.meta.url), 'utf8'), /link\[data-async-css\]/);
});

test('admin Reports tab makes no false claims: no fake removal toast, honest empty state', () => {
  const js = read('app/app.js');
  assert.ok(!js.includes("flash('Content removed')"), 'reports must not flash a removal that never happened');
  assert.ok(!js.includes("flash('Marked reviewed')") && !js.includes("flash('Report dismissed')"));
  assert.match(read('app/index.html'), /Reports are handled in the Drop app for now/);
});
