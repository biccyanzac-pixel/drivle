// localStorage, wrapped so the game works with storage blocked or empty (private mode, cleared data).
// One race per day: { startedAt, finishedAt, ms, spins, driven, x, y, trail, gaveUp, sentStart, sentFinish, late }
//   ms = the server's time for the race once it has it (else the browser's).

const KEY = 'drivle:games:v1';

function readAll() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}

let mem = readAll();

function writeAll() {
  try { localStorage.setItem(KEY, JSON.stringify(mem)); }
  catch {
    // full: drop the trails of old days and try once more
    for (const d of Object.keys(mem)) if (mem[d]?.finishedAt) delete mem[d].trail;
    try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch { /* progress lasts for this page */ }
  }
}

export function game(day) {
  const g = mem[day] || {};
  return {
    startedAt: g.startedAt ?? null, finishedAt: g.finishedAt ?? null, ms: g.ms ?? null, spins: g.spins || 0,
    driven: g.driven || 0, x: g.x, y: g.y, trail: g.trail || null, gaveUp: !!g.gaveUp,
    sentStart: !!g.sentStart, sentFinish: !!g.sentFinish, late: !!g.late,
  };
}

export function save(day, g) {
  mem[day] = g;
  writeAll();
}

/** Consecutive days (ending today or yesterday) finished on the day itself. */
export function streak(today, addDays) {
  const done = (d) => { const g = mem[d]; return g && !g.late && g.finishedAt && !g.gaveUp; };
  let n = 0;
  let d = done(today) ? today : addDays(today, -1);
  while (done(d)) { n++; d = addDays(d, -1); }
  return n;
}
