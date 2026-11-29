"""Partition the buffered UTM polygon and aggregate observations by tile ID."""
from dataclasses import dataclass
from math import ceil

import numpy as np
from shapely.geometry import box, mapping
from shapely.ops import transform, unary_union

MAX_CELLS = 625
MANUAL_SIZES = (100, 500, 1000, 2500, 5000, 10000, 25000)


class TileError(ValueError):
    """A requested size or selection cannot be applied to this field."""


@dataclass
class Layout:
    cells: list
    records: list
    metres: int
    sizes: list

    def summary(self):
        return {"tileMeters": self.metres, "tileCount": len(self.cells), "availableSizes": self.sizes}


def polygonal(geometry):
    if geometry.is_empty or geometry.area == 0:
        return None
    if geometry.geom_type in ("Polygon", "MultiPolygon"):
        return geometry
    parts = [polygonal(part) for part in geometry.geoms if part.area > 0]
    return unary_union([part for part in parts if part is not None])


def make_layout(projected, reverse, requested=0):
    interior = projected.buffer(-10)
    if interior.is_empty:
        raise ValueError("size")
    west, south, east, north = interior.bounds
    width, height = east-west, north-south

    def fits(metres):
        return ceil(width/metres) * ceil(height/metres) <= MAX_CELLS

    sizes = [m for m in MANUAL_SIZES if fits(m)]
    # A larger field gets both larger cells and more of them. Bound the grid
    # for elongated or rotated fields as well as compact square fields.
    area_km2 = interior.area / 1_000_000
    target_edge = min(500 * area_km2 ** 0.25, max(width, height) / 2)
    metres = ceil(max(100, target_edge) / 20) * 20
    while not fits(metres):
        metres = ceil(metres * 1.1 / 20) * 20
    if requested:
        if requested not in sizes:
            raise TileError("tile_size")
        metres = requested
    cells, records = [], []
    for row in range(ceil(height/metres)):
        top = north - row*metres
        for col in range(ceil(width/metres)):
            left = west + col*metres
            cell = polygonal(interior.intersection(box(left, top-metres, left+metres, top)))
            if cell is None:
                continue
            point = cell.representative_point()
            cells.append(cell)
            records.append({"id": f"R{row+1}C{col+1}", "areaHa": round(cell.area/10000, 5),
                            "geometry": mapping(transform(reverse, cell)),
                            "coordinates": list(reverse(point.x, point.y))})
    return Layout(cells, records, metres, sizes)


def tile_stats(labels, totals, valid, ndvi, ndmi, min_pixels, min_coverage):
    ids = labels[valid]
    counts = np.bincount(ids, minlength=len(totals))
    vi = np.bincount(ids, weights=ndvi[valid], minlength=len(totals))
    mi = np.bincount(ids, weights=ndmi[valid], minlength=len(totals))
    results = []
    for idx in range(1, len(totals)):
        n = int(counts[idx])
        if n < min_pixels or n < totals[idx]*min_coverage:
            results.append(None)
        else:
            results.append({"validPixels": n, "coverage": round(float(n/totals[idx]), 3),
                            "ndvi": round(float(vi[idx]/n), 4), "ndmi": round(float(mi[idx]/n), 4)})
    return results
