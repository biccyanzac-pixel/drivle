// API test against a local worker: node test/e2e.mjs http://127.0.0.1:8891
// (cd worker && rm -rf .wrangler && npm run db:init:local && npm run dev:local)
import { todayKey } from '../../site/js/daily.js';

const BASE = process.argv[2] || 'http://127.0.0.1:8891';
const ORIGIN = 'http://localhost:8088';
let failures = 0;
const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) failures++; };
const post = async (path, body) => {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json(), cors: r.headers.get('access-control-allow-origin') };
};
const get = async (path) => { const r = await fetch(BASE + path, { headers: { Origin: ORIGIN } }); return { status: r.status, body: await r.json() }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const day = todayKey();
const a = (await post('/api/session', {})).body;
const b = (await post('/api/session', {})).body;
ok(a.playerId && a.token, 'session issued');

let r = await post('/api/start', { ...a, day, name: 'Alpha' });
ok(r.status === 200 && r.body.finished === false && r.cors === ORIGIN, 'start: 200 with CORS');
r = await post('/api/start', { ...a, day, name: 'Alpha' });
ok(r.status === 200, 'start again resumes');
r = await post('/api/start', { ...a, token: 'nope', day, name: 'Alpha' });
ok(r.status === 401, 'bad token refused');
r = await post('/api/start', { ...a, day: '2099-01-01', name: 'Alpha' });
ok(r.status === 400, 'future day refused');
r = await post('/api/start', { ...a, day: '2020-01-01', name: 'Alpha' });
ok(r.status === 400, 'day before EPOCH refused');
r = await post('/api/finish', { ...a, day, spins: 1, driven: 2000 });
ok(r.status === 400 && r.body.error === 'bad_time', 'finish too fast refused');
r = await post('/api/finish', { ...b, day, spins: 0 });
ok(r.status === 409 && r.body.error === 'not_started', 'finish before start refused');

await post('/api/start', { ...b, day, name: 'Bravo' });
await sleep(3300);
r = await post('/api/finish', { ...a, day, spins: 2, driven: 2400 });
ok(r.status === 200 && r.body.finished && r.body.ms >= 3000 && r.body.spins === 2, `finish: timed by the server (${r.body.ms} ms)`);
r = await post('/api/finish', { ...a, day, spins: 0 });
ok(r.status === 409 && r.body.error === 'finished', 'second finish refused');
await sleep(300);
r = await post('/api/finish', { ...b, day, gaveUp: true });
ok(r.status === 200 && r.body.gaveUp, 'give up recorded');

r = await get(`/api/leaderboard?day=${day}&playerId=${a.playerId}`);
ok(r.status === 200 && r.body.top.length === 1 && r.body.top[0].name === 'Alpha' && r.body.top[0].you, 'board: finisher only, marked you');
ok(r.body.players === 2 && r.body.finished === 1 && r.body.best === r.body.top[0].ms, 'board: day stats');
r = await get(`/api/days?from=${day}&to=${day}`);
ok(r.body.days[day]?.players === 2, 'days summary');
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
