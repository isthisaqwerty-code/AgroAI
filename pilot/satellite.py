"""Sentinel-2 L2A zonal statistics from Earth Search cloud-optimized GeoTIFFs."""
from datetime import date, timedelta
from math import ceil
from statistics import median
from urllib.parse import urlparse

import httpx
import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.features import geometry_mask
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject
from shapely.geometry import box, mapping, shape
from shapely.ops import transform

CATALOG = "https://earth-search.aws.element84.com/v1/search"
BANDS = ("red", "nir", "swir16", "scl")
COG_HOSTS = {"sentinel-cogs.s3.us-west-2.amazonaws.com", "sentinel-cogs.s3.amazonaws.com"}
MIN_PIXELS = 8
MIN_COVERAGE = 0.6


def project(geometry):
    if not isinstance(geometry, dict) or geometry.get("type") != "Polygon":
        raise ValueError("polygon")
    rings = geometry.get("coordinates")
    if not isinstance(rings, list) or not rings or sum(map(len, rings)) > 1500:
        raise ValueError("polygon")
    field = shape(geometry)
    if field.is_empty or not field.is_valid or field.has_z:
        raise ValueError("polygon")
    west, south, east, north = field.bounds
    if not (-180 <= west < east <= 180 and -70 <= south < north <= 75):
        raise ValueError("coordinates")
    zone = min(60, int((field.centroid.x + 180) // 6) + 1)
    epsg = (32600 if field.centroid.y >= 0 else 32700) + zone
    forward = Transformer.from_crs(4326, epsg, always_xy=True).transform
    reverse = Transformer.from_crs(epsg, 4326, always_xy=True).transform
    projected = transform(forward, field)
    widths = (projected.bounds[2] - projected.bounds[0], projected.bounds[3] - projected.bounds[1])
    if projected.area < 1600 or projected.area > 10_000_000 or max(widths) > 4500:
        raise ValueError("size")
    return field, projected, epsg, reverse


def catalog(bounds, days):
    today = date.today()
    extent = box(*bounds)
    by_date = {}
    candidates = []
    requested_from = today - timedelta(days=days)
    end = today + timedelta(days=1)
    with httpx.Client(timeout=18) as client:
        while end > requested_from:
            start = max(requested_from, end - timedelta(days=120))
            response = client.get(CATALOG, params={
                "collections": "sentinel-2-l2a", "bbox": ",".join(map(str, bounds)),
                "datetime": f"{start}T00:00:00Z/{end}T00:00:00Z",
                "sortby": "-properties.datetime", "limit": 100,
            })
            response.raise_for_status()
            candidates.extend(response.json()["features"])
            end = start
    for item in candidates:
        properties = item["properties"]
        if properties.get("eo:cloud_cover", 100) > 85 or not all(band in item["assets"] for band in BANDS):
            continue
        if not shape(item["geometry"]).covers(extent):
            continue
        day = properties["datetime"][:10]
        previous = by_date.get(day)
        if previous is None or previous["properties"]["eo:cloud_cover"] > properties["eo:cloud_cover"]:
            by_date[day] = item
    # Sample across the requested time span, keeping recent observations dense.
    newest_first = sorted(by_date, reverse=True)
    if len(newest_first) > 12:
        older = newest_first[6:]
        newest_first = newest_first[:6] + [older[round(i * (len(older) - 1) / 5)] for i in range(6)]
    return [by_date[day] for day in sorted(newest_first)]


def read_band(item, name, grid, epsg, dimensions):
    asset = item["assets"][name]
    url = asset["href"]
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.netloc not in COG_HOSTS:
        raise ValueError("asset host")
    values = np.full(dimensions, np.nan, dtype="float32")
    with rasterio.open(url) as source:
        reproject(rasterio.band(source, 1), values, dst_transform=grid, dst_crs=f"EPSG:{epsg}",
                  src_nodata=source.nodata if source.nodata is not None else 0,
                  dst_nodata=np.nan, resampling=Resampling.nearest, num_threads=1)
    if name == "scl":
        return values
    metadata = (asset.get("raster:bands") or [{}])[0]
    offset = 0 if item["properties"].get("earthsearch:boa_offset_applied") else metadata.get("offset", 0)
    return values * metadata.get("scale", 0.0001) + offset


def summarize(ndvi, ndmi, valid, inside):
    total = np.count_nonzero(inside)
    selected = valid & inside
    count = np.count_nonzero(selected)
    if count < MIN_PIXELS or count / total < MIN_COVERAGE:
        return None
    return {"ndvi": round(float(ndvi[selected].mean()), 4),
            "ndmi": round(float(ndmi[selected].mean()), 4),
            "validPixels": int(count), "coverage": round(float(count / total), 3)}


def find_alert(zones, latest_date, threshold=0.1):
    signals = []
    for zone in zones:
        history = zone["history"]
        if len(history) < 4 or history[-1]["date"] != latest_date:
            continue
        latest = history[-1]
        for metric in ("ndvi", "ndmi"):
            baseline = median(point[metric] for point in history[-7:-1])
            if baseline <= 0.1:
                continue
            drop = (baseline - latest[metric]) / baseline
            if drop >= threshold:
                signals.append({"zone": zone["id"], "coordinates": zone["coordinates"],
                                "metric": metric, "drop": round(drop, 3), "date": latest_date})
    return max(signals, key=lambda alert: alert["drop"], default=None)


def analyze(geometry, days=90):
    field, projected, epsg, reverse = project(geometry)
    west, south, east, north = projected.bounds
    resolution = 20  # SWIR and SCL have native 20 m pixels.
    dimensions = (ceil((north - south) / resolution), ceil((east - west) / resolution))
    grid = from_origin(west, north, resolution, resolution)
    field_mask = geometry_mask([mapping(projected)], dimensions, grid, invert=True)
    if np.count_nonzero(field_mask) < MIN_PIXELS:
        raise ValueError("size")
    zones, masks = [], []
    columns = 3 if east - west >= 220 else 2
    rows = 2
    for row in range(rows):
        for col in range(columns):
            step_x, step_y = (east - west) / columns, (north - south) / rows
            cell = box(west + col * step_x, north - (row + 1) * step_y,
                       west + (col + 1) * step_x, north - row * step_y)
            intersection = projected.intersection(cell)
            if intersection.is_empty or intersection.area == 0:
                continue
            mask = geometry_mask([mapping(intersection)], dimensions, grid, invert=True)
            if np.count_nonzero(mask) < MIN_PIXELS:
                continue
            point = intersection.representative_point()
            zones.append({"id": f"{chr(65 + row)}{col + 1}", "history": [],
                          "coordinates": list(reverse(point.x, point.y)),
                          "geometry": mapping(transform(reverse, intersection))})
            masks.append(mask)

    history = []
    failed = 0
    scenes = catalog(field.bounds, days)
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_TIMEOUT="8",
                      GDAL_HTTP_MAX_RETRY="0", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif"):
        for item in scenes:
            try:
                # Read the quality mask first and skip scenes with weak coverage.
                scl = read_band(item, "scl", grid, epsg, dimensions)
                clear = np.isin(scl, (4, 5))
                if np.count_nonzero(clear & field_mask) / np.count_nonzero(field_mask) < MIN_COVERAGE:
                    continue
                red, nir, swir = [read_band(item, name, grid, epsg, dimensions) for name in BANDS[:3]]
            except (rasterio.errors.RasterioError, ValueError):
                failed += 1
                continue
            valid = clear & np.isfinite(red) & np.isfinite(nir) & np.isfinite(swir)
            valid &= (nir + red > 0) & (nir + swir > 0) & (red >= 0) & (nir >= 0) & (swir >= 0)
            with np.errstate(divide="ignore", invalid="ignore"):
                ndvi, ndmi = (nir - red) / (nir + red), (nir - swir) / (nir + swir)
            totals = summarize(ndvi, ndmi, valid, field_mask)
            if totals is None:
                continue
            day = item["properties"]["datetime"][:10]
            history.append({"date": day, "scene": item["id"], **totals})
            for zone, mask in zip(zones, masks):
                stats = summarize(ndvi, ndmi, valid, mask)
                if stats:
                    zone["history"].append({"date": day, **stats})
    if scenes and failed == len(scenes):
        raise RuntimeError("Imagery could not be opened.")
    return {"source": "sentinel-2", "resolution": resolution, "history": history, "zones": zones,
            "scenesChecked": len(scenes), "failedScenes": failed,
            "alert": find_alert(zones, history[-1]["date"]) if history else None}
