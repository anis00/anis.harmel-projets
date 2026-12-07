// @ts-check
/** Formatting helpers: units, times, compass directions. */

/** @typedef {'imperial'|'metric'} Units */

export const units = {
  /** @type {Units} */
  current: 'imperial',
};

/** @param {number} c */
export const temp = (c) =>
  units.current === 'imperial' ? `${Math.round(c * 9 / 5 + 32)}°F` : `${Math.round(c)}°C`;

/** @param {number} c */
export const tempValue = (c) => (units.current === 'imperial' ? c * 9 / 5 + 32 : c);

/** @param {number} ms meters per second */
export const speed = (ms) =>
  units.current === 'imperial' ? `${Math.round(ms * 2.23694)} mph` : `${ms.toFixed(1)} m/s`;

/** @param {number} ms */
export const speedValue = (ms) => (units.current === 'imperial' ? ms * 2.23694 : ms);

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
/** @param {number} deg meteorological direction (wind coming FROM) */
export const compass = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

const clockFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const zoneFmt = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' });
const shortFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric' });

/** @param {number} t epoch ms */
export const clock = (t) => clockFmt.format(t);
/** Short time-zone name, e.g. "CST". @param {number} t epoch ms */
export const zone = (t) => zoneFmt.formatToParts(t).find((p) => p.type === 'timeZoneName')?.value ?? '';
/** @param {number} t epoch ms */
export const shortTime = (t) => shortFmt.format(t);
/** @param {number} t epoch ms */
export const dayHour = (t) => dayFmt.format(t);

/** @param {number} t epoch ms */
export const utcStamp = (t) => {
  const d = new Date(t);
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
};

/** @param {number} t epoch ms */
export const isoMinute = (t) => new Date(t).toISOString().slice(0, 16) + ':00Z';

/** @param {number} lat @param {number} lng */
export const coords = (lat, lng) =>
  `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} · ${Math.abs(lng).toFixed(2)}°${lng >= 0 ? 'E' : 'W'}`;

/** Relative label, e.g. "20 min ago" / "+12 h". @param {number} t @param {number} now */
export const relative = (t, now) => {
  const min = Math.round((t - now) / 60000);
  if (Math.abs(min) < 60) return min <= 0 ? `${-min} min ago` : `in ${min} min`;
  const h = Math.round(min / 60);
  return h < 0 ? `${-h} h ago` : `+${h} h`;
};

/** Signed offset from now, e.g. "−20 min", "+12 h". @param {number} t @param {number} now */
export const offset = (t, now) => {
  const min = Math.round((t - now) / 60000);
  const sign = min < 0 ? '−' : '+';
  return Math.abs(min) < 60 ? `${sign}${Math.abs(min)} min` : `${sign}${Math.round(Math.abs(min) / 60)} h`;
};
