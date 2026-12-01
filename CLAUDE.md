# Table & Bloom (饭局) — notes for Claude Code

Final project for Ella (Zhixun Yan), OISE DPE MEd, course 1310 ("AI-related application"). Reply to Ella in Chinese.

## What it is
A PWA with two goals: (1) less loneliness by meeting new people over small, safe meals; (2) less decision stress when eating with friends (fair place near the middle of everyone's starting points; "When is everyone free?" time poll).

## Where things live
- Site: https://yy1-cell.github.io/table-bloom/ (GitHub Pages from `main`, root). Every push to `main` deploys, for free.
- Old address tablebloom.netlify.app only redirects here (inline script in `index.html`). Netlify builds are stopped; the team plan downgrades to Free on 2026-12-13. Don't turn Netlify builds back on.
- Supabase project `ekaxxmapylvahknpbwqm`. Ella runs SQL herself in the SQL Editor; Claude only verifies read-only. Migrations are in `supabase/migrations/`.
- Google Maps key: allowed referrers `https://yy1-cell.github.io/*` (and the old Netlify domain). Google use is behind server-side quota gates (`claim_google_*`).

## Code
- Vanilla JS ES modules, no build step. Demo mode (`js/api-demo.js`, localStorage) when `config.js` is empty; live mode `js/api-supabase.js`.
- Bump `CACHE_VERSION` in `sw.js` on every deploy that changes app files.
- Strings in `js/strings.js` (EN and ZH must have the same keys; a unit test checks).

## Tests
- `npm install` then `npm test` (node:test + fast-check property tests).
- `npm run test:e2e` (Playwright, demo mode, starts its own server).

## Rules Ella asked for
- Must never cost money: stay in free quotas; batch changes into few pushes.
- Simple, attractive UI with few words; show a screenshot before big UI changes.
- Not a dating app. Safety design (table rules, 3+ seats with strangers, real restaurant, hidden starting points) stays.

## Open items
- Time poll SQL has been run (verified 2026-12-01). `2026-11-27_revoke_trigger_rpc.sql` not run yet (security advisor still flags the two trigger functions).
- Professor feedback still to do: calendar reminders (subscribe link / prompt after joining), extra safety ("I got home" check-in, verified badge).
