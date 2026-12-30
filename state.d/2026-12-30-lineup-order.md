### 2026-12-30: Event lineups follow billing order

- **Changed:** event lineups and headliners now follow `event_artists.position` on every page, in server-rendered HTML and in the signed-in app. Embedded queries had no order, so the database could return acts in any order.
- **How:** `data.js` `q()` and `src/entity-seo.mjs` `query()` add the order whenever a query embeds `event_artists(`; the two direct Supabase queries in `app/app.js` add `.order('position', ...)`.
- **Tested:** `tests/lifecycle-filter.test.mjs` covers the request shape. Live read-only check of the reported event returns the billed headliner first.
