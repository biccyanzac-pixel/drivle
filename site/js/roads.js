// The day's road outlines as a collision shape. Coordinates are map pixels at zoom 16 relative to the day's box
// (the same pixels the map tiles are drawn in). A point is "on the road" if it is within a road's half-width of the
// road's centre line. Pure: no DOM, so it can be tested in node.

// Half-widths in zoom-16 pixels, by class (0 motorway, 1 trunk, 2 primary, 3 secondary, 4 tertiary, 5 link,
// 6 residential/unclassified, 7 service): about how wide each class is drawn on the map tiles, plus a little grace.
export const HALF = [9, 8.5, 8, 7.5, 7, 6, 6, 4.5];
const CELL = 32;

export class Roads {
  constructor(day) {
    this.w = day.size[0];
    this.h = day.size[1];
    this.cols = Math.ceil(this.w / CELL) + 1;
    this.rows = Math.ceil(this.h / CELL) + 1;
    this.grid = new Map();
    const segs = [];
    for (const r of day.roads) {
      const cls = r[0], hw = HALF[cls] ?? 5;
      let x = 0, y = 0, px = null, py = null;
      for (let i = 1; i < r.length; i += 2) {
        x += r[i]; y += r[i + 1];
        if (px !== null) segs.push(px, py, x, y, hw, cls);
        px = x; py = y;
      }
    }
    this.segs = new Float32Array(segs);
    const n = segs.length / 6;
    for (let s = 0; s < n; s++) {
      const o = s * 6, hw = this.segs[o + 4] + 1;
      const x0 = Math.min(this.segs[o], this.segs[o + 2]) - hw, x1 = Math.max(this.segs[o], this.segs[o + 2]) + hw;
      const y0 = Math.min(this.segs[o + 1], this.segs[o + 3]) - hw, y1 = Math.max(this.segs[o + 1], this.segs[o + 3]) + hw;
      for (let cx = Math.max(0, Math.floor(x0 / CELL)); cx <= Math.min(this.cols - 1, Math.floor(x1 / CELL)); cx++) {
        for (let cy = Math.max(0, Math.floor(y0 / CELL)); cy <= Math.min(this.rows - 1, Math.floor(y1 / CELL)); cy++) {
          const k = cy * this.cols + cx;
          let list = this.grid.get(k);
          if (!list) this.grid.set(k, (list = []));
          list.push(s);
        }
      }
    }
    this.count = n;
  }

  inBox(x, y) {
    return x >= 0 && y >= 0 && x <= this.w && y <= this.h;
  }

  /**
   * The road nearest a point: { gap, tx, ty, cx, cy } where gap = distance outside the road's edge (<= 0 means on the
   * road), (tx, ty) the road's direction there and (cx, cy) the nearest point on its centre line. null if no road
   * is near.
   */
  nearest(x, y) {
    if (!this.inBox(x, y)) return null;
    const list = this.grid.get(Math.floor(y / CELL) * this.cols + Math.floor(x / CELL));
    if (!list) return null;
    const S = this.segs;
    let best = null, bg = Infinity;
    for (const s of list) {
      const o = s * 6;
      const ax = S[o], ay = S[o + 1], bx = S[o + 2], by = S[o + 3];
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      let t = L2 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const cx = ax + dx * t, cy = ay + dy * t;
      const gap = Math.hypot(x - cx, y - cy) - S[o + 4];
      if (gap < bg) {
        bg = gap;
        const L = Math.sqrt(L2) || 1;
        best = { gap, tx: dx / L, ty: dy / L, cx, cy };
      }
    }
    return best;
  }

  onRoad(x, y) {
    const n = this.nearest(x, y);
    return !!n && n.gap <= 0;
  }

  /**
   * Move from (x, y) by (dx, dy), in small steps so a fast fling can't jump a gap. A step that would leave the road
   * may slide along it instead, if it points mostly along the road (within about 40 degrees). Otherwise the move stops
   * at the last point on the road and `crashed` is true.
   * Returns { x, y, crashed, moved }.
   */
  move(x, y, dx, dy) {
    const dist = Math.hypot(dx, dy);
    if (!dist) return { x, y, crashed: false, moved: 0 };
    const steps = Math.ceil(dist / 2);
    const sx = dx / steps, sy = dy / steps, sl = dist / steps;
    let moved = 0;
    for (let i = 0; i < steps; i++) {
      let nx = x + sx, ny = y + sy;
      if (!this.onRoad(nx, ny)) {
        const near = this.nearest(nx, ny) || this.nearest(x, y);
        let ok = false;
        if (near) {
          const along = sx * near.tx + sy * near.ty;
          if (Math.abs(along) >= 0.76 * sl) {
            // slide: the part of the step along the road, nudged a little toward its centre line
            nx = x + near.tx * along;
            ny = y + near.ty * along;
            const pull = this.nearest(nx, ny);
            if (pull) { nx += (pull.cx - nx) * 0.15; ny += (pull.cy - ny) * 0.15; }
            ok = this.onRoad(nx, ny);
          }
        }
        if (!ok) return { x, y, crashed: true, moved };
      }
      moved += Math.hypot(nx - x, ny - y);
      x = nx; y = ny;
    }
    return { x, y, crashed: false, moved };
  }
}
