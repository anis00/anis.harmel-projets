// @ts-check
/**
 * Wind particles on a Canvas 2D overlay.
 *
 * Particles live in screen space. Each frame, a particle's screen position is
 * converted to lon/lat (exact for a north-up Web Mercator view), the u/v wind is
 * sampled from the model grid (bilinear in space, linear in time), and the
 * particle moves along it. Trails come from fading the previous frame instead of
 * clearing it. Strokes are batched by speed class: a handful of draw calls per frame.
 */
import { sample } from '../model.js';

const SPEED_CLASSES = [
  { max: 4, color: 'rgba(255,255,255,0.32)' },
  { max: 8, color: 'rgba(255,255,255,0.55)' },
  { max: 13, color: 'rgba(255,255,255,0.8)' },
  { max: 19, color: 'rgba(253,230,138,0.92)' },
  { max: Infinity, color: 'rgba(251,146,60,0.95)' },
];

export class WindParticles {
  /**
   * @param {maplibregl.Map} map
   * @param {HTMLCanvasElement} canvas
   * @param {import('../model.js').ModelGrid} grid
   */
  constructor(map, canvas, grid) {
    this.map = map;
    this.canvas = canvas;
    this.ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    this.grid = grid;
    this.ti = 0;
    this.visible = true;
    this.moving = false;
    this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    /** @type {{x:number,y:number,age:number,max:number}[]} */
    this.particles = [];
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.lastFrame = 0;

    this.resize();
    window.addEventListener('resize', () => this.resize());
    map.on('movestart', () => { this.moving = true; this.clear(); });
    map.on('moveend', () => { this.moving = false; this.updateView(); this.seed(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.clear(); });
    this.updateView();
    this.seed();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  resize() {
    const r = this.map.getContainer().getBoundingClientRect();
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.canvas.style.width = `${r.width}px`;
    this.canvas.style.height = `${r.height}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.updateView();
    this.seed();
  }

  /** Cache the linear screen → Mercator mapping for the current view. */
  updateView() {
    const b = this.map.getBounds();
    const merc = (/** @type {number} */ lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
    this.view = { west: b.getWest(), east: b.getEast(), yN: merc(b.getNorth()), yS: merc(b.getSouth()) };
  }

  /** @param {number} x @param {number} y @returns {[number, number]} */
  toLngLat(x, y) {
    const v = /** @type {any} */ (this.view);
    const lng = v.west + (x / /** @type {number} */ (this.w)) * (v.east - v.west);
    const my = v.yN + (y / /** @type {number} */ (this.h)) * (v.yS - v.yN);
    const lat = (2 * Math.atan(Math.exp(my)) - Math.PI / 2) * (180 / Math.PI);
    return [lng, lat];
  }

  seed() {
    const area = /** @type {number} */ (this.w) * /** @type {number} */ (this.h);
    const count = Math.round(Math.min(this.reduced ? 900 : 3200, area / (this.reduced ? 1400 : 420)));
    this.particles = Array.from({ length: count }, () => this.spawn({ x: 0, y: 0, age: 0, max: 0 }, true));
  }

  /** @param {{x:number,y:number,age:number,max:number}} p @param {boolean} [randomAge] */
  spawn(p, randomAge = false) {
    p.x = Math.random() * /** @type {number} */ (this.w);
    p.y = Math.random() * /** @type {number} */ (this.h);
    p.max = 50 + Math.random() * 70;
    p.age = randomAge ? Math.random() * p.max : 0;
    return p;
  }

  clear() {
    this.ctx.clearRect(0, 0, /** @type {number} */ (this.w), /** @type {number} */ (this.h));
  }

  /** @param {number} ti */
  setTime(ti) { this.ti = ti; }

  /** @param {boolean} on */
  setVisible(on) {
    this.visible = on;
    if (!on) this.clear();
  }

  /** @param {number} now */
  loop(now) {
    requestAnimationFrame(this.loop);
    if (!this.visible || this.moving || document.hidden) return;
    const dt = this.lastFrame ? Math.min(3, (now - this.lastFrame) / 16.67) : 1;
    this.lastFrame = now;
    this.step(dt);
  }

  /** @param {number} dt frame-time factor (1 = 60 fps) */
  step(dt) {
    const ctx = this.ctx;
    const g = this.grid;
    const w = /** @type {number} */ (this.w);
    const h = /** @type {number} */ (this.h);

    // Fade previous frame -> trails.
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgba(0,0,0,0.9)';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';

    // Screen speed: ~0.2 px per frame per m/s, a little faster when zoomed in.
    const k = 0.18 * dt * Math.min(1.8, Math.max(0.8, this.map.getZoom() / 4.5));
    /** @type {number[][]} */
    const buckets = SPEED_CLASSES.map(() => []);

    for (const p of this.particles) {
      p.age += dt;
      const [lng, lat] = this.toLngLat(p.x, p.y);
      const u = sample(g, g.u, lng, lat, this.ti);
      const v = sample(g, g.v, lng, lat, this.ti);
      if (!Number.isFinite(u) || !Number.isFinite(v) || p.age > p.max) {
        this.spawn(p);
        continue;
      }
      const nx = p.x + u * k;
      const ny = p.y - v * k;
      if (nx < 0 || ny < 0 || nx > w || ny > h) {
        this.spawn(p);
        continue;
      }
      const spd = Math.hypot(u, v);
      let c = 0;
      while (spd > SPEED_CLASSES[c].max) c++;
      buckets[c].push(p.x, p.y, nx, ny);
      p.x = nx;
      p.y = ny;
    }

    ctx.lineWidth = 1.15;
    ctx.lineCap = 'round';
    buckets.forEach((seg, c) => {
      if (!seg.length) return;
      ctx.strokeStyle = SPEED_CLASSES[c].color;
      ctx.beginPath();
      for (let i = 0; i < seg.length; i += 4) {
        ctx.moveTo(seg[i], seg[i + 1]);
        ctx.lineTo(seg[i + 2], seg[i + 3]);
      }
      ctx.stroke();
    });
  }
}

/** Speed-class thresholds (m/s) for the legend. */
export const WIND_CLASS_LIMITS = SPEED_CLASSES.slice(0, -1).map((c) => c.max);
