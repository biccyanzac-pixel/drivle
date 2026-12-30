# Drivle: notes for coding agents

Race out of a real city on a real map: drag the map to drive, stay on the road (leaving it spins the car out for
0.3 s), reach the red pin. Fastest server-timed race wins. Start with README.md.

Critical rules:
- **jacob.gg house rules and shared kit:** read `../jacob.gg/PLAYBOOK.md` before changing the look, the results
  screen, the leaderboard flow or the leaderboard table. Don't redefine the kit's base CSS. If the `drivle_games` table
  changes, update the hub's `worker/src/sources.js` so plays keep counting.
- **Never change a past or current day.** Each day is a frozen file, `site/data/days/<n>.json`, listed in
  `site/js/routes.js`, made by `tools/build-days.mjs` (OpenStreetMap roads via Overpass, OSRM for the route,
  Nominatim for the finish). Never rebuild or edit a built day. To add days: append places to `tools/places.mjs` if you
  like, then `node tools/build-days.mjs <next> <last>` and `node tools/pin-days.mjs`. Days past the last built one wrap
  round to day 1's file, so build more before 2027-02-19 (51 built; the last built day is 2027-02-18). `test/golden.json` pins every day file's hash.
- **Map:** OpenFreeMap vector tiles (free, no key, no limits; attribution on screen and in credits.html) drawn by
  MapLibre GL, vendored in `site/vendor/` (no CDN). CARTO now needs a key, and OSM's own tile servers forbid apps:
  don't switch to either. Roads for collision come from the day file, in zoom-16 web-mercator pixels.
- **Room play:** inside the jacob.gg/play iframe the game posts `{ jgg: 'room', type: 'progress' | 'finish', ... }`
  (`p`, `spins`, `ms`, `score` = 1000 − 2 per second, 0 for giving up). `?seed=<n>` (the lobby's Random mode) and
  `?route=<n>` play any built route as practice: never sent to the leaderboard.
- **Shared database:** the worker uses the `words-leaderboard` D1 (no free D1 slot left). Every Drivle table is named
  `drivle_*`; never touch another game's tables.
- After changing `site/js/daily.js` or `site/js/routes.js`, redeploy the worker (it bundles them).
- Free project: ask the owner before adding any paid service. Commit as
  `biccyanzac-pixel <285977456+biccyanzac-pixel@users.noreply.github.com>` (repo-local config).
- Ports: site 8088, worker 8891.
- Tests: `npm test` (schedule, day files, collision); `cd worker && rm -rf .wrangler && npm run db:init:local && npm run dev:local`,
  then `npm test` in `worker/`; `node tools/e2e-ui.mjs` (headless Chrome; `API=http://127.0.0.1:8891` to include the
  worker). `?debug` on the page draws the collision shape over the map.
