// @ts-check
/**
 * Central configuration: data sources, grid, regions and color scales.
 * Everything a maintainer is likely to tune lives here.
 */

export const BASEMAP_STYLE = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

/** Bounding box of the CONUS weather data [west, south, east, north]. */
export const CONUS_BOUNDS = /** @type {[number, number, number, number]} */ ([-127, 21, -64, 51]);

export const RADAR = {
  /** Number of observed frames and spacing (minutes). 13 × 10 min = 2 h loop. */
  frames: 13,
  stepMin: 10,
  /** Latency applied to "now" before picking the newest composite (minutes). */
  latencyMin: 10,
  /** Timestamped tiles are immutable, so the long-cache endpoint (/c/) is used. */
  url: (/** @type {string} */ stamp) =>
    `https://mesonet.agron.iastate.edu/c/tile.py/1.0.0/ridge::USCOMP-N0Q-${stamp}/{z}/{x}/{y}.png`,
  maxzoom: 9,
  attribution: 'Radar: <a href="https://mesonet.agron.iastate.edu/" target="_blank" rel="noopener">IEM</a> / NOAA NEXRAD',
};

export const SATELLITE = {
  /** GIBS publishes GOES-East full disk roughly 40 min after scan time. */
  latencyMin: 45,
  stepMin: 10,
  url: (/** @type {string} */ iso) =>
    'https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0' +
    '&LAYERS=GOES-East_ABI_Band13_Clean_Infrared&STYLES=&FORMAT=image/png&TRANSPARENT=true&CRS=EPSG:3857' +
    `&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}&TIME=${iso}`,
  maxzoom: 7,
  attribution: 'Satellite: <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noopener">NASA GIBS</a> / NOAA GOES-East',
};

/** Regular lat/lon grid requested from the GFS model (grid-point centers). */
export const MODEL_GRID = {
  lon0: -128, lon1: -64, lat0: 21, lat1: 55, step: 2, // 33 × 18 = 594 points
  pastHours: 2,
  forecastHours: 48,
  cacheMinutes: 60,
  endpoint: 'https://api.open-meteo.com/v1/gfs',
  attribution: 'Model: NOAA GFS via <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>',
};

/** Temperature range packed into 8-bit textures (°C). */
export const TEMP_RANGE = /** @type {[number, number]} */ ([-45, 45]);

/** Temperature colormap stops (°C → color). */
export const TEMP_STOPS = /** @type {[number, string][]} */ ([
  [-45, '#f0e6ff'],
  [-35, '#b48ee8'],
  [-25, '#6a4fc9'],
  [-17, '#3a5bd6'],
  [-10, '#2f8ee0'],
  [-4, '#36bfe0'],
  [0, '#69dcd2'],
  [5, '#7fd99a'],
  [10, '#b4e06a'],
  [15, '#ede45a'],
  [20, '#f8bf44'],
  [25, '#f58b3b'],
  [30, '#e5533a'],
  [35, '#bf2a46'],
  [45, '#6e0f3a'],
]);

/** Regional zoom presets [west, south, east, north]. */
export const REGIONS = /** @type {Record<string, [number, number, number, number]>} */ ({
  conus: [-125, 24, -66.5, 49.5],
  midwest: [-104.5, 40.5, -86, 49.6],
  northeast: [-82, 38.5, -66.5, 47.6],
  southeast: [-92, 24.3, -75, 36.8],
  plains: [-106.5, 25.8, -90, 37.5],
  west: [-125, 31.5, -108, 49.2],
});

/** Default probe location: Fargo, ND. */
export const DEFAULT_PROBE = { name: 'Fargo, ND', lng: -96.79, lat: 46.88 };
