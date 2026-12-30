// Builds the frozen day files: site/data/days/<n>.json (the road outlines the car may drive on, start, finish) and
// site/js/routes.js (one line per day, also bundled by the worker).
//
//   node tools/build-days.mjs <fromDay> <toDay>      e.g. node tools/build-days.mjs 1 60
//
// It refuses to touch a day that already has a file (never change a past or current day). Each day:
//   1. PLACES[(n - 1) % PLACES.length] (tools/places.mjs): geocode the finish (Nominatim), get the driving route
//      from the city centre to it (OSRM demo server).
//   2. Walk back along that route by the weekday's distance: that point is the start, on a main road in the city.
//   3. Download every drivable road in the box around start and finish (Overpass, OpenStreetMap), snap start and
//      finish to it, and check the finish is reachable by road inside the box (Dijkstra; its length is the par).
//   4. Write the roads in web-mercator pixels at zoom 16, the same pixels the map tiles use, relative to the box.
// Map data © OpenStreetMap contributors (ODbL).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLACES } from './places.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAYS_DIR = path.join(ROOT, 'site/data/days');
const ROUTES_JS = path.join(ROOT, 'site/js/routes.js');
const UA = 'jgg-drivle-daybuilder/1.0';
const EPOCH = '2026-12-30';
const Z = 16;
// Weekday (0 = Sunday) -> how far before the finish the start is, along the real route, in km. Sunday: main roads only.
const TARGET_KM = [3.4, 1.6, 2.0, 2.5, 3.0, 3.6, 4.3];
const PAD_M = 700;

const CLASSES = {
  motorway: 0, motorway_link: 5, trunk: 1, trunk_link: 5, primary: 2, primary_link: 5, secondary: 3, secondary_link: 5,
  tertiary: 4, tertiary_link: 5, unclassified: 6, residential: 6, living_street: 6, road: 6, service: 7,
};
const MAIN = new Set([0, 1, 2, 3, 4, 5]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dayKey = (n) => new Date(Date.parse(`${EPOCH}T00:00:00Z`) + (n - 1) * 864e5).toISOString().slice(0, 10);
const toRad = (d) => (d * Math.PI) / 180;
function hav(a, b) {
  const dLat = toRad(b[0] - a[0]), dLon = toRad(b[1] - a[1]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(s));
}
const worldPx = ([lat, lon]) => {
  const s = 256 * 2 ** Z, x = ((lon + 180) / 360) * s;
  const sin = Math.sin(toRad(lat));
  return [x, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s];
};

async function getJSON(url, opts = {}, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url.slice(0, 80)}`);
      return await res.json();
    } catch (e) {
      if (i >= tries - 1) throw e;
      console.warn('  retry:', e.message);
      await sleep(5000 * (i + 1));
    }
  }
}

async function geocode(place) {
  await sleep(1100); // Nominatim: at most one request a second
  const r = await getJSON(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(place.q)}`);
  if (r[0]) {
    const ll = [Number(r[0].lat), Number(r[0].lon)];
    if (hav(ll, place.ll) < 6000) return ll;
    console.warn(`  geocode of ${place.q} is ${(hav(ll, place.ll) / 1000).toFixed(1)} km from the fallback; using the fallback`);
  }
  return place.ll;
}

async function route(a, b) {
  const r = await getJSON(`https://router.project-osrm.org/route/v1/driving/${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson`);
  if (r.code !== 'Ok') throw new Error('OSRM: ' + r.code);
  return r.routes[0].geometry.coordinates.map(([lon, lat]) => [lat, lon]);
}

/** The point `m` metres before the end of a polyline, and the part of the line from there to the end. */
function walkBack(line, m) {
  let left = m;
  for (let i = line.length - 1; i > 0; i--) {
    const d = hav(line[i - 1], line[i]);
    if (d >= left) {
      const t = 1 - left / d;
      const p = [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
      return { point: p, part: [p, ...line.slice(i)] };
    }
    left -= d;
  }
  return { point: line[0], part: line };
}

async function roads(bbox) {
  const [s, w, n, e] = bbox;
  const q = `[out:json][timeout:120];way["highway"~"^(${Object.keys(CLASSES).join('|')})$"]["area"!="yes"]["access"!~"^(private|no)$"]["service"!~"^(parking_aisle|driveway|drive-through|emergency_access)$"](${s},${w},${n},${e});(._;>;);out body qt;`;
  const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
  for (let i = 0; ; i++) {
    await sleep(2000 + 4000 * i);
    try { return await getJSON(MIRRORS[i % MIRRORS.length], { method: 'POST', body: new URLSearchParams({ data: q }) }, 1); }
    catch (e) { if (i >= 8) throw e; console.warn('  overpass:', e.message); }
  }
}

function dijkstra(adj, from) {
  const dist = new Map([[from, 0]]);
  const heap = [[0, from]];
  const push = (x) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  while (heap.length) {
    const [d, u] = pop();
    if (d > dist.get(u)) continue;
    for (const [v, w] of adj.get(u) || []) {
      const nd = d + w;
      if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); push([nd, v]); }
    }
  }
  return dist;
}

async function buildDay(n) {
  const day = dayKey(n);
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  const mainOnly = weekday === 0;
  const place = PLACES[(n - 1) % PLACES.length];
  console.log(`#${n} ${day} ${place.city} -> ${place.to}${mainOnly ? ' (main roads only)' : ''}`);
  const dest = await geocode(place);
  const line = await route(place.centre, dest);
  const target = TARGET_KM[weekday] * 1000;
  const { point: startGuess, part } = walkBack(line, target);
  const end = line[line.length - 1];

  let s = 90, w = 180, nn = -90, e = -180;
  for (const [la, lo] of part) { s = Math.min(s, la); nn = Math.max(nn, la); w = Math.min(w, lo); e = Math.max(e, lo); }
  const dLat = PAD_M / 111320, dLon = PAD_M / (111320 * Math.cos(toRad((s + nn) / 2)));
  const bbox = [s - dLat, w - dLon, nn + dLat, e + dLon];
  const osm = await roads(bbox);

  const nodes = new Map();
  for (const el of osm.elements) if (el.type === 'node') nodes.set(el.id, [el.lat, el.lon]);
  const ways = osm.elements.filter((el) => el.type === 'way' && CLASSES[el.tags?.highway] !== undefined)
    .map((wy) => ({ cls: CLASSES[wy.tags.highway], name: wy.tags.name || wy.tags.ref || '', nodes: wy.nodes.filter((id) => nodes.has(id)) }))
    .filter((wy) => wy.nodes.length > 1 && (!mainOnly || MAIN.has(wy.cls)));

  const adj = new Map();
  const link = (a, b) => { const d = hav(nodes.get(a), nodes.get(b)); (adj.get(a) || adj.set(a, []).get(a)).push([b, d]); (adj.get(b) || adj.set(b, []).get(b)).push([a, d]); };
  for (const wy of ways) for (let i = 1; i < wy.nodes.length; i++) link(wy.nodes[i - 1], wy.nodes[i]);

  const nearest = (pt, ok = () => true) => {
    let best = null, bd = Infinity;
    for (const id of adj.keys()) { if (!ok(id)) continue; const d = hav(pt, nodes.get(id)); if (d < bd) { bd = d; best = id; } }
    return [best, bd];
  };
  // prefer a start on a main road
  const mainNodes = new Set(ways.filter((wy) => wy.cls <= 4).flatMap((wy) => wy.nodes));
  let [startId, sd] = nearest(startGuess, (id) => mainNodes.has(id));
  if (startId === null || sd > 150) [startId, sd] = nearest(startGuess);
  const dist = dijkstra(adj, startId);
  let [endId, ed] = nearest(end, (id) => dist.has(id));
  const par = dist.get(endId);
  const crow = hav(nodes.get(startId), nodes.get(endId));
  if (ed > 250 || par < target * 0.5) throw new Error(`#${n}: finish ${ed.toFixed(0)} m off, par ${par.toFixed(0)} m for target ${target}`);
  const startWay = ways.filter((wy) => wy.nodes.includes(startId)).sort((a, b) => a.cls - b.cls)[0];

  // encode: pixels at zoom 16 relative to the box's top-left, integers, deltas
  const [ox, oy] = worldPx([bbox[2], bbox[1]]).map(Math.floor);
  const [bx, by] = worldPx([bbox[0], bbox[3]]).map(Math.ceil);
  const local = (id) => { const [x, y] = worldPx(nodes.get(id)); return [Math.round(x - ox), Math.round(y - oy)]; };
  const out = [];
  for (const wy of ways) {
    const arr = [wy.cls];
    let px = 0, py = 0;
    for (const id of wy.nodes) { const [x, y] = local(id); if (arr.length > 1 && x === px && y === py) continue; arr.push(x - px, y - py); px = x; py = y; }
    if (arr.length >= 5) out.push(arr);
  }
  const meta = {
    n, day, city: place.city, from: startWay?.name || place.city, to: place.to, mainOnly,
    par: Math.round(par), crow: Math.round(crow), mpp: +(156543.03392 * Math.cos(toRad((bbox[0] + bbox[2]) / 2)) / 2 ** Z).toFixed(4),
  };
  const file = { ...meta, z: Z, origin: [ox, oy], size: [bx - ox, by - oy], start: local(startId), end: local(endId), roads: out };
  fs.writeFileSync(path.join(DAYS_DIR, `${n}.json`), JSON.stringify(file));
  console.log(`   from ${meta.from} · par ${(par / 1000).toFixed(2)} km · ${out.length} roads · ${(fs.statSync(path.join(DAYS_DIR, `${n}.json`)).size / 1024).toFixed(0)} KB`);
  return meta;
}

function readRoutes() {
  if (!fs.existsSync(ROUTES_JS)) return [];
  const m = fs.readFileSync(ROUTES_JS, 'utf8').match(/export const ROUTES = (\[[\s\S]*?\]);/);
  return m ? JSON.parse(m[1]) : [];
}

function writeRoutes(list) {
  fs.writeFileSync(ROUTES_JS, `// GENERATED by tools/build-days.mjs: one entry per puzzle day (index 0 = Drivle #1, ${EPOCH}). Frozen: never edit
// or reorder an entry; only append new days with the tool. The worker bundles this file to sanity-check times.
// par = the shortest road distance start -> finish in metres; crow = straight line; mpp = metres per map pixel.
export const ROUTES = ${JSON.stringify(list, null, 0).replace(/\},\{/g, '},\n  {').replace(/^\[\{/, '[\n  {').replace(/\}\]$/, '},\n]').replace(/,\n\]$/, '\n]')};
`);
}

const [from, to] = process.argv.slice(2).map(Number);
if (!from || !to) { console.error('usage: node tools/build-days.mjs <fromDay> <toDay>'); process.exit(1); }
fs.mkdirSync(DAYS_DIR, { recursive: true }); fs.mkdirSync(path.dirname(ROUTES_JS), { recursive: true });
const list = readRoutes();
if (from !== list.length + 1) { console.error(`Days 1-${list.length} are built; the next is ${list.length + 1}.`); process.exit(1); }
for (let n = from; n <= to; n++) {
  if (fs.existsSync(path.join(DAYS_DIR, `${n}.json`))) { console.error(`Day ${n} exists; refusing to overwrite.`); process.exit(1); }
  list.push(await buildDay(n));
  writeRoutes(list);
}
