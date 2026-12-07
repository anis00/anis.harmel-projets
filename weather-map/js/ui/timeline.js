// @ts-check
/**
 * Timeline: one slider across observed frames (radar/satellite) and model
 * forecast hours, with play/pause, stepping, speed and keyboard control.
 */
import { clock, relative, zone } from '../format.js';

/**
 * @typedef {Object} Step
 * @property {number} time   epoch ms
 * @property {'obs'|'fc'} kind
 * @property {number} [obsIndex]
 */

export class Timeline {
  /**
   * @param {Object} opts
   * @param {Step[]} opts.steps
   * @param {number} opts.now
   * @param {(step: Step, index: number, user: boolean) => void} opts.onChange
   */
  constructor(opts) {
    this.steps = opts.steps;
    this.now = opts.now;
    this.onChange = opts.onChange;
    this.index = 0;
    this.playing = false;
    /** True once the user has used the timeline: autoplay then stays off. */
    this.touched = false;
    this.speed = 1;
    /** @type {number|undefined} */
    this.timer = undefined;

    this.range = /** @type {HTMLInputElement} */ (document.getElementById('tl-range'));
    this.playBtn = /** @type {HTMLButtonElement} */ (document.getElementById('tl-play'));
    this.clockEl = /** @type {HTMLElement} */ (document.getElementById('tl-clock'));
    this.kindEl = /** @type {HTMLElement} */ (document.getElementById('tl-kind'));
    this.kindText = /** @type {HTMLElement} */ (document.getElementById('tl-kind-text'));
    this.announcer = /** @type {HTMLElement} */ (document.getElementById('announcer'));

    this.range.max = String(this.steps.length - 1);
    this.renderTrack();

    this.range.addEventListener('input', () => { this.pause(); this.go(Number(this.range.value), true); });
    this.playBtn.addEventListener('click', () => { this.touched = true; this.playing ? this.pause() : this.play(); });
    document.getElementById('tl-prev')?.addEventListener('click', () => { this.pause(); this.go(this.index - 1, true); });
    document.getElementById('tl-next')?.addEventListener('click', () => { this.pause(); this.go(this.index + 1, true); });
    document.getElementById('tl-speed')?.addEventListener('change', (e) => {
      this.speed = Number(/** @type {HTMLSelectElement} */ (e.target).value);
      if (this.playing) { this.pause(false); this.play(); }
    });

    window.addEventListener('keydown', (e) => {
      const tag = /** @type {HTMLElement} */ (e.target).tagName;
      if (tag === 'SELECT' || (tag === 'INPUT' && e.target !== this.range) || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') { e.preventDefault(); this.touched = true; this.playing ? this.pause() : this.play(); }
      else if (e.key === 'ArrowRight' && e.target !== this.range) { e.preventDefault(); this.pause(); this.go(this.index + 1, true); }
      else if (e.key === 'ArrowLeft' && e.target !== this.range) { e.preventDefault(); this.pause(); this.go(this.index - 1, true); }
      else if (e.key === 'Home' && e.target !== this.range) { this.pause(); this.go(0, true); }
      else if (e.key === 'End' && e.target !== this.range) { this.pause(); this.go(this.steps.length - 1, true); }
    });
  }

  /** Index of the latest observed frame ("now"). */
  get nowIndex() {
    let k = 0;
    this.steps.forEach((s, i) => { if (s.kind === 'obs') k = i; });
    return k;
  }

  renderTrack() {
    const n = this.steps.length;
    const nObs = this.steps.filter((s) => s.kind === 'obs').length;
    const pct = (/** @type {number} */ i) => (n > 1 ? (i / (n - 1)) * 100 : 0);
    const nowPct = pct(this.nowIndex);

    const seg = /** @type {HTMLElement} */ (document.getElementById('tl-segments'));
    const obsHours = Math.round((this.steps[nObs - 1].time - this.steps[0].time) / 3600000);
    const fcHours = Math.round((this.steps[n - 1].time - this.steps[nObs - 1].time) / 3600000);
    seg.innerHTML =
      `<div class="seg obs" style="width:${nowPct}%"><span>Observed · ${obsHours} h</span></div>` +
      `<div class="seg fc" style="width:${100 - nowPct}%"><span>GFS forecast · ${fcHours} h</span></div>`;

    // Preload indicator: one cell per observed frame.
    const pre = /** @type {HTMLElement} */ (document.getElementById('tl-preload'));
    pre.innerHTML = `<div style="display:flex;gap:1px;width:${nowPct}%">${'<i></i>'.repeat(nObs)}</div>`;

    // Labels: -2 h, Now, then every 12 h.
    const labels = /** @type {HTMLElement} */ (document.getElementById('tl-labels'));
    const parts = [`<span style="left:0%;transform:none">−${obsHours} h</span>`, `<span class="now" style="left:${nowPct}%">Now</span>`];
    const t0 = this.steps[this.nowIndex].time;
    this.steps.forEach((s, i) => {
      if (s.kind !== 'fc') return;
      const h = Math.round((s.time - t0) / 3600000);
      if (h > 0 && h % 12 === 0) parts.push(`<span style="left:${pct(i)}%">+${h} h</span>`);
    });
    labels.innerHTML = parts.join('');
  }

  /** @param {number} loaded @param {number} total */
  setPreload(loaded, total) {
    const cells = document.querySelectorAll('#tl-preload i');
    cells.forEach((c, i) => c.classList.toggle('ok', i < Math.round((loaded / total) * cells.length)));
  }

  /** @param {number} i @param {boolean} [user] */
  go(i, user = false) {
    const n = this.steps.length;
    this.index = ((i % n) + n) % n;
    this.range.value = String(this.index);
    const step = this.steps[this.index];
    const label = clock(step.time);
    this.clockEl.textContent = label;
    const isFc = step.kind === 'fc';
    this.kindEl.classList.toggle('fc', isFc);
    this.kindText.textContent = `${isFc ? 'GFS forecast' : 'Observed'} · ${relative(step.time, this.now)} · ${zone(step.time)}`;
    this.range.setAttribute('aria-valuetext', `${label}, ${this.kindText.textContent}`);
    if (user) this.announcer.textContent = `${label}. ${this.kindText.textContent}`;
    this.onChange(step, this.index, user);
  }

  play() {
    if (this.playing) return;
    this.playing = true;
    this.playBtn.classList.remove('paused');
    this.playBtn.setAttribute('aria-label', 'Pause animation');
    const tick = () => {
      // Hold a little longer on "now" and at the end of the loop.
      const hold = this.index === this.nowIndex || this.index === this.steps.length - 1 ? 1400 : 0;
      const base = this.steps[this.index].kind === 'obs' ? 420 : 300;
      this.timer = window.setTimeout(() => {
        this.go(this.index + 1);
        if (this.playing) tick();
      }, (base + hold) / this.speed);
    };
    tick();
  }

  /** @param {boolean} [user] */
  pause(user = true) {
    if (user) this.touched = true;
    this.playing = false;
    window.clearTimeout(this.timer);
    this.playBtn.classList.add('paused');
    this.playBtn.setAttribute('aria-label', 'Play animation');
  }
}
