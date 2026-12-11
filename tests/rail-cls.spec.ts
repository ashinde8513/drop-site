import { expect, test } from '@playwright/test';

// City/genre pages put a crawlable show list inside the rail; the cards replace
// it. At card height the swap moves nothing below the rail.
test('server show list in a rail is card height, not the full list', async ({ page }) => {
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ status:200, contentType:'text/css', body:'' }));
  await page.route('**/rest/v1/**', () => {}); // keep the client from replacing the list
  await page.goto('/city.html?city=Denver');
  const height = await page.evaluate(() => {
    const rail = document.getElementById('rail-city-weekend')!;
    rail.innerHTML = '<div data-server-entity><h3>Upcoming shows</h3><ul>' + '<li><a href="/event/x">Show</a> — Venue, Dec 1</li>'.repeat(150) + '</ul></div>';
    return rail.getBoundingClientRect().height;
  });
  expect(height).toBeLessThanOrEqual(360);
  expect(height).toBeGreaterThanOrEqual(330);
});

// "See all" sits on the heading's row at phone width even when the heading is long,
// so a font swap that changes the heading's width can't push the rail down.
test('see-all link stays on the heading row on phones', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ status:200, contentType:'text/css', body:'' }));
  await page.route('**/rest/v1/**', () => {});
  for (const path of ['/city.html?city=Denver', '/genre.html?genre=Bass']) {
    await page.goto(path);
    const rows = await page.evaluate(() => [...document.querySelectorAll('.section-head--row')].map((row) => {
      const h = row.querySelector('h2')!;
      h.textContent = 'This weekend in a very long city name here';
      const head = (row.firstElementChild as HTMLElement).getBoundingClientRect();
      const link = row.querySelector('.link-more')!.getBoundingClientRect();
      return { headTop: Math.round(head.top), linkTop: Math.round(link.top), linkLeft: Math.round(link.left), headRight: Math.round(head.right) };
    }));
    expect(rows.length, path).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.linkTop, path).toBeLessThan(r.headTop + 200); // same row, not below the heading block
      expect(r.linkLeft, path).toBeGreaterThanOrEqual(r.headRight);
    }
  }
});
