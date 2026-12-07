// @ts-check
/**
 * Custom WebGL layer that renders a gridded scalar field (GFS 2 m temperature).
 *
 * - Each hourly grid is uploaded once as a small RGBA8 texture (value packed in R).
 * - The fragment shader converts the Web Mercator position of every pixel back to
 *   lat/lon, samples the two bracketing time steps with hardware bilinear
 *   filtering, blends them by the fractional time, and looks the result up in a
 *   256-px colormap texture.
 * The result is a smooth field at any zoom and smooth motion between model hours,
 * for the cost of one quad per frame.
 */
import { TEMP_RANGE, TEMP_STOPS } from '../config.js';

const VERT = `
attribute vec2 a_pos;
uniform mat4 u_matrix;
varying vec2 v_merc;
void main() {
  v_merc = a_pos;
  gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
}`;

const FRAG = `
precision highp float;
varying vec2 v_merc;
uniform sampler2D u_t0;
uniform sampler2D u_t1;
uniform sampler2D u_cmap;
uniform float u_mix;
uniform float u_opacity;
uniform vec4 u_bounds;   // lon0, lat0, lon1, lat1 of grid-point centers
uniform vec2 u_size;     // nx, ny
const float PI = 3.141592653589793;
void main() {
  float lon = v_merc.x * 360.0 - 180.0;
  float n = PI * (1.0 - 2.0 * v_merc.y);
  float lat = degrees(atan(0.5 * (exp(n) - exp(-n))));
  float fx = (lon - u_bounds.x) / (u_bounds.z - u_bounds.x);
  float fy = (lat - u_bounds.y) / (u_bounds.w - u_bounds.y);
  if (fx < 0.0 || fx > 1.0 || fy < 0.0 || fy > 1.0) discard;
  vec2 uv = vec2((fx * (u_size.x - 1.0) + 0.5) / u_size.x, (fy * (u_size.y - 1.0) + 0.5) / u_size.y);
  float v = mix(texture2D(u_t0, uv).r, texture2D(u_t1, uv).r, u_mix);
  vec3 c = texture2D(u_cmap, vec2(v, 0.5)).rgb;
  float e = 0.035;
  float edge = smoothstep(0.0, e, fx) * smoothstep(0.0, e, 1.0 - fx) * smoothstep(0.0, e, fy) * smoothstep(0.0, e, 1.0 - fy);
  float a = u_opacity * edge;
  gl_FragColor = vec4(c * a, a);
}`;

/** Build a 256×1 RGBA colormap from the temperature stops. */
export function buildColormap() {
  const [vmin, vmax] = TEMP_RANGE;
  const out = new Uint8Array(256 * 4);
  const stops = TEMP_STOPS.map(([v, hex]) => [v, parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]);
  for (let i = 0; i < 256; i++) {
    const v = vmin + (i / 255) * (vmax - vmin);
    let k = 0;
    while (k < stops.length - 2 && v > stops[k + 1][0]) k++;
    const [v0, r0, g0, b0] = stops[k];
    const [v1, r1, g1, b1] = stops[k + 1];
    const t = Math.max(0, Math.min(1, (v - v0) / (v1 - v0)));
    out[i * 4] = r0 + (r1 - r0) * t;
    out[i * 4 + 1] = g0 + (g1 - g0) * t;
    out[i * 4 + 2] = b0 + (b1 - b0) * t;
    out[i * 4 + 3] = 255;
  }
  return out;
}

export class FieldLayer {
  /**
   * @param {import('../model.js').ModelGrid} grid
   * @param {{ opacity: number }} opts
   */
  constructor(grid, opts) {
    this.id = 'gfs-temperature';
    this.type = /** @type {'custom'} */ ('custom');
    this.renderingMode = /** @type {'2d'} */ ('2d');
    this.grid = grid;
    this.opacity = opts.opacity;
    this.visible = true;
    this.ti = 0; // fractional time index
    /** @type {WebGLTexture[]} */
    this.textures = [];
  }

  /** @param {maplibregl.Map} map @param {WebGLRenderingContext} gl */
  onAdd(map, gl) {
    this.map = map;
    const prog = gl.createProgram();
    if (!prog) throw new Error('WebGL program');
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const sh = /** @type {WebGLShader} */ (gl.createShader(/** @type {number} */ (type)));
      gl.shaderSource(sh, /** @type {string} */ (src));
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || 'shader');
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
    this.prog = prog;
    this.loc = {
      pos: gl.getAttribLocation(prog, 'a_pos'),
      matrix: gl.getUniformLocation(prog, 'u_matrix'),
      t0: gl.getUniformLocation(prog, 'u_t0'),
      t1: gl.getUniformLocation(prog, 'u_t1'),
      cmap: gl.getUniformLocation(prog, 'u_cmap'),
      mix: gl.getUniformLocation(prog, 'u_mix'),
      opacity: gl.getUniformLocation(prog, 'u_opacity'),
      bounds: gl.getUniformLocation(prog, 'u_bounds'),
      size: gl.getUniformLocation(prog, 'u_size'),
    };

    // Quad covering the grid extent, in Web Mercator [0..1] coordinates.
    const g = this.grid;
    const lon1 = g.lon0 + (g.nx - 1) * g.step;
    const lat1 = g.lat0 + (g.ny - 1) * g.step;
    const sw = maplibregl.MercatorCoordinate.fromLngLat([g.lon0, g.lat0]);
    const ne = maplibregl.MercatorCoordinate.fromLngLat([lon1, lat1]);
    this.bounds = [g.lon0, g.lat0, lon1, lat1];
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([sw.x, sw.y, ne.x, sw.y, sw.x, ne.y, ne.x, ne.y]), gl.STATIC_DRAW);

    // One data texture per model hour.
    const [vmin, vmax] = TEMP_RANGE;
    const n = g.nx * g.ny;
    this.textures = g.temp.map((field) => {
      const px = new Uint8Array(n * 4);
      for (let k = 0; k < n; k++) {
        const v = Number.isFinite(field[k]) ? field[k] : 0;
        px[k * 4] = Math.round(Math.max(0, Math.min(1, (v - vmin) / (vmax - vmin))) * 255);
        px[k * 4 + 3] = 255;
      }
      return this.makeTexture(gl, g.nx, g.ny, px, gl.LINEAR);
    });
    this.cmap = this.makeTexture(gl, 256, 1, buildColormap(), gl.LINEAR);
  }

  /**
   * @param {WebGLRenderingContext} gl @param {number} w @param {number} h
   * @param {Uint8Array} data @param {number} filter
   */
  makeTexture(gl, w, h, data, filter) {
    const tex = /** @type {WebGLTexture} */ (gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** @param {number} ti fractional model time index */
  setTime(ti) {
    this.ti = ti;
    this.map?.triggerRepaint();
  }

  /** @param {number} o */
  setOpacity(o) {
    this.opacity = o;
    this.map?.triggerRepaint();
  }

  /** @param {boolean} on */
  setVisible(on) {
    this.visible = on;
    this.map?.triggerRepaint();
  }

  /** @param {WebGLRenderingContext} gl @param {any} args */
  render(gl, args) {
    if (!this.visible || this.opacity <= 0 || !this.prog || !this.textures.length) return;
    // MapLibre v4 passes the matrix directly; v5 passes an options object.
    const matrix = args && args.defaultProjectionData ? args.defaultProjectionData.mainMatrix : args;
    const t0 = Math.floor(this.ti);
    const t1 = Math.min(this.textures.length - 1, t0 + 1);
    const loc = /** @type {any} */ (this.loc);

    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(loc.matrix, false, matrix);
    gl.uniform1f(loc.mix, this.ti - t0);
    gl.uniform1f(loc.opacity, this.opacity);
    gl.uniform4fv(loc.bounds, /** @type {number[]} */ (this.bounds));
    gl.uniform2f(loc.size, this.grid.nx, this.grid.ny);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[t0]);
    gl.uniform1i(loc.t0, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[t1]);
    gl.uniform1i(loc.t1, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.cmap);
    gl.uniform1i(loc.cmap, 2);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(loc.pos);
    gl.vertexAttribPointer(loc.pos, 2, gl.FLOAT, false, 0, 0);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** @param {maplibregl.Map} _map @param {WebGLRenderingContext} gl */
  onRemove(_map, gl) {
    this.textures.forEach((t) => gl.deleteTexture(t));
    if (this.cmap) gl.deleteTexture(this.cmap);
    if (this.buffer) gl.deleteBuffer(this.buffer);
    if (this.prog) gl.deleteProgram(this.prog);
  }
}
