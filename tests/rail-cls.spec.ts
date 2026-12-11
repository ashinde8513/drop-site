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
