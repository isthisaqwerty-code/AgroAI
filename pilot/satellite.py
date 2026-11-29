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
from rasterio.features import rasterize
from rasterio.transform import array_bounds, from_origin
from rasterio.warp import Resampling, reproject, transform_bounds
from rasterio.windows import Window, from_bounds
from shapely.geometry import box, mapping, shape
from shapely.ops import transform, unary_union

from analysis_tiles import TileError, make_layout, tile_stats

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
    # Use the oriented rectangle so rotating a 100 km square does not invalidate it.
    corners = list(projected.minimum_rotated_rectangle.exterior.coords)
    sides = [((a[0]-b[0])**2 + (a[1]-b[1])**2)**0.5 for a,b in zip(corners,corners[1:])]
    if projected.area < 1600 or projected.area > 10_000_000_000.01 or max(sides) > 100_000.001:
        raise ValueError("size")
    return field, projected, epsg, reverse


def catalog(field, days, regional=False):
    bounds = field.bounds
    today = date.today()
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
        footprint = shape(item["geometry"])
        if not footprint.intersects(field):
            continue
        day = properties["datetime"][:10]
        by_date.setdefault(day, {})[item["id"]] = item

    groups = []
    for day in sorted(by_date):
        tiles = sorted(by_date[day].values(), key=lambda i: i["properties"]["eo:cloud_cover"])
        remaining = field
        selected = []
        for tile in tiles:
            footprint = shape(tile["geometry"])
            if remaining.intersection(footprint).area <= 0:
                continue
            selected.append(tile)
            # Keep overlapping tiles if still needed to cover another part of the field.
            remaining = remaining.difference(footprint)
            if remaining.is_empty:
                break
        if selected and remaining.area <= field.area * (1 - MIN_COVERAGE):
            groups.append(selected)
    limit = 4 if regional else 12
    if len(groups) > limit:
        if regional:
            groups = [groups[round(i*(len(groups)-1)/(limit-1))] for i in range(limit)]
        else:
            older = groups[:-6]
            groups = [older[round(i*(len(older)-1)/5)] for i in range(6)] + groups[-6:]
    return groups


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
                if len(self.cache) >= 32:
                    self.cache.pop(next(iter(self.cache)))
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
    with rasterio.Env(GDAL_CACHEMAX=16*1024*1024, GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_PAM_ENABLED=False), \
            rasterio.open(filename, opener=opener) as source:
        bounds = transform_bounds(destination_crs, source.crs, *array_bounds(*dimensions, grid))
        extent = from_bounds(*bounds, transform=source.transform)
        window = Window(int(extent.col_off) - 2, int(extent.row_off) - 2,
                        ceil(extent.width) + 5, ceil(extent.height) + 5)
        window = window.intersection(Window(0, 0, source.width, source.height))
        out_shape = (min(int(window.height), dimensions[0]+8), min(int(window.width), dimensions[1]+8))
        pixels = source.read(1, window=window, out_shape=out_shape, resampling=Resampling.nearest)
        local_grid = source.window_transform(window) * rasterio.Affine.scale(
            window.width / out_shape[1], window.height / out_shape[0])
        reproject(pixels, values,
                  src_transform=local_grid, src_crs=source.crs,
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


def preview_tiles(geometry, tile_meters=0):
    _, projected, _, reverse = project(geometry)
    layout = make_layout(projected, reverse, tile_meters)
    return {**layout.summary(), "tiles": layout.records}


def analyze(geometry, days=90, tile_meters=0, tile_ids=None):
    field, projected, epsg, reverse = project(geometry)
    layout = make_layout(projected, reverse, tile_meters)
    pairs = list(zip(layout.cells, layout.records))
    if tile_ids is not None:
        wanted = set(tile_ids)
        pairs = [(cell, record) for cell, record in pairs if record["id"] in wanted]
        if not pairs or len(pairs) != len(tile_ids):
            raise TileError("tile_selection")
        field = transform(reverse, unary_union([cell for cell, _ in pairs]))
    west = min(cell.bounds[0] for cell, _ in pairs)
    south = min(cell.bounds[1] for cell, _ in pairs)
    east = max(cell.bounds[2] for cell, _ in pairs)
    north = max(cell.bounds[3] for cell, _ in pairs)
    span = max(north-south, east-west)
    resolution = next(r for r in (20, 40, 80, 160, 320, 640) if span <= 512*r)
    dimensions = (ceil((north - south) / resolution), ceil((east - west) / resolution))
    grid = from_origin(west, north, resolution, resolution)
    labels = rasterize([(mapping(cell), idx) for idx, (cell, _) in enumerate(pairs, 1)],
                       out_shape=dimensions, transform=grid, dtype="uint16")
    field_mask = labels > 0
    if np.count_nonzero(field_mask) < MIN_PIXELS:
        raise ValueError("size")
    zones = [dict(record, history=[]) for _, record in pairs]
    pixel_totals = np.bincount(labels.ravel(), minlength=len(zones)+1)

    history = []
    failed = 0
    scenes = catalog(field, days, regional=resolution > 40)

    def read_day(client, tiles):
        ndvi = np.full(dimensions, np.nan, dtype="float32")
        ndmi = np.full_like(ndvi, np.nan)
        filled = np.zeros(dimensions, dtype=bool)
        errors = 0
        for tile in tiles:
            try:
                scl = read_band(client, tile, "scl", grid, epsg, dimensions)
                clear = field_mask & ~filled & np.isin(scl, (4, 5))
                if not clear.any():
                    continue
                red, nir, swir = [read_band(client, tile, name, grid, epsg, dimensions)
                                  for name in BANDS[:3]]
            except (httpx.HTTPError, rasterio.errors.RasterioError, rasterio.errors.WindowError,
                    ValueError, OSError, KeyError):
                errors += 1
                continue
            valid = clear & np.isfinite(red) & np.isfinite(nir) & np.isfinite(swir)
            valid &= (nir + red > 0) & (nir + swir > 0) & (red >= 0) & (nir >= 0) & (swir >= 0)
            np.divide(nir-red, nir+red, out=ndvi, where=valid)
            np.divide(nir-swir, nir+swir, out=ndmi, where=valid)
            filled |= valid
        day = tiles[0]["properties"]["datetime"][:10]
        total = summarize(ndvi, ndmi, filled, field_mask)
        local = tile_stats(labels, pixel_totals, filled, ndvi, ndmi, MIN_PIXELS, MIN_COVERAGE)
        return day, total, local, errors

    with httpx.Client(timeout=15) as client, ThreadPoolExecutor(max_workers=4) as pool:
        futures = [pool.submit(read_day, client, tiles) for tiles in scenes]
        all_failed = 0
        for tiles, future in zip(scenes, futures):
            day, total, local, errors = future.result()
            failed += int(errors > 0)
            all_failed += int(errors == len(tiles))
            if total:
                history.append({"date": day, "scene": ", ".join(tile["id"] for tile in tiles), **total})
            for zone, stats in zip(zones, local):
                if stats:
                    zone["history"].append({"date": day, **stats})
    if scenes and all_failed == len(scenes):
        raise RuntimeError("Imagery could not be opened.")
    return {"source": "sentinel-2", "resolution": resolution, "history": history, "zones": zones,
            **layout.summary(),
            "scenesChecked": len(scenes), "failedScenes": failed,
            "alert": find_alert(zones, history[-1]["date"]) if history else None}
