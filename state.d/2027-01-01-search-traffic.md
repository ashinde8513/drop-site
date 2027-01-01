### 2027-01-01: Crawlable artist pages, finished shows, and app links on every page (draft PR)

- **Artists:** `/artists` had no crawlable link to any artist page: its tiles were buttons and its HTML held no list. Tiles are now links, and `functions/artists.js` puts the sitemap's artists (3+ shows) in the HTML as plain links. The page script clears them before drawing the visitor's city, as on city pages.
- **Finished shows:** pages for past shows said "Tickets available now" and linked to other past shows. Starting 36 h after the last listed date they say "This show has ended", drop the in-stock claim, link to current shows in that city, and are `noindex, follow`. Links people already shared still open.
- **Sitemaps:** `sitemap.xml` no longer carries hand-typed dates. Venue and artist entries carry the newest listing date of their shows. "TBA" venue rows left the index and the sitemap.
- **App path:** on phones every footer "Download" link opens the right store and names the page it came from. The iPhone Safari app banner, already on event pages, is now on artist, venue, city, genre and guide pages too.
- **Tested:** the 149 Node checks `npm test` lists; 627 browser checks pass, 22 skipped, 1 fails the same way on `main` on this Mac (Crew page Tab focus in WebKit). `/artists` with live data: layout shift 0 and a pixel-identical first screen.
- **Next:** after merge, check live `/artists` HTML for `/artist/` links, one finished show for `noindex`, and `/sitemap-entities.xml` for dated venue rows. Then read Search Console, Pages, against the 2026-11-09 numbers.
