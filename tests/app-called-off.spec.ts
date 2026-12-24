import { expect, test } from '@playwright/test';
import { bootSignedIn, USER_ID } from './helpers/fakeSession';

const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const LIVE = { id:'00000000-0000-4000-8000-0000000000aa', title:'Parity Night', date:day(5), venue_name:'Mission Ballroom', city:'Denver', state:'CO', status:'published', lifecycle_status:'scheduled', image_url:null, event_artists:[], is_festival:false };
const OFF = { ...LIVE, id:'00000000-0000-4000-8000-0000000000cc', title:'Called Off Night', lifecycle_status:'cancelled', ticket_url:'https://tickets.example/off' };

test('a saved cancelled show opens as itself, marked canceled, with no RSVP or tickets', async ({ page, isMobile }) => {
  await bootSignedIn(page, { rows:{ saved_events:[{ user_id:USER_ID, event_id:OFF.id, events:OFF }] } }, [LIVE]);
  await page.route('**/rest/v1/events?**id=eq.' + OFF.id + '**', r => r.fulfill({ status:200, contentType:'application/json', body:JSON.stringify([OFF]) }));
  await page.goto('/app/index.html');
  await expect(page.getByText('Parity Night').first()).toBeVisible();
  if (isMobile) { await page.getByRole('button', { name:'Menu' }).click(); await page.locator('.mnav__panel').getByRole('button', { name:/My Shows/ }).click(); }
  else { await page.getByRole('button', { name:'Account menu' }).click(); await page.getByLabel('Primary').getByRole('button', { name:'My Shows', exact:true }).click(); }
  await page.getByText('Saved', { exact:true }).first().click();
  await page.getByText('Called Off Night').first().click();
  await expect(page.getByRole('heading', { level:1, name:'Called Off Night' })).toBeVisible();
  await expect(page.getByText('Event canceled')).toBeVisible();
  await expect(page.getByRole('button', { name:'✓ Going' }).locator('visible=true')).toHaveCount(0);
  await expect(page.getByRole('heading', { name:'Tickets' })).toHaveCount(0);
});
