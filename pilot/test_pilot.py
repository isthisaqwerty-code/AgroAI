import hashlib
import hmac
import io
import json
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

import httpx
import numpy as np
from fastapi.testclient import TestClient
from PIL import Image
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

from pyproj import Transformer
from shapely.geometry import box, mapping
from shapely.ops import transform, unary_union

from app import app, cached_scan, telegram_user
from analysis_tiles import make_layout
from satellite import analyze, preview_tiles, RangeFile, find_alert, project, read_band, summarize

FIELD = {
    "type": "Polygon",
    "coordinates": [[[69.1188, 41.2352], [69.1246, 41.2352], [69.1246, 41.23845],
                     [69.1188, 41.23845], [69.1188, 41.2352]]],
}


def range_transport(data):
    def serve(request):
        start, end = map(int, request.headers["Range"].split("=")[1].split("-"))
        end = min(end, len(data) - 1)
        return httpx.Response(206, headers={"Content-Range": f"bytes {start}-{end}/{len(data)}"},
                              content=data[start:end + 1])

    return httpx.MockTransport(serve)


class SatelliteChecks(unittest.TestCase):
    def test_uzbekistan_field_in_utm(self):
        _, area, epsg, _ = project(FIELD)
        self.assertEqual(epsg, 32642)
        self.assertGreater(area.area, 100_000)

    def test_rejects_open_ring_and_nonnumeric_coordinates(self):
        for ring in [[[69, 41], [70, 41], [70, 42], [69, 42]],
                     [[69, 41], [70, 41], ["70", 42], [69, 41]]]:
            with self.assertRaises(ValueError):
                project({"type": "Polygon", "coordinates": [ring]})

    def test_region_limit_and_adjacent_tile_mosaic(self):
        reverse = Transformer.from_crs(32642, 4326, always_xy=True).transform

        def field(width):
            square = box(450000, 4500000, 450000 + width, 4600000)
            return json.loads(json.dumps(mapping(transform(reverse, square))))

        geometry = field(100000)
        self.assertAlmostEqual(project(geometry)[1].area, 1e10, places=2)
        with self.assertRaises(ValueError):
            project(field(100001))

        def band(client, item, name, grid, epsg, dimensions):
            values = np.full(dimensions, np.nan, dtype=np.float32)
            cut = dimensions[1] // 2
            # Overlap a strip to exercise deterministic tile ownership.
            columns = slice(None, cut + 1) if item["id"] == "west" else slice(cut, None)
            values[:, columns] = {"scl": 4, "nir": .6, "red": .2, "swir16": .3}[name]
            return values

        tiles = [{"id": name, "properties": {"datetime": "2026-11-20T10:00:00Z"}} for name in ("west", "east")]
        with patch("satellite.catalog", return_value=[tiles]), patch("satellite.read_band", side_effect=band):
            report = analyze(geometry, 45)
        self.assertEqual(report["resolution"], 320)
        self.assertEqual(len(report["history"]), 1)
        self.assertEqual(report["history"][0]["coverage"], 1)
        self.assertEqual(report["history"][0]["ndvi"], .5)
        self.assertLessEqual(report["history"][0]["validPixels"], 512**2)

    def test_adaptive_grid_scales_and_respects_holes(self):
        reverse = Transformer.from_crs(32642, 4326, always_xy=True).transform
        for length, count, side in [(1000, 4, 500), (10000, 49, 1580), (100000, 400, 5000)]:
            with self.subTest(length=length):
                area = box(450000, 4500000, 450000 + length, 4500000 + length)
                layout = make_layout(area, reverse)
                self.assertEqual((len(layout.cells), layout.metres), (count, side))
        area = box(450000, 4500000, 460000, 4510000).difference(box(454000, 4504000, 456000, 4506000))
        layout = make_layout(area, reverse, 1000)
        self.assertAlmostEqual(sum(cell.area for cell in layout.cells), area.buffer(-10).area, places=3)
        self.assertAlmostEqual(unary_union(layout.cells).symmetric_difference(area.buffer(-10)).area, 0, places=4)
        self.assertEqual(len(set(cell["id"] for cell in layout.records)), len(layout.cells))

    def test_clear_cells_retained_when_field_is_cloudy(self):
        scene = {"id": "scene", "properties": {"datetime": "2026-11-20T10:00:00Z"}}
        def band(client, item, name, grid, epsg, dimensions):
            values = np.full(dimensions, {"scl": 4, "nir": .6, "red": .2, "swir16": .3}[name], dtype=np.float32)
            if name == "scl":
                values[:, dimensions[1]//2:] = 9
            return values
        with patch("satellite.catalog", return_value=[[scene]]), patch("satellite.read_band", side_effect=band):
            report = analyze(FIELD, 45, 100)
        self.assertEqual(report["history"], [])
        observed = [zone for zone in report["zones"] if zone["history"]]
        self.assertGreater(len(observed), 0)
        self.assertLess(len(observed), len(report["zones"]))
        self.assertTrue(all(z["history"][0]["ndvi"] == .5 for z in observed))

    def test_single_tile_changes_scan_footprint_and_keeps_grid_ids(self):
        reverse = Transformer.from_crs(32642, 4326, always_xy=True).transform
        geometry = json.loads(json.dumps(mapping(transform(reverse, box(450000, 4500000, 550000, 4600000)))))
        preview = preview_tiles(geometry)
        self.assertEqual(preview["tileCount"], 400)
        self.assertNotIn(100, preview["availableSizes"])
        self.assertEqual(preview_tiles(geometry, 10000)["tileCount"], 100)
        with patch("satellite.catalog", return_value=[]) as catalog:
            report = analyze(geometry, 45, 0, ["R2C3"])
        self.assertEqual(report["resolution"], 20)
        self.assertLess(catalog.call_args.args[0].area, project(geometry)[0].area / 350)
        self.assertEqual(report["zones"], [dict(preview["tiles"][22], history=[])])
        self.assertEqual(report["zones"][0]["id"], "R2C3")

    def test_coverage_excludes_clouds(self):
        values = np.full((4, 4), 0.5)
        inside = np.full((4, 4), True)
        clear = np.full((4, 4), True)
        clear[:2] = False
        self.assertIsNone(summarize(values, values, clear, inside))
        clear[1] = True
        self.assertEqual(summarize(values, values, clear, inside)["validPixels"], 12)

    def test_cog_seek_and_read_across_http_blocks(self):
        data = b"abcd" * 80_000

        with httpx.Client(transport=range_transport(data)) as client:
            remote = RangeFile(client, "https://example.invalid/asset.tif")
            remote.seek(RangeFile.chunk_size - 3)
            self.assertEqual(remote.read(7), b"bcdabcd")
            remote.seek(-3, io.SEEK_END)
            self.assertEqual(remote.read(8), b"bcd")
            self.assertEqual(remote.read(), b"")
            remote.close()

    def test_rasterio_opens_remote_band_and_reads_field_window(self):
        origin = from_origin(500000, 4569000, 20, 20)
        band = np.arange(100, dtype="uint8").reshape((10, 10))
        with MemoryFile() as file:
            with file.open(driver="GTiff", width=10, height=10, count=1, dtype="uint8",
                           crs="EPSG:32642", transform=origin, nodata=0) as layer:
                layer.write(band, 1)
            asset = file.read()
        scene = {"assets": {"scl": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/test.tif"}}}
        with httpx.Client(transport=range_transport(asset)) as client:
            result = read_band(client, scene, "scl", from_origin(500020, 4568980, 20, 20), 32642, (4, 4))
        np.testing.assert_array_equal(result, band[1:5, 1:5])

    def test_alert_needs_recent_history_and_positive_baseline(self):
        history = [{"date": f"2026-11-{day:02}", "ndvi": ndvi, "ndmi": ndmi}
                   for day, ndvi, ndmi in [(1, .5, -.4), (7, .5, -.4), (12, .5, -.4), (19, .4, -.8)]]
        zone = {"id": "A1", "coordinates": [69, 41], "history": history}
        self.assertEqual(find_alert([zone], "2026-11-19")["metric"], "ndvi")
        self.assertIsNone(find_alert([zone], "2026-11-20"))
        zone["history"] = history[1:]
        self.assertIsNone(find_alert([zone], "2026-11-19"))


class IntegrationChecks(unittest.TestCase):
    def test_scan_schema_and_demo_data_separation(self):
        client = TestClient(app)
        self.assertEqual(client.get("/api/health").json(), {"ok": True})
        self.assertEqual(client.post("/api/scan", json={"geometry": {"type": "Point"}}).status_code, 422)
        with patch("app.analyze", return_value={"source": "sentinel-2", "history": []}):
            response = client.post("/api/scan", json={"geometry": FIELD})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"source": "sentinel-2", "history": []})

    def test_tile_endpoints_reject_invalid_selections_and_sizes(self):
        client = TestClient(app)
        for size in [False, "100", -1, 11]:
            self.assertEqual(client.post("/api/tiles", json={"geometry": FIELD, "tileMeters": size}).status_code, 422)
        for ids in [[], ["missing"], ["R1C1", "R1C1"], [4]]:
            self.assertEqual(client.post("/api/scan", json={"geometry": FIELD, "tileIds": ids}).status_code, 422)
        self.assertEqual(client.post("/api/tiles", json={"geometry": {}}).status_code, 422)
        self.assertEqual(client.post("/api/tiles", json={"geometry": FIELD}).status_code, 200)

    def test_scan_cache_is_scoped_to_selected_tiles(self):
        client = TestClient(app)
        cached_scan.cache_clear()
        try:
            with patch("satellite.catalog", return_value=[]) as catalog:
                for ids in [["R1C1"], ["R2C2"], ["R1C1", "R2C2"], ["R2C2", "R1C1"]]:
                    response = client.post("/api/scan", json={"geometry": FIELD, "days": 45, "tileMeters": 100, "tileIds": ids})
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertEqual(sorted(z["id"] for z in response.json()["zones"]), sorted(ids))
                self.assertEqual(catalog.call_count, 3)
        finally:
            cached_scan.cache_clear()

    def test_unconfigured_model_validates_photo_without_predicting(self):
        client = TestClient(app)
        image = io.BytesIO()
        Image.new("RGB", (100, 100), "green").save(image, "PNG")
        with patch.dict("os.environ", {"YOLO_ENDPOINT": "", "YOLO_MODEL_PATH": "", "AGROAI_LEAF_MODEL_DISABLED":"1"}):
            response = client.post("/api/photo?crop=apple", files={"image": ("x.png", image.getvalue())})
        self.assertEqual(response.json(), {"status": "model_unconfigured", "matches": []})
        bad = client.post("/api/photo?crop=apple", files={"image": ("x.png", b"not an image")})
        self.assertEqual(bad.status_code, 422)

    def test_model_loading_preserves_retry_delay(self):
        request = httpx.Request("POST", "https://example.invalid/model")
        response = httpx.Response(503, headers={"Retry-After": "9"}, request=request)
        with patch("app.check_photo", side_effect=httpx.HTTPStatusError("loading", request=request, response=response)):
            answer = TestClient(app).post("/api/photo", files={"image": ("leaf.jpg", b"input", "image/jpeg")})
        self.assertEqual(answer.status_code, 503)
        self.assertEqual(answer.headers["Retry-After"], "9")
        self.assertEqual(answer.json()["detail"], "model_loading")

    def test_telegram_verifies_signed_id(self):
        values = {"auth_date": str(int(time.time())), "user": '{"id":42}'}
        token = "test-token"
        secret = hmac.digest(b"WebAppData", token.encode(), hashlib.sha256)
        check = "\n".join(f"{key}={value}" for key, value in sorted(values.items()))
        values["hash"] = hmac.digest(secret, check.encode(), hashlib.sha256).hex()
        self.assertEqual(telegram_user(urlencode(values), token), 42)
        values["user"] = '{"id":43}'
        with self.assertRaises(ValueError):
            telegram_user(urlencode(values), token)


if __name__ == "__main__":
    unittest.main()
