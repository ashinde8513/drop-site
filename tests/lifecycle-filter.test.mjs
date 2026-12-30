// Every public list of shows asks for scheduled shows only; a direct event link still loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getEvent, getNextShows, getVenue, getArtist, getEntityUrls } from '../src/entity-seo.mjs';
import { weekendEvents, upcomingFestivals } from '../src/editorial.mjs';
import { upcomingEvents, smallTownShows } from '../src/acquisition-seo.mjs';
import { searchCatalog } from '../src/search.mjs';
import { fetchHomeSeed } from '../src/home-lcp.mjs';

const ID = '11111111-1111-4111-8111-111111111111';
// The filter must sit on the events rows: prefixed when events are embedded, bare otherwise.
const filterFor = (url) => url.includes('/event_artists?')
  ? /[?&]events\.lifecycle_status=eq\.scheduled(&|$)/
  : /[?&]lifecycle_status=eq\.scheduled(&|$)/;

async function queries(run) {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    seen.push(decodeURIComponent(String(url)));
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json', 'content-range': '0-0/0' } });
  };
  try { await run(); } finally { globalThis.fetch = original; }
  return seen.filter((url) => /\/(events|event_artists)\?/.test(url));
}

test('server-rendered show lists and the sitemap ask for scheduled shows only', async () => {
  const lists = [
    () => getNextShows({ id: ID, city: 'Denver', date: '2027-01-01T00:00:00Z' }),
    () => getVenue(ID),
    () => getArtist(ID),
    () => getEntityUrls(),
    () => weekendEvents('Denver'),
    () => upcomingFestivals(),
    () => upcomingEvents({ city: 'Denver' }),
    () => smallTownShows('CO'),
    () => searchCatalog('spag'),
    () => fetchHomeSeed(),
  ];
  for (const list of lists) {
    const seen = await queries(list);
    assert.ok(seen.length, String(list));
    for (const url of seen) assert.match(url, filterFor(url), String(list));
  }
});

test('a direct event link still loads a cancelled show', async () => {
  const seen = await queries(() => getEvent(ID));
  assert.doesNotMatch(seen[0], /lifecycle_status=/);
});

test('browser show lists ask for scheduled shows only', async () => {
  const window = {};
  const seen = await queries(async () => {
    new Function('window', 'location', 'localStorage', 'document', readFileSync(new URL('../data.js', import.meta.url), 'utf8'))(window, { href: 'https://trydropapp.com/', pathname: '/', search: '' }, { getItem: () => null }, {});
    const D = window.Drop;
    await Promise.allSettled([D.fetchEvents(), D.fetchFestivals(), D.fetchVenues('Denver'), D.fetchArtist(ID), D.fetchVenue('x', 'Denver'), D.fetchVenueById(ID)]);
  });
  assert.equal(seen.length, 7);
  for (const url of seen) assert.match(url, filterFor(url), url);
});

test('lineups are requested in billing order, so the first act is the headliner', async () => {
  const window = {};
  const seen = await queries(async () => {
    new Function('window', 'location', 'localStorage', 'document', readFileSync(new URL('../data.js', import.meta.url), 'utf8'))(window, { href: 'https://trydropapp.com/', pathname: '/', search: '' }, { getItem: () => null }, {});
    const D = window.Drop;
    await Promise.allSettled([D.fetchEvents(), D.fetchEvent(ID), D.fetchArtist(ID), getEvent(ID), getArtist(ID), getEntityUrls(), weekendEvents('Denver'), upcomingEvents({ city: 'Denver' }), fetchHomeSeed()]);
  });
  const embeds = seen.filter((url) => url.includes('event_artists('));
  assert.ok(embeds.length >= 9);
  for (const url of embeds) {
    const key = url.includes('events!inner(') ? 'events.event_artists.order' : 'event_artists.order';
    assert.ok(url.includes('&' + key + '=position.asc'), url);
  }
});
