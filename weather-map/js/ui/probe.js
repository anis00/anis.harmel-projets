// @ts-check
/**
 * Point probe: click anywhere to get the model time series at that point
 * (48 h temperature and wind), with a cursor synced to the timeline.
 */
import { sample, timeIndex } from '../model.js';
import * as fmt from '../format.js';

export class Probe {
  /**
   * @param {maplibregl.Map} map
   * @param {{ name: string, lng: number, lat: number }} start
   */
  constructor(map, start) {
    this.map = map;
    /** @type {import('../model.js').ModelGrid|null} */
    this.grid = null;
    this.point = start;
    this.time = Date.now();
    this.now = Date.now();
    this.el = /** @type {HTMLElement} */ (document.getElementById('probe'));
    this.chart = /** @type {SVGSVGElement} */ (/** @type {unknown} */ (document.getElementById('probe-chart')));

    const dot = document.createElement('div');
    dot.className = 'probe-marker';
    this.marker = new maplibregl.Marker({ element: dot }).setLngLat([start.lng, start.lat]).addTo(map);

    map.on('click', (e) => {
      this.set({ name: 'Selected point', lng: e.lngLat.lng, lat: e.lngLat.lat });
    });

    const collapse = /** @type {HTMLButtonElement} */ (document.getElementById('probe-collapse'));
    collapse.addEventListener('click', () => {
      const c = this.el.classList.toggle('collapsed');
      collapse.setAttribute('aria-expanded', String(!c));
      // Small screens: one panel at a time.
      if (!c && window.matchMedia('(max-width: 600px)').matches) {
        document.getElementById('layers-toggle')?.setAttribute('aria-expanded', 'false');
        const body = document.getElementById('layers-body');
        if (body) body.hidden = true;
      }
    });
    if (window.matchMedia('(max-width: 600px)').matches) {
      this.el.classList.add('collapsed');
      collapse.setAttribute('aria-expanded', 'false');
    }
  }

  /** @param {import('../model.js').ModelGrid} grid @param {number} now */
  setGrid(grid, now) {
    this.grid = grid;
    this.now = now;
    this.update();
  }

  /** @param {{ name: string, lng: number, lat: number }} p */
  set(p) {
    this.point = p;
    this.marker.setLngLat([p.lng, p.lat]);
    if (this.el.classList.contains('collapsed') && !window.matchMedia('(max-width: 600px)').matches) {
      this.el.classList.remove('collapsed');
    }
    this.update();
  }

  /** @param {number} t epoch ms */
  setTime(t) {
    this.time = t;
    this.updateNow();
    this.drawCursor();
  }

  update() {
    const p = this.point;
    /** @type {HTMLElement} */ (document.getElementById('probe-place')).textContent = p.name;
    /** @type {HTMLElement} */ (document.getElementById('probe-coords')).textContent = fmt.coords(p.lat, p.lng);
    this.updateNow();
    this.drawChart();
  }

  updateNow() {
    const g = this.grid;
    const tEl = /** @type {HTMLElement} */ (document.getElementById('probe-temp'));
    const sEl = /** @type {HTMLElement} */ (document.getElementById('probe-windspd'));
    const dEl = /** @type {HTMLElement} */ (document.getElementById('probe-winddir'));
    const arrow = /** @type {HTMLElement} */ (/** @type {unknown} */ (document.getElementById('probe-arrow')));
    if (!g) return;
    const ti = timeIndex(g, this.time);
    const { lng, lat } = this.point;
    const t = sample(g, g.temp, lng, lat, ti);
    const u = sample(g, g.u, lng, lat, ti);
    const v = sample(g, g.v, lng, lat, ti);
    if (!Number.isFinite(t)) {
      tEl.textContent = '—';
      sEl.textContent = 'Outside model area';
      dEl.textContent = '';
      return;
    }
    const spd = Math.hypot(u, v);
    const from = (Math.atan2(-u, -v) * 180) / Math.PI;
    tEl.textContent = fmt.temp(t);
    sEl.textContent = fmt.speed(spd);
    dEl.textContent = `from ${fmt.compass(from)}`;
    arrow.style.transform = `rotate(${from + 180}deg)`;
  }

  drawChart() {
    const g = this.grid;
    const svg = this.chart;
    if (!g) return;
    const { lng, lat } = this.point;
    const n = g.times.length;
    const temps = g.times.map((_, i) => fmt.tempValue(sample(g, g.temp, lng, lat, i)));
    const winds = g.times.map((_, i) => fmt.speedValue(Math.hypot(sample(g, g.u, lng, lat, i), sample(g, g.v, lng, lat, i))));
    if (!temps.every(Number.isFinite)) {
      svg.innerHTML = '<text x="160" y="64" text-anchor="middle" fill="#8ea0b8" font-size="12">No model data here</text>';
      return;
    }
    const W = 320, H = 120, top = 8, bottom = 18;
    const tmin = Math.floor(Math.min(...temps) - 2), tmax = Math.ceil(Math.max(...temps) + 2);
    const wmax = Math.max(5, ...winds) * 1.15;
    const x = (/** @type {number} */ i) => (i / (n - 1)) * W;
    const yt = (/** @type {number} */ v) => top + (1 - (v - tmin) / (tmax - tmin)) * (H - top - bottom);
    const yw = (/** @type {number} */ v) => top + (1 - v / wmax) * (H - top - bottom);
    const path = (/** @type {number[]} */ arr, /** @type {(v:number)=>number} */ y) => arr.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const tPath = path(temps, yt);
    const nowX = x(timeIndex(g, this.now));

    // Day separators at local midnight.
    let grid = '';
    let labels = '';
    g.times.forEach((t, i) => {
      const d = new Date(t);
      if (d.getHours() === 0 && i > 0) {
        grid += `<line x1="${x(i)}" x2="${x(i)}" y1="${top}" y2="${H - bottom}"/>`;
        labels += `<text x="${x(i) + 3}" y="${H - 5}" fill="#8ea0b8" font-size="9.5" font-family="JetBrains Mono, monospace">${d.toLocaleDateString(undefined, { weekday: 'short' })}</text>`;
      }
    });
    const unitT = fmt.units.current === 'imperial' ? '°F' : '°C';
    svg.innerHTML = `
      <defs><linearGradient id="tgrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fb923c" stop-opacity=".35"/><stop offset="1" stop-color="#fb923c" stop-opacity="0"/></linearGradient></defs>
      <g class="grid">${grid}<line x1="0" x2="${W}" y1="${H - bottom}" y2="${H - bottom}"/></g>
      <path class="t-area" d="${tPath}L${W},${H - bottom}L0,${H - bottom}Z"/>
      <path class="w-line" d="${path(winds, yw)}"/>
      <path class="t-line" d="${tPath}"/>
      <line class="now" x1="${nowX}" x2="${nowX}" y1="${top}" y2="${H - bottom}"/>
      <line class="cursor" id="probe-cursor" x1="0" x2="0" y1="${top - 4}" y2="${H - bottom}"/>
      <text x="2" y="${top + 9}" fill="#fb923c" font-size="9.5" font-family="JetBrains Mono, monospace">${Math.round(Math.max(...temps))}${unitT}</text>
      <text x="2" y="${H - bottom - 3}" fill="#fb923c" font-size="9.5" font-family="JetBrains Mono, monospace">${Math.round(Math.min(...temps))}${unitT}</text>
      ${labels}`;
    this.drawCursor();
  }

  drawCursor() {
    const g = this.grid;
    const c = this.chart.querySelector('#probe-cursor');
    if (!g || !c) return;
    const xPos = (timeIndex(g, this.time) / (g.times.length - 1)) * 320;
    c.setAttribute('x1', String(xPos));
    c.setAttribute('x2', String(xPos));
  }
}
