# Creator program: sign in to apply (2026-12-04)

- /creators now ties an application to the signed-in Drop account: the form sends the session, signed-out visitors are asked to sign in (`/app/index.html?mode=login&next=/creators` returns them to /creators), and the typed username field is gone.
- The Supabase client loads only on submit, so /creators stays inside the page-weight budget.
- Ships together with the Drop-App backend change (Drop-App PR "Creator applications bind to the signed-in user"). Order: backend migration, then this PR, then the backend function deploy.
- Tests: creator + `?next=` Playwright specs 40/40 (desktop + mobile-safari); full suite 587 passed, 4 failed: 2 flaky (pass alone, twice), 1 also fails on origin/main (crew-links.spec.ts:7 mobile-safari).
- Known limit: a session on app.trydropapp.com only is not visible on trydropapp.com/creators.
