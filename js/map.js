// The map under the race: OpenFreeMap's vector street map (free, no key, no view limits), drawn by MapLibre GL
// (vendor/maplibre-gl.js, loaded by the page). All its own interaction is off: the game moves the camera itself.
//
// The camera is a point in the day's local coordinates (web-mercator pixels at zoom 16, 256-px tiles, relative to
// the day's box) plus a scale (1 = zoom 16). In MapLibre's 512-px zoom that is zoom 15 + log2(scale). No pitch or
// rotation, so toScreen() is plain arithmetic and always agrees with the map.
//
// Without WebGL (or if MapLibre fails to load) `ok` is false and the race draws the road outlines itself.

const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const WORLD = 256 * 2 ** 16;

export class MapView {
  /** el: the element to fill; day: the day file ({ origin, size, start }). */
  constructor(el, day) {
    this.el = el;
    this.day = day;
    this.cx = day.start[0];
    this.cy = day.start[1];
    this.s = 1;
    this.last = '';
    this.box = document.createElement('div');
    this.box.className = 'map-gl';
    el.prepend(this.box);
    this.W = 360; this.H = 640;
    this.resize();
    this.ok = false;
    try {
      if (!window.maplibregl) throw new Error('no MapLibre');
      this.gl = new window.maplibregl.Map({
        container: this.box, style: STYLE, interactive: false, attributionControl: false,
        center: this.lngLat(this.cx, this.cy), zoom: 15, fadeDuration: 0, pixelRatio: Math.min(2, devicePixelRatio || 1),
        maxTileCacheZoomLevels: 3, renderWorldCopies: false,
      });
      this.ok = true;
      this.gl.on('load', () => { this.loaded = true; el.classList.add('map-ready'); });
      this.gl.on('error', () => { /* a tile failed: MapLibre retries; nothing to do */ });
    } catch {
      this.ok = false;
      el.classList.add('map-ready', 'no-gl');
    }
  }

  lngLat(x, y) {
    const wx = this.day.origin[0] + x, wy = this.day.origin[1] + y;
    const lng = (wx / WORLD) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / WORLD))) * 180) / Math.PI;
    return [lng, lat];
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    if (!r.width || !r.height) { this.hidden = true; return; } // hidden (display: none): keep the last size
    this.hidden = false;
    this.W = r.width;
    this.H = r.height;
    this.last = '';
    this.gl?.resize();
  }

  /** Screen position (CSS px within the element) of a local point. */
  toScreen(x, y) {
    return [this.W / 2 + (x - this.cx) * this.s, this.H / 2 + (y - this.cy) * this.s];
  }

  /** A scale that fits a local box (with padding in screen px) on screen. */
  fitScale(x0, y0, x1, y1, pad = 48) {
    return Math.min((this.W - 2 * pad) / Math.max(1, x1 - x0), (this.H - 2 * pad) / Math.max(1, y1 - y0));
  }

  render() {
    if (!this.gl || this.hidden || !(this.s > 0)) return;
    const key = `${this.cx.toFixed(2)},${this.cy.toFixed(2)},${this.s.toFixed(4)}`;
    if (key === this.last) return;
    this.last = key;
    this.gl.jumpTo({ center: this.lngLat(this.cx, this.cy), zoom: 15 + Math.log2(this.s) });
  }

  destroy() {
    try { this.gl?.remove(); } catch { /* already gone */ }
    this.box.remove();
  }
}
