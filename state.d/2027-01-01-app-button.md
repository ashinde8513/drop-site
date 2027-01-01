# 2027-01-01 App button on search landing pages (draft, not merged)

- Event, artist, venue, genre and guide pages show one secondary "Download the app" button with a one-line reason. Browser: `Drop.appCta` (`site.js`); server HTML: `appCta` (`src/entity-seo.mjs`). Event wording (`eventAppNote`) depends on upcoming, finished or canceled.
- Phone layout of guide and legal pages no longer grows wider than the screen with a long section list, and guide tables fit a 360 px phone.
- Tests: `tests/app-button.spec.ts`, two cases in `tests/entity-seo.test.mjs`.
- Known, unchanged: a long source URL at the end of a guide can be cut off on phones. The `/guides` index, `/events`, `/artists` and `/venues` lists still have only the footer link.
- Next: founder approves wording and look, then merge after "Search: crawlable artist pages, honest finished shows, app links on every page" (#296).
