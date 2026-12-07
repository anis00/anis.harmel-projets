// @ts-check
/**
 * Animated raster frames (radar, satellite).
 *
 * Every frame is added up-front as its own raster layer with opacity 0, so the
 * browser fetches and caches all tiles once. Animation then only changes
 * `raster-opacity` (GPU work, no network), with a short cross-fade.
 */

/**
 * @typedef {Object} Frame
 * @property {number} time   epoch ms (valid time)
 * @property {string} tiles  tile URL template
 */

export class RasterFrames {
  /**
   * @param {maplibregl.Map} map
   * @param {Object} opts
   * @param {string} opts.id                prefix for source / layer ids
   * @param {Frame[]} opts.frames
   * @param {number} opts.opacity           0..1
   * @param {number} opts.maxzoom
   * @param {[number, number, number, number]} opts.bounds
   * @param {string} opts.attribution
   * @param {string|undefined} opts.beforeId
   * @param {Partial<Record<string, any>>} [opts.paint]
   * @param {(loaded: number, total: number) => void} [opts.onProgress]
   */
  constructor(map, opts) {
    this.map = map;
    this.id = opts.id;
    this.frames = opts.frames;
    this.opacity = opts.opacity;
    this.visible = true;
    this.current = -1;
    this.loaded = new Set();
    this.onProgress = opts.onProgress;

    opts.frames.forEach((f, i) => {
      const sid = this.sourceId(i);
      /** @type {any} */
      const source = { type: 'raster', tiles: [f.tiles], tileSize: 256, maxzoom: opts.maxzoom, bounds: opts.bounds };
      if (i === 0) source.attribution = opts.attribution;
      map.addSource(sid, source);
      map.addLayer(
        {
          id: sid,
          type: 'raster',
          source: sid,
          paint: {
            'raster-opacity': 0,
            'raster-opacity-transition': { duration: 220, delay: 0 },
            'raster-fade-duration': 0,
            'raster-resampling': 'linear',
            ...(opts.paint || {}),
          },
        },
        opts.beforeId,
      );
    });

    this._onData = (/** @type {any} */ e) => {
      if (!e.sourceId || !e.sourceId.startsWith(this.id + '-')) return;
      this.checkLoaded();
    };
    map.on('sourcedata', this._onData);
    map.on('idle', () => this.checkLoaded());
  }

  /** @param {number} i */
  sourceId(i) {
    return `${this.id}-${i}`;
  }

  checkLoaded() {
    let changed = false;
    this.frames.forEach((_, i) => {
      const sid = this.sourceId(i);
      if (!this.loaded.has(i) && this.map.getSource(sid) && this.map.isSourceLoaded(sid)) {
        this.loaded.add(i);
        changed = true;
      }
    });
    if (changed && this.onProgress) this.onProgress(this.loaded.size, this.frames.length);
  }

  /** Show frame i (or -1 for none). @param {number} i */
  show(i) {
    if (i === this.current) return;
    const prev = this.current;
    this.current = i;
    if (prev >= 0) this.map.setPaintProperty(this.sourceId(prev), 'raster-opacity', 0);
    if (i >= 0 && this.visible) this.map.setPaintProperty(this.sourceId(i), 'raster-opacity', this.opacity);
  }

  /**
   * Hidden layers get `visibility: none`, so a switched-off product costs no
   * network at all; switching it on starts the preload.
   * @param {boolean} on
   */
  setVisible(on) {
    this.visible = on;
    this.frames.forEach((_, i) => this.map.setLayoutProperty(this.sourceId(i), 'visibility', on ? 'visible' : 'none'));
    if (this.current >= 0) this.map.setPaintProperty(this.sourceId(this.current), 'raster-opacity', on ? this.opacity : 0);
  }

  /** @param {number} o 0..1 */
  setOpacity(o) {
    this.opacity = o;
    if (this.current >= 0 && this.visible) this.map.setPaintProperty(this.sourceId(this.current), 'raster-opacity', o);
  }
}
