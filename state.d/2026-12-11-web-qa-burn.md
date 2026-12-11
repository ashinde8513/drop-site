### 2026-12-11 — Web QA burn: live production checks and six fixes

- **Checked (live production, read-only):** 55 URLs at 1440 px and 375 px (110 loads): every page 200 except the intended 404s, 0 console errors, 0 page errors, 0 horizontal overflow, one h1 per page. Store buttons and share links on iPhone and Pixel user agents. Event, plan and invite links hand off with `ref`/`inv`/`src` kept. axe WCAG 2.1 A/AA on 12 pages at both widths. Mobile Lighthouse (v12, simulated 4G) on home, /events, a city page, an event page and /download. Sitemaps (28 static + 3,367 entity URLs), robots.txt, canonicals, noindex on plan/404/app host, OG tags, and AI crawler access (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, Googlebot all 200).
- **Fixed:**
  - "Invite links keep their invite id and the upcoming-shows source" (#278): the event redirect dropped `inv` and the `upcoming_share` source. Live-verified after deploy.
  - "SEO: clearer hub titles, shorter home description, guide titles without stray quotes" (#279): /venues, /about, /events titles; home description 176 to 159 characters; `build-guides.mjs` strips quotes from frontmatter (guides and llms.txt).
  - "Share previews and the plan invitation page" (#280): `og-image.png` 2400x1260 / 692 KB to 1200x630 / 213 KB (new 300 KB budget test); plan page gets an h1 and a store link tagged `plan`.
  - "Event data: TBA-time shows carry their calendar date" (#281): `eventLd` gives a date-only `startDate` for TBA shows instead of a midnight-UTC placeholder.
  - "A11y: card and venue-row names include their visible text" (#283): removes overriding `aria-label`s (WCAG 2.5.3, failed on every card page); focus ring on the /events city box; venue caret hidden from screen readers.
  - "City and genre pages: no layout jump when show cards load" (#284): the crawler show list in the rail was 9,508 px tall at 375 px; now clamped to card height (city CLS was 0.265).
- **Lighthouse before fixes (mobile):** home 84/98/100/100, LCP 3.6 s; /events 89/100/100/100, CLS 0.105; city 81/98/100/100, CLS 0.265; event 99/100/100/100, LCP 1.8 s; /download 96/98/100/100.
- **Delivery:** `.github/workflows/deploy.yml` runs the full test job then `wrangler pages deploy` on every push to main (docs-only pushes skip the deploy), so each merge shipped to production.
- **Not done:**
  - Homepage FAQ for AI answer engines: drafted (`docs/drafts/2026-12-11-home-faq.patch`), held for design QA because it is a new visible section.
  - Server-rendered /events and /artists grids (raw HTML has 0 show and 0 artist links): design-first item already in Exact next step 0.
  - Event JSON-LD gaps with no honest source: organizer (21/21 sampled), streetAddress (15/21), offers.price (6/21).
  - mobile-safari Playwright runs only in CI (no local WebKit). No device check.
- **Catalog data findings (for the catalog owner, not website code):** 234 upcoming published events stored at exactly 00:00 UTC with `time_tbd=false`; one venue stored as both "Td Garden" and "TD Garden"; three third-party image URLs that return non-images (the card fallback covers them).
- **Next steps (ranked):** 1. Take the homepage FAQ through the "Website design prompt" project, then port it. 2. Re-run mobile Lighthouse on /city?city=Denver and /events to confirm CLS. 3. Server-render the /events and /artists grids after design QA.
