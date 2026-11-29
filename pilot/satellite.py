"""Sentinel-2 L2A zonal statistics from Earth Search cloud-optimized GeoTIFFs."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from io import SEEK_CUR, SEEK_END, SEEK_SET
from math import ceil, isfinite
from statistics import median
from urllib.parse import urlparse
from uuid import uuid4

import httpx
import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.features import geometry_mask
from rasterio.transform import array_bounds, from_origin
from rasterio.warp import Resampling, reproject, transform_bounds
from rasterio.windows import Window, from_bounds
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
    if (not isinstance(rings, list) or not rings or "crs" in geometry
            or not all(isinstance(r, list) and len(r) >= 4 for r in rings)
            or sum(map(len, rings)) > 1500):
        raise ValueError("polygon")
    for ring in rings:
        if ring[0] != ring[-1] or not all(
            isinstance(p, list) and len(p) == 2 and
            all(type(n) in (float, int) and -180 <= n <= 180 and isfinite(n) for n in p)
            for p in ring
        ):
            raise ValueError("coordinates")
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


class RangeFile:
    """Expose a COG as a seekable, HTTPS range-backed file for GDAL."""

    chunk_size = 128 * 1024

    def __init__(self, client, url):
        self.client = client
        self.url = url
        self.position = 0
        self.size = None
        self.cache = {}
        self._chunk(0)

    def _chunk(self, index):
        if index not in self.cache:
            start = index * self.chunk_size
            end = start + self.chunk_size - 1
            with self.client.stream("GET", self.url, headers={"Range": f"bytes={start}-{end}"}) as response:
                if response.status_code != 206:
                    raise OSError("COG server did not return a byte range.")
                interval, size = response.headers["Content-Range"].split("/")
                self.size = int(size)
                expected = f"bytes {start}-{min(end, self.size - 1)}"
                if interval != expected:
                    raise OSError("COG server returned a different range.")
                block = response.read()
                if len(block) != min(end + 1, self.size) - start:
                    raise OSError("COG server returned an incomplete range.")
                self.cache[index] = block
        return self.cache[index]

    def seek(self, offset, whence=SEEK_SET):
        bases = {SEEK_SET: 0, SEEK_CUR: self.position, SEEK_END: self.size}
        self.position = bases[whence] + offset
        if self.position < 0:
            raise OSError("Negative file position.")
        return self.position

    def tell(self):
        return self.position

    def read(self, length=-1):
        remaining = self.size - self.position
        length = remaining if length < 0 else min(remaining, length)
        if length > (8 << 20):
            raise OSError("Unexpectedly large COG read.")
        result = bytearray()
        while length > 0:
            index, offset = divmod(self.position, self.chunk_size)
            chunk = self._chunk(index)
            part = chunk[offset:offset + length]
            if not part:
                raise OSError("Truncated COG range.")
            result.extend(part)
            self.position += len(part)
            length -= len(part)
        return bytes(result)

    def close(self):
        self.cache.clear()

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        self.close()


def read_band(client, item, name, grid, epsg, dimensions):
    asset = item["assets"][name]
    url = asset["href"]
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.netloc not in COG_HOSTS:
        raise ValueError("asset host")
    values = np.full(dimensions, np.nan, dtype="float32")
    destination_crs = f"EPSG:{epsg}"
    filename = f"{uuid4().hex}.tif"

    def opener(path, mode="rb"):
        if path.rsplit("/", 1)[-1] != filename:
            raise FileNotFoundError(path)
        return RangeFile(client, url)

    # Keep sidecar probes away from the COG reader.
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_PAM_ENABLED=False), \
            rasterio.open(filename, opener=opener) as source:
        bounds = transform_bounds(destination_crs, source.crs, *array_bounds(*dimensions, grid))
        extent = from_bounds(*bounds, transform=source.transform)
        window = Window(int(extent.col_off) - 2, int(extent.row_off) - 2,
                        ceil(extent.width) + 5, ceil(extent.height) + 5)
        window = window.intersection(Window(0, 0, source.width, source.height))
        reproject(source.read(1, window=window), values,
                  src_transform=source.window_transform(window), src_crs=source.crs,
                  dst_transform=grid, dst_crs=destination_crs,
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
    projected = projected.buffer(-10)
    if projected.is_empty:
        raise ValueError("size")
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
    def read_scene(client, item):
        try:
            scl = read_band(client, item, "scl", grid, epsg, dimensions)
            clear = np.isin(scl, (4, 5))
            if np.count_nonzero(clear & field_mask) / np.count_nonzero(field_mask) < MIN_COVERAGE:
                return None, False
            red, nir, swir = [read_band(client, item, name, grid, epsg, dimensions) for name in BANDS[:3]]
        except (httpx.HTTPError, rasterio.errors.RasterioError, ValueError, OSError, KeyError):
            return None, True
        valid = clear & np.isfinite(red) & np.isfinite(nir) & np.isfinite(swir)
        valid &= (nir + red > 0) & (nir + swir > 0) & (red >= 0) & (nir >= 0) & (swir >= 0)
        with np.errstate(divide="ignore", invalid="ignore"):
            ndvi, ndmi = (nir - red) / (nir + red), (nir - swir) / (nir + swir)
        return (ndvi, ndmi, valid), False

    with httpx.Client(timeout=9) as client, ThreadPoolExecutor(max_workers=4) as pool:
        futures = [pool.submit(read_scene, client, item) for item in scenes]
        for item, future in zip(scenes, futures):
            measurement, unavailable = future.result()
            failed += int(unavailable)
            if measurement is None:
                continue
            ndvi, ndmi, valid = measurement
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
