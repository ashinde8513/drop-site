# Decisions

## 2027-01-01 — One app button on event, artist, venue, genre and guide pages

Proposed in the draft PR; wording and look need the founder's approval before merge. Each page shows one secondary button, "⤓ Download the app" (the home and city wording), with one line saying what the app does for that page. It reuses the existing store links and page-type campaign names and adds no tracking.

It sits after the page's first facts or shows, never above them: the ticket button stays the main action, and on iPhone Safari Apple's own banner already fills the first screen. Lines claim only features the app has. Artist and venue lines say where new shows appear (the app's Notifications screen) and promise no push alert: artist shows there are limited to the user's home state, and Android push is unproven. A venue named "TBA" gets the general line.

## 2027-01-01 — Finished shows and TBA venues are not index-eligible

Extends the 2026-08-02 index gate (proposed in the draft PR; in force once merged). A show whose last listed date is more than 36 hours ago keeps its page and its links, but the page is `noindex, follow`, says "This show has ended", and makes no ticket-availability claim. The last listed date is the later of `date` and `end_date`, or the Nth day when the title sells an "N Day Pass" or "N Day Ticket". The 36 hours cover date-only shows stored at midnight UTC and a festival's final night.

A postponed show is waiting for a new date, so it never counts as finished and stays indexable. A cancelled show stays indexable until its date has passed, then becomes `noindex, follow` like any finished show. Both always keep their own status text ("Event postponed", "Event canceled"), never "This show has ended".

Venue rows named "TBA" pool unrelated shows, so they stay out of the index and the sitemap. `lastmod` comes only from catalog dates; the static sitemap has none.

## 2026-10-13 — Crew canonical links use the existing install fallback

Until a separate website Crew capability and approved preview design exist, `/crew-picks/:id` internally serves the existing extensionless `/download` page. It retains the canonical browser path and returns generic store content without querying board data or claiming existence, membership, voting access or preview parity. Native strict UUID parsing and Android source filters remain mobile-owner responsibilities.

Coordinator explicitly cleared fallback/privacy-header delivery with AASA unchanged. The proposed `/crew-picks/*` association could capture URLs in older installed iOS binaries sharing the bundle ID. Source compatibility or an internal Crew build alone cannot qualify that public change. Preserve every existing AASA byte/path; keep Crew enablement as a separate follow-up until a provenance-verified publicly eligible Crew-capable runtime or independently reviewed older-app-safe strategy exists.

The named placeholder excludes missing and extra segments. A malformed single segment may receive generic install content; the Crew owner explicitly accepted this bounded behavior because it emits no custom board target or board claim. A new database-backed route or public RPC grant is unnecessary for this fallback. Use `/download`, not `/download.html`: Pages canonicalizes HTML targets and would otherwise lose the incoming Crew path. Route privacy headers require hosted readback after ordinary delivery; synthetic browser fulfillment is document evidence only.

## 2026-08-17 — Browser share attribution is bounded and private by default

Canonical redirects and public-to-account handoffs preserve only UUID referrer/target, route-derived event/plan/signup kind, and the fixed source catalog shared with mobile and the database. Browser pending state is first-touch, expires after 24 hours, and may survive sanctioned signup callbacks only in the same browser through local storage; a fresh-browser email confirmation deliberately fails closed without referral credit. Eligible same-browser state records only after compliance through an authenticated RPC that derives the signed-in account.

The website keeps referral recording disabled by default until a separately reviewed runtime capability explicitly confirms that the production RPC contract is live. While disabled, valid first-touch state stays browser-local until it expires; malformed, expired, self, and older-account state still clears. Enabling the capability requires source review after live contract verification, and RPC failure preserves valid state for a later bounded retry.

Referral credit also requires the account creation timestamp to follow the captured link open. Existing accounts and malformed timestamps fail closed, and Auth user metadata does not duplicate referral or private plan targets because bounded pending state plus the RPC/table are authoritative.

Plan fallbacks retain the plan UUID for authenticated continuation but render no roster, meetup, friend, venue, event, or date values from public query parameters. Android association uses only apex `trydropapp.com` and the exact current Google Play App Signing fingerprint for `app.resonanceventures.drop`; debug, guessed, placeholder, or upload-key fingerprints are prohibited. This public-certificate contract does not authorize credential creation, a build, or a Play release.

## 2026-08-12 — Explicit phone attestation, not compatibility `complete`, gates browser accounts

The standalone website treats authenticated `signup_compliance_status` with
`profile_complete:true` and `phone_verified:false` as phone-required even while
the compatibility migration leaves `complete:true` and server enforcement off.
This lets clients ship first without stranding older website builds. Legacy
payloads without the new fields keep their previous complete/incomplete routing.

Required mode has no skip path and unlocks Discover only after a fresh server
attestation following successful OTP proof. Password recovery, sign-out, and
account deletion remain explicit exceptions. Raw phone/code values stay
browser-memory-only and are cleared on success, change, or logout; duplicate
numbers use generic unavailable copy.

## 2026-08-09 — App Store claims follow the listing compatibility label

User-facing availability copy must match Apple's current product-page
compatibility label. Drop is therefore described as available for iPhone while
the listing says “Only for iPhone.” iPad user-agent routing may still open the
same official App Store destination; routing a device to the listing is not an
iPad compatibility claim. Use Apple's official unmodified badge and the exact
product URL rather than recreating badge artwork or maintaining a waitlist.

## 2026-08-02 — Ordinary authorized website changes finish through live QA

An ordinary website code/content request authorizes the complete guarded release lane by default: implementation, verification, commit/push, PR, exact-head CI, merge, the existing `main` Test & Deploy workflow, live QA, and honest repo closeout. Stop earlier only when the user explicitly asks for a draft, local-only work, a pause, or narrower delivery.

This does not broaden authority for production database mutations, secrets, destructive actions, external outreach/submissions, manual or break-glass deploys, Worker deploys, or new scope. Those keep their separate approval gates. Routine production delivery remains the repository's automatic GitHub Actions path and must not use a manually supplied Cloudflare token.

## 2026-08-02 — Public entity URLs use stable IDs plus readable slugs

Canonical public discovery URLs are `/event/<uuid>/<slug>`, `/venue/<uuid>/<slug>`, and `/artist/<uuid>/<slug>`. The UUID is identity; the slug is readable and may change, so mismatched or missing slugs redirect permanently to the current canonical path. Pages and sitemaps are generated only from real published catalog rows. Traffic work must never create fake events, reviews, attendance, or social proof. Legacy query-string detail URLs remain compatibility entry points while internal links and shares use canonical paths.

Index eligibility fails closed. Events require a valid UUID, title, start date, canonical venue UUID/name, and either a street address or city plus state. Venues need that identity/location plus two valid upcoming events. Artists need a valid identity plus two valid upcoming events, or one valid event and real profile material (genre, image, or website). Thin venue/artist pages remain useful direct destinations but receive `noindex, follow` and stay out of the sitemap.

Structured ticket claims come only from catalog status fields. `scheduled`, `cancelled`, and `postponed` map to their matching Schema.org event states; `available`, `sold_out`, and `unavailable` map to `InStock`, `SoldOut`, and `OutOfStock`. `unknown` and `rsvp` intentionally omit Offer availability. A ticket URL alone is never evidence that inventory is available, and visible status/CTA language must match the structured data.

## 2026-07-18 — Hosted legal pages are canonical; embedded SPA copies are retired

`https://trydropapp.com/privacy` and `https://trydropapp.com/terms` are the canonical Privacy Policy and Terms for the website, web app, and mobile app. The SPA must link to those documents instead of maintaining an embedded duplicate. The native app may render an aligned in-app copy for review accessibility, but its version/date and disclosures must match the hosted documents and it must expose the canonical links. The `.html` URLs remain compatibility redirects, not link targets.

## 2026-07-18 — One website, two views; "marketing page" framing retired

Founder: trydropapp.com is never to be referred to as a marketing page (or landing page). It is one website with a **signed-out view** (open browse-first discovery at trydropapp.com) and a **signed-in view** (the Prism SPA at `app.trydropapp.com` / `/app`). Docs, code comments, and test names use this framing. Same day, the "✦ The EDM show discovery app" hero badge was removed from both views' signed-out heroes.

## 2026-07-08 — Website plus static browser account shell

trydropapp.com is the public browse-first website. Browser login/account access lives on `app.trydropapp.com`, served from this static website repo through the Cloudflare Worker.

The browser account shell uses Supabase Auth against the same Drop project as the native app and reads the same RLS-protected account data. It must not serve the Expo web app.
