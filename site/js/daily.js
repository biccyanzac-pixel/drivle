// Shared by the site and the leaderboard worker (worker/src/index.js imports this file).
//
// Each day's race is a fixed, pre-built file: site/data/days/<n>.json (road outlines, start, finish), listed in
// routes.js. Both are made once by tools/build-days.mjs and never change, so a past or current day never changes.
// Days past the end of the built list wrap round to the start of it (build more before that happens).
import { ROUTES } from './routes.js';

export const EPOCH = '2026-12-30'; // Drivle #1. Never change once live: it renumbers every day.
export const MIN_MS = 3000;        // a finished race faster than this isn't a person dragging a map

/** UTC day key YYYY-MM-DD. */
export function todayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);

export function dayNumber(day) {
  return Math.round((dayMs(day) - dayMs(EPOCH)) / 864e5) + 1;
}

export function addDays(day, n) {
  return new Date(dayMs(day) + n * 864e5).toISOString().slice(0, 10);
}

export function msUntilNextUtcDay(now = Date.now()) {
  return Math.ceil((now + 1) / 864e5) * 864e5 - now;
}

export function validDay(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
    && !Number.isNaN(dayMs(day)) && new Date(dayMs(day)).toISOString().slice(0, 10) === day;
}

export function hasPuzzle(day) {
  return validDay(day) && day >= EPOCH;
}

/** Which built route file a day uses (1-based). */
export function routeIndex(day) {
  return ((dayNumber(day) - 1) % ROUTES.length) + 1;
}

/** The day's race, without its road data: { day, number, weekday, file, city, from, to, mainOnly, par, crow, mpp }. */
export function puzzle(day) {
  if (!hasPuzzle(day)) throw new Error(`No Drivle for ${day}.`);
  const file = routeIndex(day);
  const r = ROUTES[file - 1];
  return { ...r, day, number: dayNumber(day), weekday: new Date(dayMs(day)).getUTCDay(), file };
}

/** "1:23.4" or "12.4 s". */
export function fmtTime(ms) {
  if (ms === null || ms === undefined) return '';
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

/** "2.4 km" or "850 m". */
export function fmtDist(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.max(0, Math.round(m / 10) * 10)} m`;
}
