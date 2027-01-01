import { expect, test, type Page } from '@playwright/test';

// Event, artist, venue, genre and guide pages each show one app button: below the
// main action, sent to the device's store, and working without scripts.
const ID = '9a6c1d1e-5b7a-4c4e-9f0e-2a1b3c4d5e6f';
const ARTIST = { id: '55555555-5555-4555-8555-555555555555', name: 'Test Artist', genres: ['House'], image_url: null };
const show = (days: number, fields = {}) => ({
  id: ID, title: 'Test Night', status: 'published', lifecycle_status: 'scheduled', ticket_status: 'available', is_festival: false, time_tbd: false,
  description: 'Doors at 8.', date: new Date(Date.now() + days * 864e5).toISOString(), end_date: null, timezone: 'America/Denver',
  venue_id: '33333333-3333-4333-8333-333333333333', venue_name: 'Test Room', city: 'Denver', state: 'CO', image_url: null,
  ticket_url: 'https://www.axs.com/e/1', price_min: 30, price_max: null, currency: 'USD', event_artists: [{ artists: ARTIST }], ...fields,
});
const NEXT = 'Find your next show and plan it with friends in the Drop app.';
const PAGES = [
  { name: 'upcoming event', from: 'event', path: `/event.html?id=${ID}`, event: show(20), note: 'Save this show and plan it with friends in the Drop app.' },
  { name: 'finished event', from: 'event', path: `/event.html?id=${ID}`, event: show(-20), note: "Keep a history of the shows you've been to in the Drop app." },
  { name: 'canceled event', from: 'event', path: `/event.html?id=${ID}`, event: show(20, { lifecycle_status: 'cancelled' }), note: NEXT },
  { name: 'artist', from: 'artist', path: `/artist.html?id=${ARTIST.id}`, event: show(20), note: 'Follow Test Artist in the Drop app to see new shows near you.' },
  { name: 'venue', from: 'venue', path: '/venue.html?name=Test%20Room&city=Denver', event: show(20), note: 'Follow Test Room in the Drop app to see its new shows.' },
  { name: 'TBA venue', from: 'venue', path: '/venue.html?name=TBA&city=Denver', event: show(20, { venue_name: 'TBA' }), note: NEXT },
  { name: 'genre', from: 'genre', path: '/genre.html?genre=House', event: show(20), note: NEXT },
  { name: 'guide', from: 'guides', path: '/guides/first-rave-guide', event: show(20), note: NEXT },
];
const DEVICES = {
  Android: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', viewport: { width: 390, height: 844 } },
  iPhone: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1', viewport: { width: 390, height: 664 } },
  desktop: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36', viewport: { width: 1440, height: 900 } },
};
const href = (device: string, from: string) => ({
  Android: `https://play.google.com/store/apps/details?id=app.resonanceventures.drop&referrer=utm_source%3Dtrydropapp.com%26utm_medium%3D${from}%26utm_campaign%3Dweb_download`,
  iPhone: `https://apps.apple.com/us/app/drop-edm-events/id6790662825?pt=129160185&ct=site-${from}&mt=8`,
})[device] ?? '/download';

async function mock(page: Page, event: object) {
  await page.addInitScript(() => localStorage.setItem('drop.cookie-consent', 'essential'));
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('**/rest/v1/**', route => {
    const table = new URL(route.request().url()).pathname.split('/').pop();
    const rows = table === 'events' ? [event] : table === 'artists' ? [ARTIST] : table === 'event_artists' ? [{ events: event }] : [];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
  });
}

for (const [device, use] of Object.entries(DEVICES)) {
  test.describe(device, () => {
    test.use(use);
    for (const { name, from, path, event, note } of PAGES) {
      test(`${name} page has one app button for this device`, async ({ page, browserName }) => {
        await mock(page, event);
        await page.goto(path);
        const block = page.locator('.app-cta');
        await expect(block).toHaveCount(1);
        await expect(block.locator('p')).toHaveText(note);
        const button = block.getByRole('link', { name: 'Download the app' });
        await expect(button).toHaveAttribute('href', href(device, from));
        const box = (await button.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(use.viewport.width);
        // Apple's own banner holds the first screen on iPhone Safari (about 80 px of it).
        if (device === 'iPhone') expect(box.y).toBeGreaterThan(use.viewport.height - 80);
        if (from === 'event') {
          const buy = page.locator(device === 'desktop' ? '.ed-buybox .btn--primary' : '#sticky-cta .btn--primary');
          await expect(buy).toBeInViewport({ ratio: 1 });
        }
        // Safari leaves links out of the Tab order unless the user turns that on.
        if (browserName === 'chromium') {
          await button.focus();
          await page.keyboard.press('Shift+Tab');
          await page.keyboard.press('Tab');
          await expect(button).toBeFocused();
          await expect(button).toHaveCSS('outline-style', 'solid');
        }
      });
    }
  });
}

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false });
  for (const path of ['/genre', '/guides/first-rave-guide']) {
    test(`${path} button opens the download page`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('.app-cta a')).toHaveAttribute('href', '/download');
      await expect(page.locator('.app-cta a')).toBeVisible();
    });
  }
});

test('festival calendar tables fit a phone, Source column included', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/guides/edm-festival-calendar-2027');
  const cut = await page.locator('.doc-table').evaluateAll(tables => tables.filter(t => t.scrollWidth > t.clientWidth).length);
  expect(cut).toBe(0);
});
