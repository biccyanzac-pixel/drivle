# Drivle

A jacob.gg daily game: https://biccyanzac-pixel.github.io/drivle/

Every day, a race from a main road in a big city to a place just outside it, on a real street map. Drag the map like
on any phone map: your car stays in the middle and goes where the map takes it, but only along roads. Leave the road
and you spin out (0.3 s with no control, and it counts). An arrow on the screen edge points to the finish; hold
**Overview** to see the whole route. Fastest time wins.

- Weekday curve: Monday's race is the shortest (about 1.6 km before the finish along the real route), getting longer to
  Saturday (about 4.3 km). Sunday special: only main roads count, side streets are off-road.
- Random city: practice on any day's route, never on the leaderboard. In a jacob.gg Play together room, pick
  Drivle with "Random" to race a friend on the same random city.
- Leaderboard: server-timed from GO to the finish. Archive replays go on a "played later" board.

| Folder | What |
| --- | --- |
| `site/` | The page (GitHub Pages from `gh-pages`): `js/race.js` driving, `js/roads.js` collision, `js/map.js` the map, `data/days/` the frozen days |
| `worker/` | Leaderboard worker (Cloudflare + the shared `words-leaderboard` D1, tables `drivle_*`) |
| `tools/build-days.mjs` | Builds new day files from OpenStreetMap (run once per batch; never rebuilds a day) |

Deploy: `cd worker && npm run db:init && npx wrangler deploy`; site: `git subtree split --prefix site -b gh-pages && git push -f origin gh-pages`.

Map © OpenFreeMap, © OpenMapTiles, data © OpenStreetMap contributors (ODbL). MapLibre GL JS (BSD-3-Clause).
