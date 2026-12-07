# Live Weather Map — interactive geospatial demo

**Live:** https://anis00.github.io/anis.harmel-projets/weather-map/

A fast, single-page weather map built with MapLibre GL JS: radar, satellite and model data on one timeline.

| Layer | Source | How it is rendered |
|---|---|---|
| Radar | NOAA NEXRAD composite reflectivity, 10-min frames, last 2 h (IEM tiles) | All frames preloaded as hidden raster layers, cross-faded by opacity |
| Satellite | GOES-East ABI band 13 clean IR (NASA GIBS WMS) | Same frame technique, loaded only when switched on |
| Temperature | NOAA GFS 2 m, hourly, +48 h, 2° grid (Open-Meteo) | **Custom WebGL layer**: data textures, GPU interpolation in space and time, colormap texture |
| Wind | NOAA GFS 10 m u/v | **Canvas 2D particles** advected through the interpolated field |

Features: timestep animation with observed and forecast segments, layer toggles and opacity, legends, regional zoom presets, click-to-probe 48 h point forecast, cursor readout, °F/°C switch, keyboard control, responsive layout, `prefers-reduced-motion` support.

## Code layout

```
index.html            markup and UI shell
css/app.css           styles (responsive, accessible focus states)
js/config.js          data sources, grid, regions, color scales
js/model.js           GFS grid download, 1 h cache, bilinear/temporal sampling
js/layers/
  rasterFrames.js     animated raster frames (radar, satellite)
  fieldGL.js          WebGL scalar-field layer (temperature)
  windParticles.js    Canvas wind particles
js/ui/
  timeline.js         slider, playback, keyboard
  probe.js            point forecast panel and chart
pipeline/
  grib_to_texture.py  GRIB2/netCDF -> data textures (+ optional COG in EPSG:3857)
```

No build step: native ES modules, JSDoc types with `// @ts-check`, so the files type-check with TypeScript and drop into a React or Next.js component unchanged.

## Performance notes

- Raster frames are requested once and kept on the GPU; playback only changes `raster-opacity`.
- Timestamped radar tiles are immutable, so they come from the long-cache endpoint.
- Switched-off layers use `visibility: none`: no requests at all.
- The temperature field is one quad per frame; the 50 model hours are 50 tiny textures.
- The model grid is cached in `localStorage` for 1 h.

## Production pipeline

In production the model data would come from the raw files rather than a public API:

```
GFS / HRRR GRIB2 on S3  ->  xarray + cfgrib / GDAL (crop, regrid, pack)  ->  PNG data textures + COGs on S3  ->  this front end
```

`pipeline/grib_to_texture.py` shows that step (tested on netCDF; GRIB2 needs `cfgrib`).

---
Demo by Anis Harmel, GIS engineer — [portfolio](https://anis00.github.io/anis.harmel-projets/)
