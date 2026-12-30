// node --test test/
// Pins the schedule (never change a past or current day) and checks every built day file is playable.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { EPOCH, dayNumber, puzzle, routeIndex, fmtTime, fmtDist } from '../site/js/daily.js';
import { ROUTES } from '../site/js/routes.js';
import { Roads } from '../site/js/roads.js';

const file = (n) => new URL(`../site/data/days/${n}.json`, import.meta.url);

test('EPOCH and day numbers', () => {
  assert.equal(EPOCH, '2026-12-30');
  assert.equal(dayNumber('2026-12-30'), 1);
  assert.equal(dayNumber('2027-01-05'), 7);
});

test('golden days never change', () => {
  // These must never change once live. Add more as days pass; never edit one.
  const GOLDEN = {
    '2026-12-30': { city: 'San Francisco', to: 'the Golden Gate Bridge Vista Point', file: 1 },
    '2026-12-31': { city: 'Edinburgh', to: 'Cramond', file: 2 },
    '2027-01-01': { city: 'Paris', to: 'Boulogne-Billancourt', file: 3 },
  };
  const PINNED = JSON.parse(fs.readFileSync(new URL('./golden.json', import.meta.url), 'utf8'));
  for (const [day, want] of Object.entries(GOLDEN)) {
    const p = puzzle(day);
    assert.equal(p.city, want.city);
    assert.equal(p.to, want.to);
    assert.equal(routeIndex(day), want.file);
  }
  // every built day file is byte-for-byte what it was when first pinned
  for (const [n, sha] of Object.entries(PINNED)) {
    const got = crypto.createHash('sha256').update(fs.readFileSync(file(n))).digest('hex');
    assert.equal(got, sha, `day file ${n} changed`);
  }
});

test('every built day: start and finish on the road, weekday rules', () => {
  for (let n = 1; n <= ROUTES.length; n++) {
    const d = JSON.parse(fs.readFileSync(file(n), 'utf8'));
    const r = ROUTES[n - 1];
    assert.equal(d.n, n);
    assert.equal(d.city, r.city);
    const roads = new Roads(d);
    assert.ok(roads.onRoad(...d.start), `#${n} start on a road`);
    assert.ok(roads.onRoad(...d.end), `#${n} finish on a road`);
    assert.ok(r.par > 500 && r.par < 9000, `#${n} par ${r.par}`);
    const weekday = new Date(Date.parse(`${EPOCH}T00:00:00Z`) + (n - 1) * 864e5).getUTCDay();
    assert.equal(!!r.mainOnly, weekday === 0, `#${n} main roads only on Sundays`);
    if (r.mainOnly) assert.ok(d.roads.every((w) => w[0] <= 5), `#${n} Sunday has main roads only`);
  }
});

test('collision: off the road is refused, along the road is fine', () => {
  const d = JSON.parse(fs.readFileSync(file(1), 'utf8'));
  const roads = new Roads(d);
  const n = roads.nearest(...d.start);
  // along the road
  const a = roads.move(d.start[0], d.start[1], n.tx * 6, n.ty * 6);
  assert.equal(a.crashed, false);
  // straight off it, at right angles, far
  const b = roads.move(d.start[0], d.start[1], -n.ty * 80, n.tx * 80);
  const c = roads.move(d.start[0], d.start[1], n.ty * 80, -n.tx * 80);
  assert.ok(b.crashed || c.crashed, 'leaving the road at right angles crashes');
  assert.equal(roads.onRoad(-50, -50), false);
});

test('formatting', () => {
  assert.equal(fmtTime(53400), '53.4 s');
  assert.equal(fmtTime(83400), '1:23.4');
  assert.equal(fmtDist(2470), '2.5 km');
  assert.equal(fmtDist(842), '840 m');
});
