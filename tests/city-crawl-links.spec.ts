import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

// The city Function injects plain event links into the weekend rail for
// non-JS crawlers. Real visitors must never see them: site.js clears the host.
test('server-rendered crawl links are replaced before visitors see them', async ({ page }) => {
  const html = readFileSync('city.html', 'utf8').replace(
    /(<div class="rail" id="rail-city-weekend"[^>]*>)/,
    '$1<div data-server-entity><h3>Upcoming shows in Denver</h3><ul><li><a href="/event/x/crawl-only">Crawl only</a> — Venue, Nov 6</li></ul></div>',
  );
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ status:200, contentType:'text/css', body:'' }));
  await page.route('**/rest/v1/**', route => route.fulfill({ status:200, contentType:'application/json', body:'[]' }));
  await page.route('**/city.html*', route => route.fulfill({ status:200, contentType:'text/html', body:html }));
  await page.goto('/city.html?city=Denver');
  await expect(page.locator('#rail-city-weekend')).toBeAttached();
  await expect(page.locator('[data-server-entity]')).toHaveCount(0);
  await expect(page.getByText('Crawl only')).toHaveCount(0);
});

test('genre page crawl links are replaced before visitors see them', async ({ page }) => {
  const html = readFileSync('genre.html', 'utf8').replace(
    /(<div class="rail" id="rail-genre-shows"[^>]*>)/,
    '$1<div data-server-entity><h3>Upcoming House shows in Denver</h3><ul><li><a href="/event/x/crawl-only">Crawl only</a></li></ul></div>',
  );
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ status:200, contentType:'text/css', body:'' }));
  await page.route('**/rest/v1/**', route => route.fulfill({ status:200, contentType:'application/json', body:'[]' }));
  await page.route('**/genre.html*', route => route.fulfill({ status:200, contentType:'text/html', body:html }));
  await page.goto('/genre.html?genre=House&city=Denver');
  await expect(page.locator('#rail-genre-shows')).toBeAttached();
  await expect(page.locator('[data-server-entity]')).toHaveCount(0);
});

test('server-rendered city FAQ is kept, not duplicated, by the client', async ({ page }) => {
  const html = readFileSync('city.html', 'utf8').replace(
    /(<div class="faq-list" id="city-faq"[^>]*>)/,
    '$1<details class="faq-item"><summary>Server Q</summary><p>Server A</p></details>',
  );
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ status:200, contentType:'text/css', body:'' }));
  await page.route('**/rest/v1/**', route => route.fulfill({ status:200, contentType:'application/json', body:'[]' }));
  await page.route('**/city.html*', route => route.fulfill({ status:200, contentType:'text/html', body:html }));
  await page.goto('/city.html?city=Denver');
  await expect(page.locator('#city-faq .faq-item')).toHaveCount(1);
  await expect(page.locator('#city-faq summary')).toHaveText('Server Q');
});

test('events editorial crawl list is replaced by the live grid', async ({ page }) => {
  const html = readFileSync('events.html', 'utf8').replace(
    /(<div class="grid-events" id="grid"[^>]*>)/,
    '$1<div data-server-entity><h2>This weekend in Denver</h2><ul><li><a href="/event/x/crawl-only">Crawl only</a></li></ul></div>',
  );
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ status:200, contentType:'text/css', body:'' }));
  await page.route('**/rest/v1/**', route => route.fulfill({ status:200, contentType:'application/json', body:'[]' }));
  await page.route('**/events.html*', route => route.fulfill({ status:200, contentType:'text/html', body:html }));
  await page.goto('/events.html?when=weekend&city=Denver');
  await expect(page.locator('#grid')).toBeAttached();
  await expect(page.locator('[data-server-entity]')).toHaveCount(0);
});

test('artist tiles are real links to the artist page', async ({ page }) => {
  const artist = { id: '55555555-5555-4555-8555-555555555555', name: 'Headliner', genres: ['house'], image_url: null };
  await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('**/rest/v1/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/rest/v1/events?**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-0/1' }, body: JSON.stringify([{
    id: '11111111-1111-4111-8111-111111111111', title: 'Show', date: '2036-01-15T03:00:00Z', city: 'Denver', state: 'CO', venue_name: 'Ogden',
    lifecycle_status: 'scheduled', ticket_status: 'unknown', event_artists: [{ artists: artist }],
  }]) }));
  await page.goto('/artists');
  const tile = page.locator('#grid-artists a.atile-open');
  await expect(tile).toHaveAttribute('href', `/artist/${artist.id}/headliner`);
  await expect(tile).toHaveCSS('text-decoration-line', 'none');
});

test('the artist list swaps to tiles without a jump, and waits while keyboard focus is inside it', async ({ page }) => {
  const list = Array.from({ length: 200 }, (_, n) => `<li><a href="/artist/x/${n}">Artist ${n}</a></li>`).join('');
  const html = readFileSync('artists.html', 'utf8').replace('id="grid-artists">', `id="grid-artists"><div data-server-entity><ul>${list}</ul></div>`);
  const event = { title: 'Show', date: '2036-01-15T03:00:00Z', city: 'Denver', state: 'CO', venue_name: 'Ogden', lifecycle_status: 'scheduled', ticket_status: 'unknown' };
  const rows = Array.from({ length: 48 }, (_, n) => ({ ...event, id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, event_artists: [{ artists: { id: `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`, name: 'Act ' + n, genres: [] } }] }));
  let focusFirst = false;
  await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('**/rest/v1/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/rest/v1/events?**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-47/48' }, body: JSON.stringify(rows) });
  });
  await page.route('**/artists', (route) => route.fulfill({ status: 200, contentType: 'text/html',
    body: focusFirst ? html.replace('<script src="/data.js">', '<script>document.querySelector("#grid-artists a").focus()</script><script src="/data.js">') : html }));
  await page.addInitScript(() => {
    (window as any).shift = 0;
    try { new PerformanceObserver((l) => l.getEntries().forEach((e: any) => { (window as any).shift += e.value; })).observe({ type: 'layout-shift', buffered: true }); } catch {}
  });
  await page.setViewportSize({ width: 1440, height: 2000 });
  await page.goto('/artists');
  await expect(page.locator('a.atile-open')).toHaveCount(48);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => (window as any).shift)).toBeLessThan(0.1); // WebKit reports no shifts: Chromium is the check

  focusFirst = true;
  await page.goto('/artists');
  await page.waitForTimeout(600);
  await expect(page.locator('#grid-artists [data-server-entity] a').first()).toBeFocused();
  await page.locator('#nav-q').focus();
  await expect(page.locator('a.atile-open')).toHaveCount(48);
});
