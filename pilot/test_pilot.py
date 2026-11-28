import hashlib
import hmac
import io
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from app import app, telegram_user
from satellite import find_alert, project, summarize

FIELD = {
    "type": "Polygon",
    "coordinates": [[[69.1188, 41.2352], [69.1246, 41.2352], [69.1246, 41.23845],
                     [69.1188, 41.23845], [69.1188, 41.2352]]],
}


class SatelliteChecks(unittest.TestCase):
    def test_uzbekistan_field_in_utm(self):
        _, area, epsg, _ = project(FIELD)
        self.assertEqual(epsg, 32642)
        self.assertGreater(area.area, 100_000)

    def test_coverage_excludes_clouds(self):
        values = np.full((4, 4), 0.5)
        inside = np.full((4, 4), True)
        clear = np.full((4, 4), True)
        clear[:2] = False
        self.assertIsNone(summarize(values, values, clear, inside))
        clear[1] = True
        self.assertEqual(summarize(values, values, clear, inside)["validPixels"], 12)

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

    def test_unconfigured_model_validates_photo_without_predicting(self):
        client = TestClient(app)
        image = io.BytesIO()
        Image.new("RGB", (100, 100), "green").save(image, "PNG")
        with patch.dict("os.environ", {"YOLO_ENDPOINT": "", "YOLO_MODEL_PATH": ""}):
            response = client.post("/api/photo?crop=apple", files={"image": ("x.png", image.getvalue())})
        self.assertEqual(response.json(), {"status": "model_unconfigured", "matches": []})
        bad = client.post("/api/photo?crop=apple", files={"image": ("x.png", b"not an image")})
        self.assertEqual(bad.status_code, 422)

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
