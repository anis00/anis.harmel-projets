// @ts-check
/**
 * Live Weather Map — entry point.
 * Wires the map, data layers, timeline and UI panels together.
 */
import { BASEMAP_STYLE, CONUS_BOUNDS, RADAR, SATELLITE, MODEL_GRID, REGIONS, DEFAULT_PROBE, TEMP_RANGE } from './config.js';
import * as fmt from './format.js';
import { loadModelGrid, sample, timeIndex } from './model.js';
import { RasterFrames } from './layers/rasterFrames.js';
import { FieldLayer, buildColormap } from './layers/fieldGL.js';
import { WindParticles, WIND_CLASS_LIMITS } from './layers/windParticles.js';
import { Timeline } from './ui/timeline.js';
import { Probe } from './ui/probe.js';

const MIN = 60000;
const HOUR = 60 * MIN;
const $ = (/** @type {string} */ sel) => /** @type {HTMLElement} */ (document.querySelector(sel));

// ---------------------------------------------------------------------------
// Time axis: observed frames (radar every 10 min, last 2 h) + forecast hours.

const now = Date.now();
const radarLatest = Math.floor((now - RADAR.latencyMin * MIN) / (5 * MIN)) * 5 * MIN;
const obsTimes = Array.from({ length: RADAR.frames }, (_, k) => radarLatest - (RADAR.frames - 1 - k) * RADAR.stepMin * MIN);

const satLatest = Math.floor((now - SATELLITE.latencyMin * MIN) / (SATELLITE.stepMin * MIN)) * SATELLITE.stepMin * MIN;
const satTimeFor = (/** @type {number} */ t) => Math.min(Math.floor(t / (10 * MIN)) * 10 * MIN, satLatest);
const satTimes = [...new Set(obsTimes.map(satTimeFor))];
const satIndexFor = obsTimes.map((t) => satTimes.indexOf(satTimeFor(t)));

const hour0 = Math.floor(now / HOUR) * HOUR;
const fcTimes = [];
for (let h = -MODEL_GRID.pastHours; h < MODEL_GRID.forecastHours; h++) {
  const t = hour0 + h * HOUR;
  if (t > radarLatest) fcTimes.push(t);
}

/** @type {import('./ui/timeline.js').Step[]} */
const steps = [
  ...obsTimes.map((time, obsIndex) => ({ time, kind: /** @type {'obs'} */ ('obs'), obsIndex })),
  ...fcTimes.map((time) => ({ time, kind: /** @type {'fc'} */ ('fc') })),
];

// ---------------------------------------------------------------------------
// Map

// Radar frames are many small PNG tiles; allow more of them in flight (HTTP/2).
/** @type {any} */ (maplibregl).setMaxParallelImageRequests?.(32);

const map = new maplibregl.Map({
  container: 'map',
  style: BASEMAP_STYLE,
  bounds: REGIONS.midwest,
  fitBoundsOptions: { padding: paddingForViewport() },
  minZoom: 2.5,
  maxZoom: 10,
  dragRotate: false,
  pitchWithRotate: false,
  touchPitch: false,
  attributionControl: false,
  fadeDuration: 0,
});
map.touchZoomRotate.disableRotation();
map.keyboard.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

/** @type {RasterFrames} */ let radar;
/** @type {RasterFrames} */ let satellite;
/** @type {FieldLayer|null} */ let field = null;
/** @type {WindParticles|null} */ let wind = null;
/** @type {import('./model.js').ModelGrid|null} */ let grid = null;
let currentTime = obsTimes[obsTimes.length - 1];
let displayTi = 0; // fractional model time index currently rendered (tweened)
let tweenRaf = 0;

const probe = new Probe(map, DEFAULT_PROBE);

const timeline = new Timeline({ steps, now, onChange: onTimeChange });

map.on('load', () => {
  const beforeId = firstOverlayLayer();
  satellite = new RasterFrames(map, {
    id: 'sat',
    frames: satTimes.map((t) => ({ time: t, tiles: SATELLITE.url(fmt.isoMinute(t)) })),
    opacity: 0.6,
    maxzoom: SATELLITE.maxzoom,
    bounds: [-140, 10, -50, 60],
    attribution: SATELLITE.attribution,
    beforeId,
    paint: { 'raster-contrast': 0.15 },
  });
  radar = new RasterFrames(map, {
    id: 'radar',
    frames: obsTimes.map((t) => ({ time: t, tiles: RADAR.url(fmt.utcStamp(t)) })),
    opacity: 0.85,
    maxzoom: RADAR.maxzoom,
    bounds: CONUS_BOUNDS,
    attribution: RADAR.attribution,
    beforeId,
    onProgress: (n, total) => {
      timeline.setPreload(n, total);
      $('#hud-frames').textContent = `frames ${n}/${total}`;
    },
  });
  $('#hud-frames').textContent = `frames 0/${obsTimes.length}`;
  satellite.setVisible(false);
  syncLayerControls();

  timeline.go(timeline.nowIndex);
  // Let the first frames arrive, then start the loop.
  setTimeout(() => { if (!timeline.touched) timeline.play(); }, 2200);

  loadModel();
});

async function loadModel() {
  $('#hud-model').textContent = 'model loading…';
  try {
    grid = await loadModelGrid();
    field = new FieldLayer(grid, { opacity: layerOpacity('temperature') });
    map.addLayer(/** @type {any} */ (field), radar.sourceId(0));
    wind = new WindParticles(map, /** @type {HTMLCanvasElement} */ ($('#wind-canvas')), grid);
    probe.setGrid(grid, now);
    syncLayerControls();
    displayTi = timeIndex(grid, currentTime);
    applyModelTime(displayTi);
    $('#hud-model').textContent = `GFS ${grid.nx}×${grid.ny}×${grid.times.length}`;
  } catch (err) {
    console.error(err);
    $('#hud-model').textContent = 'model unavailable';
    toast('Model data is unavailable right now. Radar and satellite are still live.');
    document.querySelectorAll('[data-layer="temperature"] input, [data-layer="wind"] input').forEach((el) => /** @type {HTMLInputElement} */ (el).setAttribute('disabled', ''));
  }
}

// ---------------------------------------------------------------------------
// Time changes

/** @param {import('./ui/timeline.js').Step} step */
function onTimeChange(step) {
  currentTime = step.time;
  const isObs = step.kind === 'obs';
  if (radar) radar.show(isObs ? /** @type {number} */ (step.obsIndex) : -1);
  if (satellite) satellite.show(isObs ? satIndexFor[/** @type {number} */ (step.obsIndex)] : -1);

  // Layer valid times
  const rv = $('[data-valid="radar"]');
  const sv = $('[data-valid="satellite"]');
  rv.textContent = isObs ? fmt.shortTime(step.time) : 'obs. only';
  if (isObs) {
    const st = satTimes[satIndexFor[/** @type {number} */ (step.obsIndex)]];
    sv.textContent = fmt.shortTime(st);
    sv.classList.toggle('stale', step.time - st > 20 * MIN);
    sv.title = step.time - st > 20 * MIN ? 'Latest image published by NASA GIBS (about 40 min behind real time)' : '';
  } else {
    sv.textContent = 'obs. only';
    sv.classList.remove('stale');
  }
  $('[data-valid="model"]').textContent = fmt.offset(step.time, now);
  $('[data-valid="wind"]').textContent = $('[data-valid="model"]').textContent;

  probe.setTime(step.time);
  if (grid) tweenModelTime(timeIndex(grid, step.time));
}

/** Smoothly move the rendered model time to the target (shader interpolates between hours). @param {number} target */
function tweenModelTime(target) {
  cancelAnimationFrame(tweenRaf);
  const from = displayTi;
  const start = performance.now();
  const dur = Math.abs(target - from) > 3 ? 0 : 280;
  const frame = (/** @type {number} */ t) => {
    const k = dur ? Math.min(1, (t - start) / dur) : 1;
    displayTi = from + (target - from) * (1 - Math.pow(1 - k, 3));
    applyModelTime(displayTi);
    if (k < 1) tweenRaf = requestAnimationFrame(frame);
  };
  tweenRaf = requestAnimationFrame(frame);
}

/** @param {number} ti */
function applyModelTime(ti) {
  field?.setTime(ti);
  wind?.setTime(ti);
}

// ---------------------------------------------------------------------------
// Layers panel

const layerKeys = ['radar', 'satellite', 'temperature', 'wind'];

/** @param {string} key */
function layerOpacity(key) {
  const r = /** @type {HTMLInputElement|null} */ (document.querySelector(`[data-layer="${key}"] .opacity`));
  return r ? Number(r.value) / 100 : 1;
}

function syncLayerControls() {
  layerKeys.forEach((key) => {
    const box = /** @type {HTMLInputElement} */ (document.querySelector(`[data-layer="${key}"] input[type=checkbox]`));
    setLayerVisible(key, box.checked);
  });
}

/** @param {string} key @param {boolean} on */
function setLayerVisible(key, on) {
  document.querySelector(`[data-layer="${key}"]`)?.classList.toggle('off', !on);
  if (key === 'radar') radar?.setVisible(on);
  if (key === 'satellite') satellite?.setVisible(on);
  if (key === 'temperature') field?.setVisible(on);
  if (key === 'wind') wind?.setVisible(on);
}

layerKeys.forEach((key, i) => {
  const root = /** @type {HTMLElement} */ (document.querySelector(`[data-layer="${key}"]`));
  const box = /** @type {HTMLInputElement} */ (root.querySelector('input[type=checkbox]'));
  box.addEventListener('change', () => setLayerVisible(key, box.checked));
  const op = /** @type {HTMLInputElement|null} */ (root.querySelector('.opacity'));
  op?.addEventListener('input', () => {
    const o = Number(op.value) / 100;
    if (key === 'radar') radar?.setOpacity(o);
    if (key === 'satellite') satellite?.setOpacity(o);
    if (key === 'temperature') field?.setOpacity(o);
  });
  window.addEventListener('keydown', (e) => {
    const tag = /** @type {HTMLElement} */ (e.target).tagName;
    if (tag === 'INPUT' && /** @type {HTMLInputElement} */ (e.target).type !== 'range' && /** @type {HTMLInputElement} */ (e.target).type !== 'checkbox') return;
    if (e.key === String(i + 1) && !box.disabled) {
      box.checked = !box.checked;
      setLayerVisible(key, box.checked);
    }
  });
});

const layersToggle = $('#layers-toggle');
layersToggle.addEventListener('click', () => {
  const open = layersToggle.getAttribute('aria-expanded') !== 'true';
  layersToggle.setAttribute('aria-expanded', String(open));
  $('#layers-body').hidden = !open;
  // Small screens: one panel at a time.
  if (open && window.matchMedia('(max-width: 600px)').matches) {
    $('#probe').classList.add('collapsed');
    $('#probe-collapse').setAttribute('aria-expanded', 'false');
  }
});
if (window.matchMedia('(max-width: 600px)').matches) {
  layersToggle.setAttribute('aria-expanded', 'false');
  $('#layers-body').hidden = true;
}

// Legends
function renderLegends() {
  const cmap = buildColormap();
  const [vmin, vmax] = TEMP_RANGE;
  const stops = [];
  for (let i = 0; i <= 16; i++) {
    const k = Math.round((i / 16) * 255);
    stops.push(`rgb(${cmap[k * 4]},${cmap[k * 4 + 1]},${cmap[k * 4 + 2]}) ${(i / 16) * 100}%`);
  }
  $('#temp-bar').style.background = `linear-gradient(90deg, ${stops.join(',')})`;
  const imperial = fmt.units.current === 'imperial';
  const ticksC = imperial ? [-40, 0, 32, 70, 100].map((f) => ((f - 32) * 5) / 9) : [-40, -20, 0, 20, 40];
  $('#temp-ticks').style.position = 'relative';
  $('#temp-ticks').style.height = '13px';
  $('#temp-ticks').innerHTML = ticksC
    .map((c) => {
      const pct = ((c - vmin) / (vmax - vmin)) * 100;
      return `<span style="position:absolute;left:${pct}%;transform:translateX(-50%)">${Math.round(fmt.tempValue(c))}°</span>`;
    })
    .join('');
  $('#wind-ticks').innerHTML = ['0', ...WIND_CLASS_LIMITS.map((v) => String(Math.round(fmt.speedValue(v)))), imperial ? 'mph' : 'm/s']
    .map((s) => `<span>${s}</span>`)
    .join('');
}
renderLegends();

// ---------------------------------------------------------------------------
// Regions, units, about

document.querySelectorAll('[data-region]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = /** @type {HTMLElement} */ (btn).dataset.region || 'conus';
    document.querySelectorAll('[data-region]').forEach((b) => b.classList.toggle('active', b === btn));
    map.fitBounds(REGIONS[key], { padding: paddingForViewport(), duration: 1200, essential: true });
  });
});

document.querySelectorAll('[data-units]').forEach((btn) => {
  btn.addEventListener('click', () => {
    fmt.units.current = /** @type {any} */ (/** @type {HTMLElement} */ (btn).dataset.units);
    document.querySelectorAll('[data-units]').forEach((b) => {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-pressed', String(b === btn));
    });
    renderLegends();
    probe.update();
  });
});

const about = /** @type {HTMLDialogElement} */ ($('#about'));
$('#about-btn').addEventListener('click', () => about.showModal());
about.addEventListener('click', (e) => { if (e.target === about) about.close(); });

// ---------------------------------------------------------------------------
// Cursor readout (desktop)

const readout = $('#readout');
let readoutRaf = 0;
map.on('mousemove', (e) => {
  if (!grid) return;
  cancelAnimationFrame(readoutRaf);
  readoutRaf = requestAnimationFrame(() => {
    const g = /** @type {import('./model.js').ModelGrid} */ (grid);
    const { lng, lat } = e.lngLat;
    const t = sample(g, g.temp, lng, lat, displayTi);
    if (!Number.isFinite(t)) { readout.classList.remove('show'); return; }
    const u = sample(g, g.u, lng, lat, displayTi);
    const v = sample(g, g.v, lng, lat, displayTi);
    const dir = fmt.compass((Math.atan2(-u, -v) * 180) / Math.PI);
    readout.textContent = `${fmt.temp(t)} · ${fmt.speed(Math.hypot(u, v))} ${dir}`;
    readout.style.left = `${e.point.x}px`;
    readout.style.top = `${e.point.y}px`;
    readout.classList.add('show');
  });
});
map.getCanvas().addEventListener('mouseleave', () => readout.classList.remove('show'));
map.on('movestart', () => readout.classList.remove('show'));

// ---------------------------------------------------------------------------
// HUD: frame rate

{
  let frames = 0;
  let last = performance.now();
  const tick = (/** @type {number} */ t) => {
    frames++;
    if (t - last > 1000) {
      $('#hud-fps').textContent = `${Math.round((frames * 1000) / (t - last))} fps`;
      frames = 0;
      last = t;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Helpers

/** First basemap layer that weather overlays must stay under (boundaries, labels). */
function firstOverlayLayer() {
  const layers = map.getStyle().layers || [];
  const hit = layers.find((l) => l.type === 'symbol' || /boundary|admin/.test(l.id));
  return hit ? hit.id : undefined;
}

function paddingForViewport() {
  const w = window.innerWidth;
  if (w < 600) return { top: 120, bottom: 150, left: 20, right: 20 };
  if (w < 900) return { top: 130, bottom: 150, left: 260, right: 30 };
  return { top: 80, bottom: 110, left: 300, right: 350 };
}

/** @param {string} msg */
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 6000);
}

// Expose for debugging in the console.
Object.assign(window, { wxDemo: { map, timeline, probe, get grid() { return grid; }, get wind() { return wind; }, get field() { return field; } } });
