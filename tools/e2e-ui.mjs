// Headless Chrome check of the page at 360 px and desktop: intro + preview map, the race (drive along the road,
// spin out by dragging off it, overview), finishing (by driving the shortest road path), the result, reduce motion,
// and the Play together room messages inside an iframe.
//   node tools/e2e-ui.mjs            (no leaderboard: ?api=off; HUB=off by default for the rating box)
//   API=http://127.0.0.1:8891 node tools/e2e-ui.mjs   (with a local worker on 8891)
// Screenshots go to tools/results/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { serve } from './serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'tools/results');
fs.mkdirSync(OUT, { recursive: true });
const PORT = 8088;
const API = process.env.API || 'off';
const HUB = process.env.HUB || 'off';
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = `http://localhost:${PORT}/`;
const qs = (extra = '') => `?api=${encodeURIComponent(API)}&hub=${encodeURIComponent(HUB)}${extra}`;

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failures++; };

/** Shortest road path start -> finish over the day file's segments (snapping shared points), as local px. */
function roadPath(day) {
  const key = (x, y) => `${x},${y}`;
  const pts = new Map(), adj = new Map();
  const node = (x, y) => { const k = key(x, y); if (!pts.has(k)) { pts.set(k, [x, y]); adj.set(k, []); } return k; };
  for (const r of day.roads) {
    let x = 0, y = 0, prev = null;
    for (let i = 1; i < r.length; i += 2) {
      x += r[i]; y += r[i + 1];
      const k = node(x, y);
      if (prev) { const d = Math.hypot(pts.get(prev)[0] - x, pts.get(prev)[1] - y); adj.get(prev).push([k, d]); adj.get(k).push([prev, d]); }
      prev = k;
    }
  }
  const near = ([x, y]) => { let b = null, bd = Infinity; for (const [k, [px, py]] of pts) { const d = Math.hypot(px - x, py - y); if (d < bd) { bd = d; b = k; } } return b; };
  const s = near(day.start), e = near(day.end);
  const dist = new Map([[s, 0]]), prev = new Map(), done = new Set();
  const q = [[0, s]];
  while (q.length) {
    q.sort((a, b) => a[0] - b[0]);
    const [d, u] = q.shift();
    if (done.has(u)) continue;
    done.add(u);
    if (u === e) break;
    for (const [v, w] of adj.get(u)) if (d + w < (dist.get(v) ?? Infinity)) { dist.set(v, d + w); prev.set(v, u); q.push([d + w, v]); }
  }
  const out = [];
  for (let k = e; k; k = prev.get(k)) out.unshift(pts.get(k));
  return out;
}

const srv = await serve(PORT);
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  // --- phone ---
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, hasTouch: false });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack || e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(BASE + qs());
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('jgg:name', 'Tester'); });
  await page.goto(BASE + qs());
  await page.waitForSelector('#start:not([disabled])', { timeout: 15000 });
  await page.waitForTimeout(1500);
  await page.waitForSelector('#preview.map-ready', { timeout: 15000 }).catch(() => {});
  ok(await page.locator('#preview.map-ready:not(.no-gl)').count() > 0, 'preview map loads (WebGL)');
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(OUT, 'intro-360.png'), fullPage: true });
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(sw <= 360, `no horizontal scroll at 360 (scrollWidth ${sw})`);

  const file = await page.evaluate(async () => {
    const { puzzle, todayKey } = await import('./js/daily.js');
    return puzzle(todayKey()).file;
  });
  const day = JSON.parse(fs.readFileSync(path.join(ROOT, `site/data/days/${file}.json`), 'utf8'));

  await page.click('#start');
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, 'race-countdown-360.png') });
  await page.waitForFunction(() => !document.querySelector('#race-banner').textContent.match(/^[123]$/), null, { timeout: 5000 });
  ok(await page.isVisible('#race'), 'race screen shows');

  const pos = () => page.evaluate(() => JSON.parse(localStorage.getItem('drivle:games:v1') || '{}'));
  const W = 360, H = 740, cx = W / 2, cy = H / 2;

  // drag off the road, at right angles to it: a spin-out
  const route = roadPath(day);
  ok(route.length > 2, `the finish is reachable by road (${route.length} points)`);
  const [a, b] = [route[0], route.find((p) => Math.hypot(p[0] - route[0][0], p[1] - route[0][1]) > 10) || route[1]];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(cx - nx * 12 * i, cy - ny * 12 * i);
  await page.mouse.up();
  await page.waitForTimeout(60);
  await page.screenshot({ path: path.join(OUT, 'race-spin-360.png') });
  await page.waitForTimeout(400);
  ok(Number(await page.textContent('#hud-spins')) >= 1, `dragging off the road spins out (${await page.textContent('#hud-spins')})`);

  // overview
  await page.locator('#peek').dispatchEvent('pointerdown');
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, 'race-overview-360.png') });
  await page.locator('#peek').dispatchEvent('pointerup');
  await page.waitForTimeout(700);

  // drive the shortest road path by dragging the map (map follows the finger: drag opposite to travel)
  const carAt = () => page.evaluate(() => window.__race && [window.__race.x, window.__race.y]);
  let spinsBefore = Number(await page.textContent('#hud-spins'));
  for (let i = 1; i < route.length; i++) {
    const here = await carAt();
    if (!here) break;
    let [tx, ty] = route[i];
    let dx = tx - here[0], dy = ty - here[1];
    const d = Math.hypot(dx, dy);
    if (d < 0.5) continue;
    const n = Math.max(1, Math.ceil(d / 3));
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let k = 1; k <= n; k++) await page.mouse.move(cx - (dx * k) / n, cy - (dy * k) / n);
    await page.waitForTimeout(20);
    await page.mouse.move(cx - dx, cy - dy, { steps: 1 });
    await page.waitForTimeout(120); // no fling: stop before letting go
    await page.mouse.up();
    if (await page.isHidden('#race')) break;
  }
  await page.waitForTimeout(400);
  const spinsDriving = Number(await page.textContent('#hud-spins')) - spinsBefore;
  ok(spinsDriving <= 2, `driving the road path barely spins (${spinsDriving})`);
  await page.waitForSelector('#done:not([hidden])', { timeout: 6000 }).catch(() => {});
  ok(await page.isVisible('#done'), 'reaching the finish shows the result');
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, 'done-360.png'), fullPage: true });
  const g = (await pos())[new Date().toISOString().slice(0, 10)];
  ok(g?.finishedAt && !g.gaveUp, 'finished race saved');
  ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);

  // --- desktop, light, archive-less, random race ---
  const d = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' });
  const dp = await d.newPage();
  await dp.goto(BASE + qs('&route=4'));
  await dp.waitForSelector('#start:not([disabled])', { timeout: 15000 });
  await dp.waitForTimeout(1200);
  await dp.screenshot({ path: path.join(OUT, 'intro-desktop-practice.png'), fullPage: true });
  ok((await dp.textContent('#level')).includes('practice'), 'random race is marked practice');
  await dp.click('#start');
  await dp.waitForTimeout(2600);
  await dp.keyboard.down('ArrowUp'); await dp.waitForTimeout(400); await dp.keyboard.up('ArrowUp');
  await dp.screenshot({ path: path.join(OUT, 'race-desktop.png') });
  await dp.click('#giveup');
  await dp.click('#confirm-yes');
  await dp.waitForSelector('#done:not([hidden])');
  ok((await dp.textContent('#daily-score')) === 'DNF', 'giving up shows DNF');

  // --- reduced motion ---
  const r = await browser.newContext({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  const rp = await r.newPage();
  await rp.goto(BASE + qs('&route=2'));
  await rp.waitForSelector('#start:not([disabled])', { timeout: 15000 });
  await rp.click('#start');
  await rp.waitForTimeout(2200);
  ok(await rp.isVisible('#race'), 'reduced motion: race runs');

  // --- room: iframe on the same origin, messages to the parent ---
  const room = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const roomPage = await room.newPage();
  await roomPage.goto(`${BASE}data/config.json`);
  await roomPage.setContent(`<iframe id="f" style="width:380px;height:760px;border:0" src="${BASE}${qs('&seed=12345')}"></iframe>`);
  await roomPage.evaluate(() => { window.msgs = []; addEventListener('message', (e) => window.msgs.push(e.data)); });
  const frame = await (await roomPage.$('#f')).contentFrame();
  await frame.waitForSelector('#start:not([disabled])', { timeout: 15000 });
  ok(await frame.evaluate(() => document.documentElement.classList.contains('in-room')), 'room: compact layout');
  await frame.click('#start');
  await roomPage.waitForTimeout(2400);
  await frame.click('#giveup');
  await frame.click('#confirm-yes');
  await roomPage.waitForTimeout(500);
  const msgs = await roomPage.evaluate(() => window.msgs);
  const fin = msgs.find((m) => m?.type === 'finish');
  ok(!!fin && fin.game === 'drivle' && fin.score === 0, `room: finish posted (${JSON.stringify(fin)})`);
  ok(await frame.textContent('#room-score') === '0', 'room: #room-score set');
} finally {
  await browser.close();
  srv.close();
}
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
