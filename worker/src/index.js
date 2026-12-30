/**
 * Drivle leaderboard: Cloudflare Worker + D1 (the shared `words-leaderboard` database, tables `drivle_*`).
 * Same shape as Stretchle's and Factle's workers.
 *
 * The race is timed by this worker's clock: /api/start (sent at the player's GO) to /api/finish. "Late" (an archive
 * replay) is decided by its clock at the start, and there is one race per player per day. Spin-outs and the distance
 * driven are the browser's word, shown for interest only; the time is what ranks. What it can't check is that the
 * car stayed on the road: the accepted trade-off of a free static game (the road data is public in the site).
 */
import { MIN_MS, hasPuzzle, puzzle, todayKey, validDay } from '../../site/js/daily.js';

const MAX_NAME = 20;
const BOARD_SIZE = 20;

function validateName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!name || [...name].length > MAX_NAME) return null;
  return name;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --- HTTP plumbing ---

function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.length) return '*';
  return allowed.includes(origin) ? origin : allowed[0];
}

function cors(request, env) {
  return {
    'Access-Control-Allow-Origin': allowedOrigin(request, env),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(request, env, body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors(request, env) } });
}

function fail(request, env, code, message, status, extra = {}) {
  return json(request, env, { error: code, message, ...extra }, status);
}

const hits = new Map(); // in-memory, per isolate: enough to blunt a burst
function rateLimited(ip, bucket, limit) {
  const now = Date.now(), key = `${bucket}:${ip}`;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 3600_000);
  const over = recent.length >= limit;
  if (!over) recent.push(now);
  hits.set(key, recent);
  return over;
}

async function readBody(request) {
  try { return (await request.json()) ?? {}; } catch { return null; }
}

// --- players and races ---

async function handleSession(request, env, ip) {
  if (rateLimited(ip, 'session', 30)) return fail(request, env, 'rate_limited', 'Too many new sessions from here.', 429);
  const playerId = crypto.randomUUID(), token = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO drivle_players (id, token_hash, created_at) VALUES (?, ?, ?)')
    .bind(playerId, await sha256Hex(token), new Date().toISOString()).run();
  return json(request, env, { playerId, token });
}

async function verifyPlayer(env, playerId, token) {
  if (typeof playerId !== 'string' || typeof token !== 'string' || !playerId || !token) return false;
  const row = await env.DB.prepare('SELECT token_hash FROM drivle_players WHERE id = ?').bind(playerId).first();
  return !!row && row.token_hash === (await sha256Hex(token));
}

/** What the browser gets back about its own race. */
function gameView(row, day) {
  return { day, late: !!row.is_late, startedAt: row.started_at, finished: !!row.finished, gaveUp: !!row.gave_up,
    spins: row.spins, driven: row.driven, ms: row.ms };
}

const getGame = (env, playerId, day) =>
  env.DB.prepare('SELECT * FROM drivle_games WHERE player_id = ? AND day_key = ?').bind(playerId, day).first();

function checkDay(request, env, day) {
  if (!validDay(day) || !hasPuzzle(day)) return fail(request, env, 'bad_day', 'There is no Drivle for that day.', 400);
  if (day > todayKey()) return fail(request, env, 'bad_day', "That day hasn't happened yet.", 400);
  return null;
}

async function auth(request, env) {
  const body = await readBody(request);
  if (!body) return { err: fail(request, env, 'bad_request', 'Invalid JSON.', 400) };
  if (!(await verifyPlayer(env, body.playerId, body.token))) return { err: fail(request, env, 'bad_session', 'Invalid or missing session. Reload the page.', 401) };
  const bad = checkDay(request, env, body.day);
  if (bad) return { err: bad };
  return { body };
}

/** Start (or resume) the player's race for a day. The server's clock starts here. */
async function handleStart(request, env, ip) {
  if (rateLimited(ip, 'start', 120)) return fail(request, env, 'rate_limited', 'Too many races from here. Try again later.', 429);
  const { body, err } = await auth(request, env);
  if (err) return err;
  const { playerId, day } = body;
  const name = validateName(body.name);
  if (!name) return fail(request, env, 'bad_name', `Name must be 1-${MAX_NAME} characters.`, 400);

  const late = day !== todayKey() ? 1 : 0;
  const ins = await env.DB.prepare(
    `INSERT INTO drivle_games (player_id, day_key, is_late, display_name, started_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (player_id, day_key) DO NOTHING`,
  ).bind(playerId, day, late, name, new Date().toISOString()).run();
  if (ins.meta?.changes) {
    await env.DB.prepare(
      `INSERT INTO drivle_day_stats (day_key, is_late, players) VALUES (?, ?, 1)
         ON CONFLICT (day_key, is_late) DO UPDATE SET players = players + 1`,
    ).bind(day, late).run();
  }
  return json(request, env, gameView(await getGame(env, playerId, day), day));
}

const int = (v, max) => (Number.isFinite(+v) ? Math.max(0, Math.min(max, Math.round(+v))) : 0);

/** The race is over: stop the clock. gaveUp = no finish (not on the board). */
async function handleFinish(request, env, ip) {
  if (rateLimited(ip, 'finish', 240)) return fail(request, env, 'rate_limited', 'Too many races from here. Try again later.', 429);
  const { body, err } = await auth(request, env);
  if (err) return err;
  const { playerId, day } = body;
  const row = await getGame(env, playerId, day);
  if (!row) return fail(request, env, 'not_started', 'Start the race first.', 409);
  if (row.finished) return fail(request, env, 'finished', 'This race is over.', 409, { state: gameView(row, day) });

  const gaveUp = body.gaveUp ? 1 : 0;
  const now = new Date();
  const ms = now - Date.parse(row.started_at);
  if (!gaveUp && ms < MIN_MS) return fail(request, env, 'bad_time', 'That was impossibly fast.', 400);
  const p = puzzle(day);
  const res = await env.DB.prepare(
    `UPDATE drivle_games SET finished = 1, gave_up = ?, spins = ?, driven = ?, ms = ?, finished_at = ?
      WHERE player_id = ? AND day_key = ? AND finished = 0`,
  ).bind(gaveUp, int(body.spins, 9999), int(body.driven, Math.max(50000, p.par * 20)), ms, now.toISOString(), playerId, day).run();
  if (!res.meta?.changes) return fail(request, env, 'conflict', 'The race was already finished. Reload the page.', 409);
  if (!gaveUp) {
    await env.DB.prepare(
      'UPDATE drivle_day_stats SET finished = finished + 1, best = MIN(COALESCE(best, ?), ?) WHERE day_key = ? AND is_late = ?',
    ).bind(ms, ms, day, row.is_late).run();
  }
  return json(request, env, gameView(await getGame(env, playerId, day), day));
}

// --- boards ---

const BOARD_COLS = 'player_id, display_name, spins, driven, ms, finished_at';
const view = (r, rank, playerId) => ({ rank, name: r.display_name, spins: r.spins, driven: r.driven, ms: r.ms, you: r.player_id === playerId });

export async function fetchBoard(env, day, late, playerId) {
  const lateN = late ? 1 : 0;
  const { results } = await env.DB.prepare(
    `SELECT ${BOARD_COLS} FROM drivle_games WHERE day_key = ? AND is_late = ? AND finished = 1 AND gave_up = 0
      ORDER BY ms ASC, finished_at ASC LIMIT ?`,
  ).bind(day, lateN, BOARD_SIZE).all();
  const top = (results ?? []).map((r, i) => view(r, i + 1, playerId));
  const stats = await env.DB.prepare('SELECT players, finished, best FROM drivle_day_stats WHERE day_key = ? AND is_late = ?')
    .bind(day, lateN).first();
  let you = null;
  if (playerId && !top.some((r) => r.you)) {
    const mine = await env.DB.prepare(
      `SELECT ${BOARD_COLS} FROM drivle_games WHERE player_id = ? AND day_key = ? AND is_late = ? AND finished = 1 AND gave_up = 0`,
    ).bind(playerId, day, lateN).first();
    if (mine) {
      const above = await env.DB.prepare(
        `SELECT COUNT(*) AS c FROM drivle_games WHERE day_key = ? AND is_late = ? AND finished = 1 AND gave_up = 0
           AND (ms < ? OR (ms = ? AND finished_at < ?))`,
      ).bind(day, lateN, mine.ms, mine.ms, mine.finished_at).first();
      you = view(mine, (above?.c ?? 0) + 1, playerId);
    }
  }
  return { day, late: !!late, players: stats?.players ?? 0, finished: stats?.finished ?? 0, best: stats?.best ?? null, top, you };
}

async function handleLeaderboard(request, env) {
  const url = new URL(request.url);
  const day = url.searchParams.get('day') || todayKey();
  if (!validDay(day) || !hasPuzzle(day)) return fail(request, env, 'bad_day', 'Invalid day.', 400);
  return json(request, env, await fetchBoard(env, day, url.searchParams.get('late') === '1', url.searchParams.get('playerId')));
}

async function handleDays(request, env) {
  const url = new URL(request.url);
  const to = url.searchParams.get('to') || todayKey();
  const from = url.searchParams.get('from') || to;
  if (!validDay(from) || !validDay(to)) return fail(request, env, 'bad_day', 'Invalid day.', 400);
  const { results } = await env.DB.prepare(
    'SELECT day_key, is_late, players, finished, best FROM drivle_day_stats WHERE day_key BETWEEN ? AND ?',
  ).bind(from, to).all();
  const days = {};
  for (const r of results ?? []) {
    days[r.day_key] ??= { players: 0, finished: 0, best: null, latePlayers: 0 };
    if (r.is_late) days[r.day_key].latePlayers = r.players;
    else Object.assign(days[r.day_key], { players: r.players, finished: r.finished, best: r.best });
  }
  return json(request, env, { days });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request, env) });
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    try {
      if (url.pathname === '/api/session' && request.method === 'POST') return await handleSession(request, env, ip);
      if (url.pathname === '/api/start' && request.method === 'POST') return await handleStart(request, env, ip);
      if (url.pathname === '/api/finish' && request.method === 'POST') return await handleFinish(request, env, ip);
      if (url.pathname === '/api/leaderboard' && request.method === 'GET') return await handleLeaderboard(request, env);
      if (url.pathname === '/api/days' && request.method === 'GET') return await handleDays(request, env);
      if (url.pathname === '/api/health') return json(request, env, { ok: true, today: todayKey() });
      return fail(request, env, 'not_found', 'No such endpoint.', 404);
    } catch (err) {
      console.error(err);
      return fail(request, env, 'server_error', 'Something broke. Try again.', 500);
    }
  },
};
