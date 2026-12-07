#!/usr/bin/env python3
"""
grib_to_texture.py — turn a GRIB2 / netCDF model field into web-ready assets.

Produces, for every time step of one variable:
  * a packed 8-bit PNG "data texture" (value in the red channel) + a JSON index,
    the exact format consumed by the WebGL FieldLayer in this demo;
  * optionally a Cloud-Optimized GeoTIFF in EPSG:3857 (for QGIS, a tile server,
    or titiler on AWS).

Typical production use: run on EC2 / Lambda when a new GFS cycle lands in S3,
write the outputs back to S3, and point the front end at them.

Examples
--------
  # GFS GRIB2 (needs cfgrib + eccodes)
  python grib_to_texture.py gfs.t12z.pgrb2.0p25.f000-048.grib2 --var t2m \
      --bbox -129 21 -63 51 --step 0.25 --out out/ --cog

  # netCDF (any CF-compliant file)
  python grib_to_texture.py tmp2m.nc --var tmp2m --out out/

Requirements: xarray, numpy, pillow  (+ cfgrib for GRIB2, rasterio for --cog)
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import xarray as xr
from PIL import Image

KELVIN = 273.15


def open_any(path: Path) -> xr.Dataset:
    """Open GRIB2 with cfgrib, everything else with the default netCDF engine."""
    if path.suffix.lower() in {".grib", ".grib2", ".grb", ".grb2"}:
        return xr.open_dataset(path, engine="cfgrib", backend_kwargs={"indexpath": ""})
    return xr.open_dataset(path)


def normalise_coords(da: xr.DataArray) -> xr.DataArray:
    """Rename to lat/lon, convert 0..360 longitudes to -180..180, sort ascending."""
    ren = {}
    for c in da.coords:
        lc = c.lower()
        if lc in {"latitude", "lat", "y"}:
            ren[c] = "lat"
        elif lc in {"longitude", "lon", "x"}:
            ren[c] = "lon"
    da = da.rename(ren)
    if float(da.lon.max()) > 180:
        da = da.assign_coords(lon=((da.lon + 180) % 360) - 180)
    return da.sortby("lon").sortby("lat")


def time_axis(da: xr.DataArray) -> tuple[str | None, list[str]]:
    """Return the time-like dimension (valid_time / step / time) and ISO labels."""
    for dim in ("step", "valid_time", "time"):
        if dim in da.dims:
            if dim == "step" and "valid_time" in da.coords:
                vals = da["valid_time"].values
            else:
                vals = da[dim].values
            labels = [np.datetime_as_string(np.asarray(v, dtype="datetime64[s]"), unit="s") + "Z" for v in np.atleast_1d(vals)]
            return dim, labels
    return None, ["static"]


def pack(field: np.ndarray, vmin: float, vmax: float) -> np.ndarray:
    """Scale to 0..255 (red channel); alpha marks valid cells."""
    valid = np.isfinite(field)
    scaled = np.clip((np.nan_to_num(field, nan=vmin) - vmin) / (vmax - vmin), 0, 1)
    rgba = np.zeros(field.shape + (4,), dtype=np.uint8)
    rgba[..., 0] = np.round(scaled * 255).astype(np.uint8)
    rgba[..., 3] = np.where(valid, 255, 0)
    return rgba


def write_cog(field: np.ndarray, lons: np.ndarray, lats: np.ndarray, dst: Path) -> None:
    """Reproject one lat/lon field to Web Mercator and save it as a COG."""
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, calculate_default_transform, reproject

    res = float(lons[1] - lons[0])
    src_transform = from_origin(lons[0] - res / 2, lats[-1] + res / 2, res, res)
    src = np.flipud(field).astype("float32")  # north-up
    dst_crs = "EPSG:3857"
    h, w = src.shape
    bounds = (lons[0] - res / 2, lats[0] - res / 2, lons[-1] + res / 2, lats[-1] + res / 2)
    transform, width, height = calculate_default_transform("EPSG:4326", dst_crs, w, h, *bounds)
    out = np.full((height, width), np.nan, dtype="float32")
    reproject(src, out, src_transform=src_transform, src_crs="EPSG:4326",
              dst_transform=transform, dst_crs=dst_crs, resampling=Resampling.bilinear)
    profile = dict(driver="COG", width=width, height=height, count=1, dtype="float32",
                   crs=dst_crs, transform=transform, nodata=np.nan, compress="DEFLATE")
    with rasterio.open(dst, "w", **profile) as ds:
        ds.write(out, 1)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src", type=Path)
    ap.add_argument("--var", required=True, help="variable name in the file, e.g. t2m")
    ap.add_argument("--bbox", type=float, nargs=4, default=[-129, 21, -63, 51], metavar=("W", "S", "E", "N"))
    ap.add_argument("--step", type=float, default=0.5, help="output grid spacing in degrees")
    ap.add_argument("--range", type=float, nargs=2, default=[-45, 45], metavar=("VMIN", "VMAX"),
                    help="value range packed into 8 bits (after unit conversion)")
    ap.add_argument("--kelvin-to-celsius", action="store_true", help="convert K to °C (auto if values look like K)")
    ap.add_argument("--out", type=Path, default=Path("out"))
    ap.add_argument("--cog", action="store_true", help="also write one COG per time step (needs rasterio)")
    args = ap.parse_args()

    ds = open_any(args.src)
    da = normalise_coords(ds[args.var])
    w, s, e, n = args.bbox
    lons = np.round(np.arange(w, e + 1e-9, args.step), 6)
    lats = np.round(np.arange(s, n + 1e-9, args.step), 6)
    da = da.interp(lon=lons, lat=lats)  # bilinear regrid onto the web grid

    if args.kelvin_to_celsius or float(da.mean()) > 150:
        da = da - KELVIN

    dim, labels = time_axis(da)
    args.out.mkdir(parents=True, exist_ok=True)
    frames = []
    for k, label in enumerate(labels):
        field = (da.isel({dim: k}) if dim else da).values.astype("float32")  # (lat, lon), south row first
        name = f"{args.var}_{k:03d}.png"
        Image.fromarray(pack(field, *args.range), "RGBA").save(args.out / name, optimize=True)
        if args.cog:
            write_cog(field, lons, lats, args.out / f"{args.var}_{k:03d}.tif")
        frames.append({"time": label, "texture": name})

    index = {
        "variable": args.var,
        "units": "degC" if args.var.lower().startswith(("t", "tmp")) else str(da.attrs.get("units", "")),
        "nx": len(lons), "ny": len(lats),
        "lon0": float(lons[0]), "lat0": float(lats[0]), "step": args.step,
        "range": args.range,
        "rowOrder": "south-to-north",
        "frames": frames,
    }
    (args.out / f"{args.var}_index.json").write_text(json.dumps(index, indent=2))
    print(f"{len(frames)} frame(s), grid {len(lons)}x{len(lats)} -> {args.out}")


if __name__ == "__main__":
    main()
