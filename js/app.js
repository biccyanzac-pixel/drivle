// Drivle UI: intro (with a preview map) -> full-screen race -> result, share, leaderboard. Archive replays.
// Random practice races (?seed=<n> from a Play together room, or the "Random city" button) are never sent anywhere.
import { EPOCH, addDays, dayNumber, fmtDist, fmtTime, hasPuzzle, msUntilNextUtcDay, puzzle, todayKey } from './daily.js';
import { ROUTES } from './routes.js';
import { Race, preview, SPIN_MS } from './race.js';
import * as api from './api.js';
import * as store from './storage.js';

const $ = (id) => document.getElementById(id);
const SITE = 'https://biccyanzac-pixel.github.io/drivle/';
const M = () => window.JGG?.motion;
const IN_ROOM = window.parent !== window; // inside the jacob.gg/play lobby's iframe
if (IN_ROOM) document.documentElement.classList.add('in-room');
const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, '0');
const show = (id, on = true) => { $(id).hidden = !on; };

// mode.practice = a route file number for a random race (not today's, never on a board)
let mode = { day: todayKey(), archive: false, practice: null };
let p = null;          // the race's meta (puzzle(day), or a route for practice)
let g = null;          // this race's saved state
let dayFile = null;    // the loaded day file
let race = null;       // the running Race
let undoPreview = null;
let hudTimer = null;
let flushing = null;
let loadSeq = 0;

function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined) n.append(c);
  return n;
}

const files = new Map();
function loadFile(n) {
  if (!files.has(n)) {
    files.set(n, fetch(`data/days/${n}.json`).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .catch((e) => { files.delete(n); throw e; }));
  }
  return files.get(n);
}

const isPractice = () => mode.practice !== null;
const finished = () => !!g?.finishedAt;
const racing = () => !!g?.startedAt && !g.finishedAt;
const save = () => { if (!isPractice()) store.save(mode.day, g); };
const raceMs = () => g.ms ?? ((g.finishedAt ?? Date.now()) - g.startedAt);

function tickCountdown() {
  const s = Math.floor(msUntilNextUtcDay() / 1000);
  $('countdown').textContent = `Next in ${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  if (!mode.archive && !isPractice() && mode.day !== todayKey() && !racing()) { mode = { day: todayKey(), archive: false, practice: null }; render(); }
}

// --- room (jacob.gg/play): how far along and the time, never the route. See jacob.gg/docs/room-contract.md ---

/** The room score: more is better. 1000 minus 2 a second (at least 1) for a finish, 0 for giving up. */
export const roomScore = (ms, gaveUp) => (gaveUp ? 0 : Math.max(1, Math.round(1000 - (2 * ms) / 1000)));

function roomPost(type, extra = {}) {
  if (!IN_ROOM) return;
  const msg = { jgg: 'room', type, game: 'drivle', day: mode.day, spins: g?.spins ?? 0, ...extra };
  try { window.parent.postMessage(msg, location.origin); } catch { /* the lobby is optional */ }
}
function roomProgress() {
  if (!race || !dayFile) return;
  const total = Math.hypot(dayFile.start[0] - dayFile.end[0], dayFile.start[1] - dayFile.end[1]) * dayFile.mpp || 1;
  roomPost('progress', { p: Math.max(0, Math.min(0.99, 1 - race.toGo() / total)) });
}
function roomFinish(already = false) {
  const ms = raceMs();
  roomPost('finish', { p: 1, score: roomScore(ms, g.gaveUp), solved: !g.gaveUp, ms, already });
}

// --- views ----------------------------------------------------------------------------------------

function meta() {
  if (isPractice()) {
    const r = ROUTES[mode.practice - 1];
    return { ...r, file: mode.practice, number: null };
  }
  return puzzle(mode.day);
}

function freshGame() {
  return { startedAt: null, finishedAt: null, ms: null, spins: 0, driven: 0, x: undefined, y: undefined, trail: null,
    gaveUp: false, sentStart: false, sentFinish: false, late: false };
}

async function render() {
  const seq = ++loadSeq;
  p = meta();
  g = isPractice() ? (g && g._practice === mode.practice ? g : { ...freshGame(), _practice: mode.practice }) : store.game(mode.day);
  const title = isPractice() ? 'Drivle · random race' : `Drivle #${p.number}${g.late || (mode.archive && !finished()) ? ` · ${mode.day} (played later)` : ''}`;
  $('daynum').textContent = title;
  if (isPractice()) $('level').textContent = 'Random race · practice, not on the leaderboard';
  else if (window.JGG) $('level').replaceChildren(JGG.levelChip(mode.day));
  $('intro-title').textContent = `${p.city}: drive to ${p.to}`;
  $('route-line').replaceChildren('From ', el('b', { dir: 'auto', text: p.from }), ` · ${fmtDist(p.par)} by road`);
  show('sunday-note', !!p.mainOnly);
  hideSyncError();
  if (undoPreview) { undoPreview(); undoPreview = null; }

  if (finished()) {
    show('intro', false);
    show('done', true);
    renderDone();
    roomFinish(true);
  } else {
    show('done', false); show('intro', true);
    const name = api.savedName();
    $('name').value = name;
    show('name-field', !name && !isPractice());
    hideError('start-error');
    if (window.JGG) JGG.playingAs({ mount: $('playing-as'), name, onChange: (n) => { api.saveName(n); $('name').value = n; } });
    else { $('playing-as').textContent = name ? `Playing as ${name}.` : ''; show('playing-as', !!name); }
    show('playing-as', !!name && !isPractice());
    $('start-label').textContent = racing() ? 'Back to the race (the clock is running)' : 'Start the race';
    $('start').disabled = true;
    $('practice').textContent = isPractice() ? "Back to today's race" : 'Random city (practice)';
    show('practice', !IN_ROOM);
  }
  renderBoard();

  show('preview-wait', true);
  $('preview-wait').textContent = 'Loading the map…';
  try {
    dayFile = await loadFile(p.file);
  } catch (e) {
    if (seq === loadSeq) $('preview-wait').textContent = `Couldn't load today's map (${e.message}). Check your connection and reload.`;
    return;
  }
  if (seq !== loadSeq) return;
  show('preview-wait', false);
  if (finished()) {
    undoPreview = preview($('done-map'), dayFile, g.trail);
  } else {
    undoPreview = preview($('preview'), dayFile);
    $('start').disabled = false;
    if (racing() && IN_ROOM) enterRace(); // a room reload: straight back in
  }
}

// --- the race ---------------------------------------------------------------------------------------

function setBanner(text, cls = '') {
  const b = $('race-banner');
  b.textContent = text;
  b.className = `race-banner ${cls}`;
  if (!text) return;
  if (b.animate && !reduced()) b.animate([{ opacity: 0, transform: 'translate(-50%, -50%) scale(0.92)' }, { opacity: 1, transform: 'translate(-50%, -50%) scale(1)' }],
    { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
}

function tickHud() {
  if (!g?.startedAt || !race) { $('hud-time').textContent = '0:00.0'; return; }
  const ms = (g.finishedAt ?? Date.now()) - g.startedAt;
  const s = ms / 1000;
  $('hud-time').textContent = `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  $('hud-to').textContent = `${fmtDist(race.toGo())} to the finish`;
}

async function enterRace() {
  if (race || !dayFile) return;
  const resuming = racing();
  document.documentElement.classList.add('racing');
  show('race', true);
  $('race').classList.remove('leaving');
  if ($('race').animate && !reduced()) $('race').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease' });
  const saved = resuming && Number.isFinite(g.x) ? { x: g.x, y: g.y, trail: g.trail, spins: g.spins, driven: g.driven } : null;
  const day = mode.day, practice = mode.practice;
  race = new Race($('race-map'), dayFile, saved, {
    crash: (spins) => {
      g.spins = spins;
      $('hud-spins').textContent = spins;
      const box = $('hud-spins-box');
      if (box.animate && !reduced()) box.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], { duration: 240, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
      setBanner('Off road!', 'warn');
      clearTimeout(enterRace.bt);
      enterRace.bt = setTimeout(() => { if ($('race-banner').classList.contains('warn')) setBanner(''); }, SPIN_MS + 350);
      save();
    },
    change: (st) => { Object.assign(g, st); save(); roomProgress(); },
    finish: () => { if (mode.day === day && mode.practice === practice) arrive(); },
  });
  window.__race = race; // for tools/e2e-ui.mjs
  $('hud-spins').textContent = race.spins;
  clearInterval(hudTimer);
  hudTimer = setInterval(tickHud, 100);
  tickHud();
  if (resuming) { race.go(); setBanner(''); flush(); return; }
  for (const n of ['3', '2', '1']) {
    setBanner(n, 'count');
    await sleep(reduced() ? 500 : 600);
    if (!race) return;
  }
  g.startedAt = Date.now();
  g.late = !isPractice() && mode.day !== todayKey();
  save();
  race.go();
  setBanner('GO!', 'go');
  setTimeout(() => { if ($('race-banner').classList.contains('go')) setBanner(''); }, 700);
  roomProgress();
  flush();
}

function leaveRace() {
  clearInterval(hudTimer);
  if (race) { race.destroy(); race = null; }
  setBanner('');
  show('confirm', false);
  show('race', false);
  document.documentElement.classList.remove('racing');
}

async function arrive() {
  g.finishedAt = Date.now();
  Object.assign(g, race.state());
  g.ms = null; // until the server's time comes, the browser's is shown
  save();
  tickHud();
  clearInterval(hudTimer);
  setBanner(`Finished! ${fmtTime(g.finishedAt - g.startedAt)}`, 'win');
  try { navigator.vibrate?.([30, 60, 30]); } catch { /* fine */ }
  roomFinish(false);
  flush();
  await sleep(reduced() ? 600 : 1300);
  toResult();
}

function giveUp() {
  if (!racing()) return;
  g.finishedAt = Date.now();
  g.gaveUp = true;
  if (race) Object.assign(g, race.state());
  save();
  roomFinish(false);
  flush();
  toResult();
}

function toResult() {
  leaveRace();
  render();
  M()?.scroll($('card'), { block: 'start' });
}

// --- leaderboard sync -------------------------------------------------------------------------------

function flush() {
  if (isPractice() || !api.enabled() || !g?.startedAt) return Promise.resolve();
  if (flushing) return flushing;
  const day = mode.day;
  flushing = (async () => {
    try {
      if (!g.sentStart || (g.finishedAt && !g.sentFinish)) {
        const st = await api.start(day, api.savedName() || 'Driver');
        if (mode.day !== day || isPractice()) return;
        g.sentStart = true;
        g.late = st.late;
        if (st.finished) { g.sentFinish = true; if (st.ms) g.ms = st.ms; }
        save();
      }
      if (g.finishedAt && !g.sentFinish) {
        let r;
        try { r = await api.finish(day, g.spins, Math.round(g.driven || 0), g.gaveUp); }
        catch (e) { if (e.code === 'finished' && e.state) r = e.state; else throw e; }
        if (mode.day !== day || isPractice()) return;
        g.sentFinish = true;
        if (r.ms && !g.gaveUp) g.ms = r.ms;
        save();
        if (finished() && !$('done').hidden) renderDone();
        renderBoard();
      }
      hideSyncError();
    } catch (e) {
      if (mode.day === day) showSyncError(`Couldn't reach the leaderboard: ${e.message}`);
    } finally { flushing = null; }
  })();
  return flushing;
}

function showSyncError(msg) { $('sync-error-text').textContent = msg; show('sync-error', true); }
function hideSyncError() { show('sync-error', false); }

// --- result -----------------------------------------------------------------------------------------

function praise() {
  if (g.gaveUp) return 'Pulled over';
  const kmh = (p.par / 1000) / (raceMs() / 3600000);
  if (g.spins === 0 && kmh > 90) return 'Flawless drive';
  if (g.spins === 0) return 'Clean run';
  if (kmh > 120) return 'Rally driver';
  if (g.spins <= 2) return 'Made it';
  return 'Bumpy ride';
}

function renderDone() {
  const ms = raceMs();
  $('daily-score-caption').textContent = isPractice() ? 'Random race' : g.late ? `Your replay of ${mode.day}` : "Today's result";
  $('done-title').textContent = praise();
  const sc = $('daily-score');
  sc.textContent = g.gaveUp ? 'DNF' : fmtTime(ms);
  sc.className = `score ${!g.gaveUp && g.spins === 0 ? 'good' : ''}`;
  $('done-sub').textContent = `${p.city}: ${p.from} to ${p.to}`;
  const kmh = g.gaveUp ? null : (p.par / 1000) / (ms / 3600000);
  const stats = [
    ['Spin-outs', String(g.spins)],
    ['You drove', fmtDist(g.driven || 0)],
    ['Shortest by road', fmtDist(p.par)],
    kmh ? ['Average', `${Math.round(kmh)} km/h`] : null,
  ].filter(Boolean);
  $('stats').replaceChildren(...stats.map(([k, v], i) => {
    const d = el('div', { class: 'stat jgg-reveal', style: `--jgg-i: ${i}` }, el('dt', { text: k }), el('dd', { text: v }));
    return d;
  }));
  $('room-score').textContent = String(roomScore(ms, g.gaveUp));
  $('come-back').textContent = isPractice() ? "Today's race is the one that counts." : mode.day === todayKey() ? 'Come back tomorrow for a new city.' : "Today's race is waiting too.";
  show('share-done', false);
  show('share', !isPractice());
  if (!isPractice()) window.JGG?.rate({ game: 'drivle', day: mode.day, mount: $('rate') });
  else $('rate').replaceChildren();
  show('again', !IN_ROOM);
  $('again').textContent = isPractice() ? 'Another random city' : 'Practice: a random city';
}

function shareText() {
  const streak = g.late ? 0 : store.streak(todayKey(), addDays);
  const head = `Drivle #${p.number}${g.late ? ' (replay)' : ''} 🚗 ${g.gaveUp ? 'DNF' : fmtTime(raceMs())}${streak > 1 ? `  🔥${streak}` : ''}`;
  const spins = g.spins ? `${'💫'.repeat(Math.min(g.spins, 8))}${g.spins > 8 ? '+' : ''} ${g.spins} spin-out${g.spins === 1 ? '' : 's'}` : '✨ no spin-outs';
  return `${head}\n${spins}\n📍 ${p.city} → ${p.to}\n${SITE}`;
}

async function share() {
  const text = shareText();
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { await navigator.share({ text }); return; }
    await navigator.clipboard.writeText(text);
    show('share-done', true);
  } catch (e) {
    if (e?.name !== 'AbortError') prompt('Copy your result:', text);
  }
}

// --- leaderboard ------------------------------------------------------------------------------------

async function renderBoard() {
  if (!api.enabled() || isPractice() || IN_ROOM) { show('board', false); return; }
  const day = mode.day;
  const late = mode.archive && !(finished() && !g.late);
  show('board', true);
  $('board').querySelector('h2').textContent = late ? `Played later: ${day}` : day === todayKey() ? "Today's leaderboard" : `Leaderboard: ${day}`;
  let b;
  try { b = await api.board(day, late); }
  catch (e) { $('board-note').textContent = `Leaderboard unavailable: ${e.message}`; show('board-note', true); return; }
  if (mode.day !== day || isPractice()) return;
  show('board-note', false);
  const players = b.players ?? 0;
  $('players').textContent = players ? `${b.finished ?? 0} of ${players} finished` : '';
  const rows = [...(b.top || [])];
  if (b.you) rows.push(null, b.you);
  $('rows').replaceChildren(...rows.map((r) => r === null ? el('li', { class: 'row-gap', text: '···' })
    : el('li', { class: `row${r.you ? ' me' : ''}` },
      el('span', { class: 'row-rank', text: `${r.rank ?? ''}` }),
      el('div', { class: 'row-main' },
        el('div', { class: 'row-name', dir: 'auto', text: r.name ?? '?' }),
        el('div', { class: 'row-sub', text: `${r.spins ? `💫 ${r.spins} spin-out${r.spins === 1 ? '' : 's'}` : '✨ clean'}${r.driven ? ` · ${fmtDist(r.driven)}` : ''}` })),
      el('span', { class: 'row-score', text: fmtTime(r.ms) }))));
  show('board-empty', !(b.top || []).length);
}

// --- archive ----------------------------------------------------------------------------------------

async function browseArchive() {
  const list = $('archive-list');
  if (!list.hidden) { list.hidden = true; return; }
  const today = todayKey();
  const items = [];
  for (let d = addDays(today, -1); d >= EPOCH; d = addDays(d, -1)) items.push(d);
  let summary = {};
  try { if (api.enabled() && items.length) summary = (await api.days(items[items.length - 1], items[0])).days || {}; }
  catch { /* the list works without counts */ }
  list.replaceChildren(...(items.length ? items.map((d) => {
    const s = summary[d];
    const mine = store.game(d);
    const pd = puzzle(d);
    return el('li', {}, el('button', { class: 'archive-list-item', type: 'button', onclick: () => openArchive(d) },
      el('span', { class: 'archive-list-day', text: `Drivle #${dayNumber(d)} · ${d} · ${pd.city}${pd.mainOnly ? ' · Sunday special' : ''}` }),
      el('span', { class: 'archive-list-prompt', text: [
        s?.players ? `${s.players} raced on the day${s.best ? `, best ${fmtTime(s.best)}` : ''}` : 'Nobody raced on the day',
        mine.finishedAt ? `you: ${mine.gaveUp ? 'DNF' : fmtTime(mine.ms ?? mine.finishedAt - mine.startedAt)}` : mine.startedAt ? 'you: in progress' : null].filter(Boolean).join(' · ') })));
  }) : [el('li', { class: 'archive-list-empty', text: 'No past days yet. Drivle started today: try a random city instead.' })]));
  list.hidden = false;
}

function openArchive(d) {
  mode = { day: d, archive: d !== todayKey(), practice: null };
  $('archive-list').hidden = true;
  render();
  M()?.scroll($('card'), { block: 'start' });
}

function randomRoute() {
  const today = hasPuzzle(todayKey()) ? puzzle(todayKey()).file : 0;
  let n;
  do { n = 1 + Math.floor(Math.random() * ROUTES.length); } while (n === today && ROUTES.length > 1);
  return n;
}

function togglePractice() {
  mode = isPractice() ? { day: todayKey(), archive: false, practice: null } : { day: todayKey(), archive: false, practice: randomRoute() };
  g = null;
  render();
  M()?.scroll($('card'), { block: 'start' });
}

// --- errors -----------------------------------------------------------------------------------------

function showError(id, msg) { $(id).textContent = msg; show(id, true); }
function hideError(id) { show(id, false); }

// --- boot -------------------------------------------------------------------------------------------

$('start-form').addEventListener('submit', (e) => {
  e.preventDefault();
  hideError('start-error');
  if (!isPractice()) {
    const name = ($('name').value || api.savedName()).replace(/\s+/g, ' ').trim();
    if (!name) { showError('start-error', 'Enter a name for the leaderboard.'); return; }
    api.saveName(name.slice(0, 20));
  }
  enterRace();
});
$('retry').addEventListener('click', () => { hideSyncError(); flush(); });
$('share').addEventListener('click', share);
$('archive-browse').addEventListener('click', browseArchive);
$('practice').addEventListener('click', togglePractice);
$('again').addEventListener('click', () => { mode = { day: todayKey(), archive: false, practice: randomRoute() }; g = null; render(); M()?.scroll($('card'), { block: 'start' }); });
$('giveup').addEventListener('click', () => { show('confirm', true); $('confirm-no').focus(); });
$('confirm-no').addEventListener('click', () => show('confirm', false));
$('confirm-yes').addEventListener('click', () => { show('confirm', false); giveUp(); });
const peek = (on) => (e) => {
  if (!race) return;
  if (e.type === 'keydown' && e.code !== 'Space') return;
  if (e.type === 'keyup' && e.code !== 'Space') return;
  e.preventDefault();
  race.peek(on);
  $('peek').setAttribute('aria-pressed', String(on));
};
for (const ev of ['pointerdown']) $('peek').addEventListener(ev, peek(true));
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) $('peek').addEventListener(ev, peek(false));
$('peek').addEventListener('keydown', peek(true));
$('peek').addEventListener('keyup', peek(false));
$('peek').addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('keydown', (e) => { if (race && e.code === 'Space' && e.target === document.body) peek(true)(e); });
addEventListener('keyup', (e) => { if (race && e.code === 'Space' && e.target === document.body) peek(false)(e); });
addEventListener('pagehide', () => { if (race && racing()) { Object.assign(g, race.state()); save(); } });

(async function boot() {
  await api.loadConfig();
  const q = new URLSearchParams(location.search);
  const seed = q.get('seed'), route = q.get('route'), day = q.get('day');
  if (seed !== null && /^\d+$/.test(seed)) { mode = { day: todayKey(), archive: false, practice: (Number(seed) % ROUTES.length) + 1 }; render(); }
  else if (route !== null && +route >= 1 && +route <= ROUTES.length) { mode = { day: todayKey(), archive: false, practice: +route }; render(); }
  else if (day && hasPuzzle(day) && day < todayKey()) openArchive(day);
  else render();
  tickCountdown();
  setInterval(tickCountdown, 1000);
})();

