// @ts-check
/**
 * GFS model grid: download, cache, and sample in space and time.
 *
 * The grid is a regular lat/lon lattice of point forecasts. Values are kept in
 * flat Float32Arrays, one per hourly time step, row-major from south-west:
 *   index = j * nx + i   (j = latitude row, i = longitude column)
 */
import { MODEL_GRID } from './config.js';

/**
 * @typedef {Object} ModelGrid
 * @property {number} nx
 * @property {number} ny
 * @property {number} lon0
 * @property {number} lat0
 * @property {number} step
 * @property {number[]} times  epoch ms, hourly
 * @property {Float32Array[]} temp  °C
 * @property {Float32Array[]} u     m/s, eastward
 * @property {Float32Array[]} v     m/s, northward
 * @property {number} fetchedAt
 */

const CACHE_KEY = 'wx-demo:gfs-grid:v3';

/** @returns {Promise<ModelGrid>} */
export async function loadModelGrid() {
  const cached = readCache();
  if (cached) return cached;

  const { lon0, lon1, lat0, lat1, step } = MODEL_GRID;
  const lats = [];
  const lons = [];
  for (let la = lat0; la <= lat1 + 1e-9; la += step) {
    for (let lo = lon0; lo <= lon1 + 1e-9; lo += step) {
      lats.push(la);
      lons.push(lo);
    }
  }
  const nx = Math.round((lon1 - lon0) / step) + 1;
  const ny = Math.round((lat1 - lat0) / step) + 1;

  const params = new URLSearchParams({
    latitude: lats.join(','),
    longitude: lons.join(','),
    hourly: 'temperature_2m,wind_speed_10m,wind_direction_10m',
    past_hours: String(MODEL_GRID.pastHours),
    forecast_hours: String(MODEL_GRID.forecastHours),
    wind_speed_unit: 'ms',
    timeformat: 'unixtime',
    timezone: 'GMT',
  });
  const res = await fetch(`${MODEL_GRID.endpoint}?${params}`);
  if (!res.ok) throw new Error(`GFS request failed (${res.status})`);
  /** @type {any[]} */
  const points = await res.json();
  if (!Array.isArray(points) || points.length !== nx * ny) throw new Error('Unexpected GFS response');

  const times = points[0].hourly.time.map((/** @type {number} */ s) => s * 1000);
  const nt = times.length;
  const n = nx * ny;
  const temp = Array.from({ length: nt }, () => new Float32Array(n));
  const u = Array.from({ length: nt }, () => new Float32Array(n));
  const v = Array.from({ length: nt }, () => new Float32Array(n));
  const D2R = Math.PI / 180;

  points.forEach((p, k) => {
    const h = p.hourly;
    for (let t = 0; t < nt; t++) {
      temp[t][k] = h.temperature_2m[t] ?? NaN;
      const spd = h.wind_speed_10m[t] ?? 0;
      const dir = (h.wind_direction_10m[t] ?? 0) * D2R; // direction wind comes FROM
      u[t][k] = -spd * Math.sin(dir);
      v[t][k] = -spd * Math.cos(dir);
    }
  });

  /** @type {ModelGrid} */
  const grid = { nx, ny, lon0, lat0, step, times, temp, u, v, fetchedAt: Date.now() };
  writeCache(grid);
  return grid;
}

/**
 * Bilinear sample of one field at (lng, lat) for a fractional time index.
 * Returns NaN outside the grid.
 * @param {ModelGrid} g
 * @param {Float32Array[]} field
 * @param {number} lng
 * @param {number} lat
 * @param {number} ti fractional time index
 */
export function sample(g, field, lng, lat, ti) {
  const fx = (lng - g.lon0) / g.step;
  const fy = (lat - g.lat0) / g.step;
  if (fx < 0 || fy < 0 || fx > g.nx - 1 || fy > g.ny - 1) return NaN;
  const t0 = Math.max(0, Math.min(field.length - 1, Math.floor(ti)));
  const t1 = Math.min(field.length - 1, t0 + 1);
  const wt = Math.max(0, Math.min(1, ti - t0));
  const a = bilinear(field[t0], g.nx, fx, fy);
  if (wt === 0 || t0 === t1) return a;
  return a + (bilinear(field[t1], g.nx, fx, fy) - a) * wt;
}

/** @param {Float32Array} f @param {number} nx @param {number} fx @param {number} fy */
function bilinear(f, nx, fx, fy) {
  const i = Math.min(Math.floor(fx), nx - 2);
  const j = Math.floor(fy);
  const di = fx - i;
  const dj = fy - j;
  const r0 = j * nx + i;
  const r1 = r0 + nx;
  const a = f[r0] + (f[r0 + 1] - f[r0]) * di;
  const b = (f[r1] ?? f[r0]) + ((f[r1 + 1] ?? f[r0 + 1]) - (f[r1] ?? f[r0])) * di;
  return a + (b - a) * dj;
}

/** Fractional time index for an epoch-ms time. @param {ModelGrid} g @param {number} t */
export function timeIndex(g, t) {
  const t0 = g.times[0];
  const dt = g.times[1] - g.times[0];
  return Math.max(0, Math.min(g.times.length - 1, (t - t0) / dt));
}

// ---------------------------------------------------------------------------
// localStorage cache (1 h): avoids re-downloading the grid on every reload.

/** @returns {ModelGrid|null} */
function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (Date.now() - o.fetchedAt > MODEL_GRID.cacheMinutes * 60000) return null;
    const toF = (/** @type {number[][]} */ arr) => arr.map((a) => Float32Array.from(a));
    return { ...o, temp: toF(o.temp), u: toF(o.u), v: toF(o.v) };
  } catch {
    return null;
  }
}

/** @param {ModelGrid} g */
function writeCache(g) {
  try {
    const round = (/** @type {Float32Array[]} */ arr) => arr.map((a) => Array.from(a, (x) => Math.round(x * 10) / 10));
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...g, temp: round(g.temp), u: round(g.u), v: round(g.v) }));
  } catch {
    /* storage full or unavailable: no cache, no problem */
  }
}
