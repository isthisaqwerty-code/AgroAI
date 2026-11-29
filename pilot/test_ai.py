import io
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sensor_forecast import SensorError, parse_csv
from train_risk import samples, train


def sensor_csv(count=60):
    origin = datetime(2026, 1, 1, tzinfo=timezone.utc)
    return ("Time,Humidity\n" + "\n".join(
        f"{(origin + timedelta(hours=i)).isoformat()},45" for i in range(count))).encode()


class SensorValidation(unittest.TestCase):
    def test_hourly_context_and_duplicate_time(self):
        raw = sensor_csv()
        values, last = parse_csv(raw, "Humidity", "percent")
        self.assertEqual(len(values), 60)
        self.assertEqual(last.hour, 11)
        with self.assertRaisesRegex(SensorError, "sensor_duplicate"):
            parse_csv(raw + b"\n2026-01-01T00:00:00+00:00,45", "Humidity", "percent")

    def test_empty_corrupt_units_and_missing_zone(self):
        for raw, expected in [
            (b"", "sensor_columns"),
            (sensor_csv(10), "sensor_short"),
            (sensor_csv().replace(b",45", b",145"), "sensor_units"),
            (sensor_csv().replace(b"+00:00", b""), "sensor_timezone"),
            (b"Time,Humidity\nnot-a-date,40", "sensor_file")
        ]:
            with self.subTest(expected=expected), self.assertRaisesRegex(SensorError, expected):
                parse_csv(raw, "Humidity", "percent")

    def test_missing_hours_stay_missing(self):
        lines = sensor_csv().decode().splitlines()
        del lines[20]
        values, _ = parse_csv("\n".join(lines).encode(), "Humidity", "percent")
        import numpy as np
        self.assertEqual(len(values), 60)
        self.assertEqual(int(np.isnan(values).sum()), 1)


class RiskValidation(unittest.TestCase):
    def test_uninspected_fields_do_not_become_negative_labels(self):
        self.assertEqual(samples([{"id": "field", "notes": [], "measurements": []}]), [])
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "data.json"
            output = Path(directory) / "risk.cbm"
            source.write_text(json.dumps({"fields": []}), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "[Cc]onfirmed inspections"):
                train(source, output)
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
