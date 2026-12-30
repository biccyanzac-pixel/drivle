// The race: drag the map like any phone map, and the car in the middle of the screen goes where the map takes it,
// but only along roads. Leaving the road spins the car out: 0.3 s with no control, and it counts.
// A fling coasts like a real map, with the same collision. An arrow on the screen edge points at the finish.
import { MapView } from './map.js';
import { Roads } from './roads.js';
import { fmtDist } from './daily.js';

export const SPIN_MS = 300;     // no control after leaving the road
const FINISH_R = 18;            // local px (~20-30 m)
const MAX_V = 2600;             // fling speed cap, local px per second
const FRICTION = 3.4;           // fling decay per second (exponential)
const KEY_V = 560;              // keyboard driving speed
const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

const CAR_SVG = `<svg viewBox="0 0 40 64" aria-hidden="true"><defs><linearGradient id="cb" x1="0" x2="1"><stop offset="0" stop-color="#d9322b"/><stop offset=".5" stop-color="#ff5a4e"/><stop offset="1" stop-color="#d9322b"/></linearGradient></defs>
<rect x="3" y="10" width="5" height="12" rx="2" fill="#222"/><rect x="32" y="10" width="5" height="12" rx="2" fill="#222"/>
<rect x="3" y="42" width="5" height="12" rx="2" fill="#222"/><rect x="32" y="42" width="5" height="12" rx="2" fill="#222"/>
<path d="M20 2c8 0 13 5 13 14v34c0 8-5 12-13 12S7 58 7 50V16C7 7 12 2 20 2z" fill="url(#cb)" stroke="#7a1410" stroke-width="1.5"/>
<path d="M11 20c2-4 16-4 18 0l-2 9H13z" fill="#1c2a3a"/><path d="M13 44h14l2 6c-3 3-15 3-18 0z" fill="#1c2a3a"/>
<rect x="12" y="4" width="4" height="3" rx="1" fill="#fff6c8"/><rect x="24" y="4" width="4" height="3" rx="1" fill="#fff6c8"/></svg>`;

const el = (cls, html = '') => { const n = document.createElement('div'); n.className = cls; n.innerHTML = html; return n; };

function pins(host) {
  const finish = el('pin finish', '<svg viewBox="0 0 32 44" aria-hidden="true"><path d="M16 43C16 43 2 26 2 15a14 14 0 0128 0c0 11-14 28-14 28z" fill="#e8453c" stroke="#a52a22" stroke-width="1.5"/><circle cx="16" cy="15" r="5.5" fill="#fff"/></svg>');
  const start = el('pin start');
  host.append(start, finish);
  return { start, finish };
}

/** A still map that fits the start and the finish: the intro's preview of the day's race. */
export function preview(host, day, trail = null) {
  const map = new MapView(host, day);
  const p = pins(host);
  const canvas = trail && trail.length >= 4 ? document.createElement('canvas') : null;
  if (canvas) { canvas.className = 'trail'; host.append(canvas); }
  const [sx, sy] = day.start, [ex, ey] = day.end;
  const place = () => {
    map.resize();
    map.cx = (sx + ex) / 2; map.cy = (sy + ey) / 2;
    map.s = Math.min(1, map.fitScale(Math.min(sx, ex), Math.min(sy, ey), Math.max(sx, ex), Math.max(sy, ey), 36));
    map.render();
    const a = map.toScreen(sx, sy), b = map.toScreen(ex, ey);
    p.start.style.transform = `translate(${a[0]}px, ${a[1]}px)`;
    p.finish.style.transform = `translate(${b[0]}px, ${b[1]}px)`;
    if (canvas) {
      const dpr = Math.min(2, devicePixelRatio || 1);
      canvas.width = Math.round(map.W * dpr); canvas.height = Math.round(map.H * dpr);
      const c = canvas.getContext('2d');
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.beginPath();
      for (let i = 0; i < trail.length; i += 2) { const [x, y] = map.toScreen(trail[i], trail[i + 1]); i ? c.lineTo(x, y) : c.moveTo(x, y); }
      c.lineJoin = c.lineCap = 'round';
      c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 6; c.stroke();
      c.strokeStyle = '#3b7cf0'; c.lineWidth = 3.5; c.stroke();
    }
  };
  place();
  const ro = new ResizeObserver(place);
  ro.observe(host);
  return () => { ro.disconnect(); map.destroy(); p.start.remove(); p.finish.remove(); canvas?.remove(); };
}

export class Race {
  /**
   * host: the full-screen map element. day: the day file. saved: { x, y, trail, spins, driven } to resume, or null.
   * on: { crash(spins), finish(), change(state) }
   */
  constructor(host, day, saved, on) {
    this.host = host;
    this.day = day;
    this.on = on;
    this.roads = new Roads(day);
    this.map = new MapView(host, day);
    const ok = saved && Number.isFinite(saved.x) && this.roads.onRoad(saved.x, saved.y);
    this.x = ok ? saved.x : day.start[0];
    this.y = ok ? saved.y : day.start[1];
    this.trail = ok && Array.isArray(saved.trail) ? saved.trail.slice(-8000) : [this.x, this.y];
    this.spins = ok ? saved.spins | 0 : 0;
    this.driven = ok ? +saved.driven || 0 : 0;
    this.heading = -Math.PI / 2;
    this.vx = this.vy = 0;
    this.pending = [0, 0];
    this.frozenUntil = 0;
    this.live = false;
    this.done = false;
    this.peeking = false;
    this.keys = new Set();

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'trail';
    this.ctx = this.canvas.getContext('2d');
    const p = pins(host);
    this.pinStart = p.start;
    this.pinFinish = p.finish;
    this.car = el('car', `<div class="car-body">${CAR_SVG}</div>`);
    this.carBody = this.car.firstChild;
    this.arrow = el('arrow', '<div class="arrow-head"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l9 18-9-4-9 4z"/></svg></div><span class="arrow-dist"></span>');
    this.arrowHead = this.arrow.firstChild;
    this.arrowDist = this.arrow.lastChild;
    host.append(this.canvas, this.car, this.arrow);
    if (new URLSearchParams(location.search).has('debug')) this.debug = true;

    this.bind();
    this.resize();
    this.t = performance.now();
    this.frame = this.frame.bind(this);
    this.raf = requestAnimationFrame(this.frame);
  }

  bind() {
    const h = this.host;
    this.onDown = (e) => {
      if (this.drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, samples: [[e.timeStamp, e.clientX, e.clientY]] };
      this.vx = this.vy = 0;
      try { h.setPointerCapture(e.pointerId); } catch { /* fine */ }
    };
    this.onMove = (e) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.id) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      d.x = e.clientX; d.y = e.clientY;
      d.samples.push([e.timeStamp, e.clientX, e.clientY]);
      if (d.samples.length > 8) d.samples.shift();
      // the map follows the finger, so the camera (and the car) move the other way
      this.pending[0] -= dx / this.map.s;
      this.pending[1] -= dy / this.map.s;
    };
    this.onUp = (e) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.id) return;
      this.drag = null;
      const now = e.timeStamp, recent = d.samples.filter((s) => now - s[0] < 90);
      if (recent.length >= 2 && e.type === 'pointerup') {
        const a = recent[0], b = recent[recent.length - 1], dt = Math.max(16, b[0] - a[0]) / 1000;
        let vx = -(b[1] - a[1]) / dt / this.map.s, vy = -(b[2] - a[2]) / dt / this.map.s;
        const v = Math.hypot(vx, vy);
        if (v > MAX_V) { vx *= MAX_V / v; vy *= MAX_V / v; }
        if (v > 60) { this.vx = vx; this.vy = vy; }
      }
    };
    this.onKey = (e) => {
      const k = { ArrowUp: 'u', KeyW: 'u', ArrowDown: 'd', KeyS: 'd', ArrowLeft: 'l', KeyA: 'l', ArrowRight: 'r', KeyD: 'r' }[e.code];
      if (!k || !this.live) return;
      e.preventDefault();
      if (e.type === 'keydown') this.keys.add(k); else this.keys.delete(k);
    };
    this.onResize = () => this.resize();
    h.addEventListener('pointerdown', this.onDown);
    h.addEventListener('pointermove', this.onMove);
    h.addEventListener('pointerup', this.onUp);
    h.addEventListener('pointercancel', this.onUp);
    addEventListener('keydown', this.onKey);
    addEventListener('keyup', this.onKey);
    addEventListener('resize', this.onResize);
  }

  resize() {
    this.map.resize();
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.map.W * dpr);
    this.canvas.height = Math.round(this.map.H * dpr);
  }

  /** Let the player drive (after the countdown). */
  go() { this.live = true; this.t = performance.now(); }

  peek(on) { this.peeking = on; if (on) { this.vx = this.vy = 0; this.pending = [0, 0]; } }

  state() {
    return { x: Math.round(this.x * 10) / 10, y: Math.round(this.y * 10) / 10, trail: this.trail, spins: this.spins, driven: Math.round(this.driven) };
  }

  spin() {
    this.spins++;
    this.frozenUntil = performance.now() + SPIN_MS;
    this.vx = this.vy = 0;
    this.pending = [0, 0];
    this.keys.clear();
    // ease back toward the middle of the road so the next push doesn't spin again at once
    const n = this.roads.nearest(this.x, this.y);
    if (n) { const nx = this.x + (n.cx - this.x) * 0.35, ny = this.y + (n.cy - this.y) * 0.35; if (this.roads.onRoad(nx, ny)) { this.x = nx; this.y = ny; } }
    try { navigator.vibrate?.(45); } catch { /* not supported */ }
    if (this.carBody.animate && !reduced()) {
      const a = this.heading * 180 / Math.PI + 90;
      this.carBody.animate([
        { transform: `rotate(${a}deg) scale(1)` },
        { transform: `rotate(${a + 250}deg) scale(1.12)`, offset: 0.45 },
        { transform: `rotate(${a + 450}deg) scale(1.04)`, offset: 0.8 },
        { transform: `rotate(${a + 360}deg) scale(1)` },
      ], { duration: SPIN_MS + 60, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
      const puff = el('puff');
      this.car.append(puff);
      puff.animate([{ opacity: 0.55, transform: 'translate(-50%, -50%) scale(0.5)' }, { opacity: 0, transform: 'translate(-50%, -50%) scale(1.6)' }],
        { duration: 420, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }).finished.then(() => puff.remove(), () => puff.remove());
    }
    this.host.classList.remove('crashed');
    void this.host.offsetWidth;
    this.host.classList.add('crashed');
    this.on.crash?.(this.spins);
  }

  step(dt, now) {
    if (!this.live || this.done) { this.pending = [0, 0]; return; }
    if (this.peeking || this.map.s < 0.97) { this.pending = [0, 0]; return; }
    if (now < this.frozenUntil) { this.pending = [0, 0]; this.vx = this.vy = 0; return; }
    let [dx, dy] = this.pending;
    this.pending = [0, 0];
    if (!this.drag && (this.vx || this.vy)) {
      dx += this.vx * dt; dy += this.vy * dt;
      const f = Math.exp(-FRICTION * dt);
      this.vx *= f; this.vy *= f;
      if (Math.hypot(this.vx, this.vy) < 25) this.vx = this.vy = 0;
    }
    if (this.keys.size) {
      const kx = (this.keys.has('r') ? 1 : 0) - (this.keys.has('l') ? 1 : 0), ky = (this.keys.has('d') ? 1 : 0) - (this.keys.has('u') ? 1 : 0);
      const L = Math.hypot(kx, ky) || 1;
      dx += (kx / L) * KEY_V * dt; dy += (ky / L) * KEY_V * dt;
    }
    if (!dx && !dy) return;
    const r = this.roads.move(this.x, this.y, dx, dy);
    if (r.moved > 0.3) {
      const mx = r.x - this.x, my = r.y - this.y;
      const target = Math.atan2(my, mx);
      let d = target - this.heading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.heading += d * Math.min(1, r.moved / 6);
    }
    this.x = r.x; this.y = r.y;
    this.driven += r.moved * this.day.mpp;
    const t = this.trail, lx = t[t.length - 2], ly = t[t.length - 1];
    if (Math.hypot(this.x - lx, this.y - ly) > 6) { t.push(Math.round(this.x), Math.round(this.y)); if (t.length > 16000) t.splice(0, 2); }
    if (r.crashed) { this.spin(); }
    if (Math.hypot(this.x - this.day.end[0], this.y - this.day.end[1]) <= FINISH_R) {
      this.done = true;
      this.vx = this.vy = 0;
      this.on.finish?.();
    }
    this.changed = true;
  }

  frame(now) {
    const dt = Math.min(0.05, (now - this.t) / 1000);
    this.t = now;
    this.step(dt, now);
    const m = this.map;
    // camera: on the car, or pulled back to show the start, the car and the finish while peeking
    let tx = this.x, ty = this.y, ts = 1;
    if (this.peeking) {
      const [sx, sy] = this.day.start, [ex, ey] = this.day.end;
      const x0 = Math.min(sx, ex, this.x), x1 = Math.max(sx, ex, this.x), y0 = Math.min(sy, ey, this.y), y1 = Math.max(sy, ey, this.y);
      tx = (x0 + x1) / 2; ty = (y0 + y1) / 2;
      ts = Math.max(0.06, Math.min(0.6, m.fitScale(x0, y0, x1, y1, 56)));
    }
    if (reduced()) { m.cx = tx; m.cy = ty; m.s = ts; }
    else {
      const k = 1 - Math.exp(-dt * 12);
      const lk = Math.abs(Math.log(ts / m.s)) < 0.003 ? 1 : k;
      m.s = Math.exp(Math.log(m.s) + (Math.log(ts) - Math.log(m.s)) * lk);
      if (this.peeking || m.s < 0.999) { m.cx += (tx - m.cx) * k; m.cy += (ty - m.cy) * k; }
      else { m.cx = tx; m.cy = ty; }
      if (!this.peeking && Math.abs(m.s - 1) < 0.002) { m.s = 1; m.cx = tx; m.cy = ty; }
    }
    m.render();
    this.draw();
    if (this.changed && now - (this.lastSave || 0) > 1000) { this.lastSave = now; this.changed = false; this.on.change?.(this.state()); }
    this.raf = requestAnimationFrame(this.frame);
  }

  draw() {
    const m = this.map, c = this.ctx, dpr = this.dpr, s = m.s;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, m.W, m.H);
    c.save();
    c.translate(m.W / 2 - m.cx * s, m.H / 2 - m.cy * s);
    c.scale(s, s);
    // outside the day's box: dimmed (no roads there count)
    c.beginPath();
    c.rect(m.cx - m.W / s, m.cy - m.H / s, 2 * m.W / s, 2 * m.H / s);
    c.rect(this.day.size[0], 0, -this.day.size[0], this.day.size[1]);
    c.fillStyle = 'rgba(20, 24, 34, 0.42)';
    c.fill('evenodd');
    if (this.debug || !m.ok) {
      // no map (no WebGL): draw the roads themselves; ?debug shows the collision shape over the map
      c.strokeStyle = m.ok ? 'rgba(0, 160, 255, 0.35)' : '#ffffff';
      c.lineCap = 'round';
      const S = this.roads.segs;
      for (let o = 0; o < S.length; o += 6) { c.lineWidth = S[o + 4] * 2; c.beginPath(); c.moveTo(S[o], S[o + 1]); c.lineTo(S[o + 2], S[o + 3]); c.stroke(); }
    }
    // the way you came
    const t = this.trail;
    if (t.length >= 4) {
      c.beginPath();
      c.moveTo(t[0], t[1]);
      for (let i = 2; i < t.length; i += 2) c.lineTo(t[i], t[i + 1]);
      c.lineTo(this.x, this.y);
      c.lineJoin = c.lineCap = 'round';
      c.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      c.lineWidth = 8 / Math.max(s, 0.2);
      c.stroke();
      c.strokeStyle = '#3b7cf0';
      c.lineWidth = 5 / Math.max(s, 0.2);
      c.stroke();
    }
    c.restore();

    const [ax, ay] = m.toScreen(this.x, this.y);
    this.car.style.transform = `translate(${ax}px, ${ay}px)`;
    if (!this.carBody.getAnimations?.().length) this.carBody.style.transform = `rotate(${this.heading * 180 / Math.PI + 90}deg)`;
    this.car.classList.toggle('small', s < 0.6);
    const [sx, sy] = m.toScreen(...this.day.start);
    this.pinStart.style.transform = `translate(${sx}px, ${sy}px)`;
    const [fx, fy] = m.toScreen(...this.day.end);
    this.pinFinish.style.transform = `translate(${fx}px, ${fy}px)`;

    // edge arrow toward the finish, while it is off screen
    const M = 34, top = 92, bottom = 96;
    const on = fx > M && fx < m.W - M && fy > top && fy < m.H - bottom;
    this.arrow.classList.toggle('hide', on || this.done);
    if (!on) {
      const cx = m.W / 2, cy = (top + m.H - bottom) / 2, dx = fx - cx, dy = fy - cy;
      const kx = dx ? (dx > 0 ? m.W - M - cx : M - cx) / dx : Infinity, ky = dy ? (dy > 0 ? m.H - bottom - cy : top - cy) / dy : Infinity;
      const k = Math.min(Math.abs(kx), Math.abs(ky));
      this.arrow.style.transform = `translate(${cx + dx * k}px, ${cy + dy * k}px)`;
      this.arrowHead.style.transform = `rotate(${Math.atan2(dy, dx) * 180 / Math.PI + 90}deg)`;
      const txt = fmtDist(this.toGo());
      if (txt !== this.lastDist) { this.lastDist = txt; this.arrowDist.textContent = txt; }
    }
  }

  /** Straight-line distance to the finish in metres. */
  toGo() {
    return Math.hypot(this.x - this.day.end[0], this.y - this.day.end[1]) * this.day.mpp;
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    const h = this.host;
    h.removeEventListener('pointerdown', this.onDown);
    h.removeEventListener('pointermove', this.onMove);
    h.removeEventListener('pointerup', this.onUp);
    h.removeEventListener('pointercancel', this.onUp);
    removeEventListener('keydown', this.onKey);
    removeEventListener('keyup', this.onKey);
    removeEventListener('resize', this.onResize);
    this.map.destroy();
    for (const n of [this.canvas, this.car, this.arrow, this.pinStart, this.pinFinish]) n.remove();
  }
}
