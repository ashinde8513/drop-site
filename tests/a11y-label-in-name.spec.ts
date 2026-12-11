import { expect, test } from '@playwright/test';
import { stubApp } from './helpers/fakeSupabase';

// WCAG 2.5.3: a control's accessible name must contain its visible text.
const ROW = {
  id:'e1', title:'Test Night', date:'2099-01-01T03:00:00Z', venue_id:'v1', venue_name:'Ogden Theatre', city:'Denver', state:'CO',
  status:'published', event_artists:[{ artists:{ id:'a1', name:'Test Artist', genres:['House'] } }],
};

test.beforeEach(async ({ page }) => {
  await stubApp(page);
  await page.route('**/rest/v1/events?**', route => route.fulfill({ status:200, contentType:'application/json', body:JSON.stringify([ROW]) }));
});

test('event cards are named by their visible text', async ({ page }) => {
  await page.goto('/events.html?city=Denver');
  const card = page.locator('.wsc-card').first();
  await expect(card).toBeVisible();
  await expect(card).not.toHaveAttribute('aria-label', /./);
  await expect(card).toHaveAccessibleName(/Test Night/);
  await expect(card).toHaveAccessibleName(/Ogden Theatre/);
});

test('venue rows are named by their visible text', async ({ page }) => {
  await page.goto('/venues.html');
  const row = page.locator('.v-row').first();
  await expect(row).toBeVisible();
  await expect(row).not.toHaveAttribute('aria-label', /./);
  await expect(row).toHaveAccessibleName(/Ogden Theatre/);
  await expect(row).toHaveAccessibleName(/1 upcoming show/);
});

test('events city and venue buttons keep their visible value in the name', async ({ page }) => {
  await page.goto('/events.html?city=Denver');
  await expect(page.locator('#fb-city-btn')).toHaveAccessibleName(/Denver/);
  await expect(page.locator('#fb-venue-btn')).toHaveAccessibleName(/All venues/);
});

test('events search field shows a focus ring on keyboard focus', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard focus is a desktop path');
  await page.goto('/events.html?city=Denver');
  await page.locator('#events-q').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('#events-q')).toBeFocused();
  const ring = await page.locator('#events-search').evaluate(el => getComputedStyle(el).outlineStyle + ' ' + getComputedStyle(el).outlineWidth);
  expect(ring).toBe('solid 2px');
});
