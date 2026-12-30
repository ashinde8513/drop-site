### 2026-12-19 — /events CLS fix: pre-render static genre tiles

- **Root cause:** `#fb-genre-tiles` in `events.html` shipped empty, so the browser painted it at `0 px` height and then the inline script synchronously inserted 7 static `.tile-btn` buttons (`130 px` tall on mobile, `276 px` tall across 2 rows on desktop). Live read-only `PerformanceObserver` audit against `https://trydropapp.com` confirmed:
  - `1440×900`: `/events` CLS `0.1044`, `/events?when=weekend&city=Denver` CLS `0.1045`, `/events?festival=1` CLS `0.1071` — single shift pushing `SECTION.section.section--flush-top` from `y=394` to `y=670` (+276 px).
  - `412×823`: `/events?when=weekend&city=Denver` CLS `0.0862` live (`0.1001` local) — single shift pushing `SECTION.section.section--flush-top` down +130 px.
- **Fix:** Pre-rendered the 7 static genre tile `<button>` elements directly inside `#fb-genre-tiles` in `events.html` and removed the redundant JS creation loop. Existing click wiring, active-state reflection, and live volume re-sorting attach to the pre-rendered buttons unchanged.
- **Regression test:** Added `events page pre-renders genre tiles without shifting the results section` in `tests/rail-cls.spec.ts` (asserts 7 tiles in raw static HTML, tile height ≥130 px, CLS <0.05 at `412×823` and `1440×900`, and working click/URL state).
- **Verified (local worktree `gemini/events-cls-qa-1219`):**
  - Before/after `PerformanceObserver` measurement: `412×823` `/events.html?when=weekend&city=Denver` `0.1001 → 0.0002` (residual `0.0002` is `#price-label` changing `$0–$300+` → `$0+`); `1440×900` all three `/events.html` variants `0.0000` (0 shifts).
  - Node test suite: `140/140` pass (including `perf-budget.test.mjs`, `static-seo.test.mjs`, `deploy-contract.test.mjs`).
  - `bash scripts/build-dist.sh`: succeeded (`93` files).
  - Playwright desktop Chromium: `15/15` pass (`rail-cls.spec.ts`, `discovery-filters.spec.ts`, `a11y-label-in-name.spec.ts`, `venue-card.spec.ts`) + `1/1` `smoke.spec.ts -g events`.
- **Unverified:** `mobile-safari` Playwright project (CI-only; local WebKit revision differs) and live production post-deploy Lighthouse (PR held unmerged per autonomous run rules; auto-deploys on merge to `main`).
- **Follow-up audit notes (not modified here):**
  - Live `https://trydropapp.com/artists` at `1440×900` measured CLS `0.2322` (`FOOTER.site-foot` jumps `y=456 → 796 → >900` as artists load).
  - `drop-web-rebuild` (`origin/main` `1971001`) still lists open UI-rules audit items in `PROJECT_STATE.md`: skeletons for artist/event-detail/venue-directory/`LoadingScreen` (`discovery.tsx`, `App.tsx`), 6-box phone code input (`activation.tsx`), friend-picker toggle chips (`crew-builder.tsx`, `parity.tsx`), `.rating-strip button.is-active` color alignment, and styling "Use another city" (`App.tsx:206`) as a link.
