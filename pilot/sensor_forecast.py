"""Hourly CSV validation and quantile forecasting with public Chronos-2 ONNX."""
import csv
import io
from datetime import datetime, timedelta, timezone

import numpy as np

from model_runtime import MODEL_LOCK, download, session

ARTIFACT = "chronos2-ctx2048-h64-int8.onnx"
MODEL_SOURCE = "sktime/chronos2-onnx-int8"
HASH = "498b95c8902984ff4876dbd12f457163607a0ee1b1241024cefdce7104dd26c8"


class SensorError(ValueError):
    """A sensor file cannot be interpreted under the requested units."""


def parse_csv(contents, target, units):
    if target not in ("Humidity", "Soil_Moisture") or units not in ("percent", "fraction", "raw"):
        raise SensorError("sensor_columns")
    if target == "Humidity" and units == "raw":
        raise SensorError("sensor_units")
    try:
        reader = csv.DictReader(io.StringIO(contents.decode("utf-8-sig")))
        if not reader.fieldnames or not {"Time", target}.issubset(reader.fieldnames):
            raise SensorError("sensor_columns")
        rows = []
        for row in reader:
            if len(rows) >= 20000:
                raise SensorError("sensor_limit")
            timestamp = datetime.fromisoformat(row["Time"].strip().replace("Z", "+00:00"))
            if timestamp.tzinfo is None:
                raise SensorError("sensor_timezone")
            timestamp = timestamp.astimezone(timezone.utc)
            value = float(row[target]) if row[target].strip() else float("nan")
            if not np.isnan(value):
                if not np.isfinite(value) or (units == "percent" and not 0 <= value <= 100) or (units == "fraction" and not 0 <= value <= 1):
                    raise SensorError("sensor_units")
            rows.append((timestamp, value))
    except SensorError:
        raise
    except (ValueError, UnicodeError, TypeError, KeyError, AttributeError, csv.Error) as exc:
        raise SensorError("sensor_file") from exc
    if len(rows) < 48:
        raise SensorError("sensor_short")
    rows.sort(key=lambda row: row[0])
    times = [row[0] for row in rows]
    if len(set(times)) != len(times):
        raise SensorError("sensor_duplicate")
    # Retain a bounded recent context. Gaps stay missing in the hourly grid.
    last = times[-1]
    if (last - datetime.now(timezone.utc)).total_seconds() > 3600:
        raise SensorError("sensor_file")
    start = max(times[0], last - timedelta(hours=335))
    indexed = dict(rows)
    for timestamp in times:
        if timestamp >= start and (last - timestamp).total_seconds() % 3600 != 0:
            raise SensorError("sensor_hourly")
    count = int((last - start).total_seconds() // 3600) + 1
    context = np.array([indexed.get(last - timedelta(hours=count - 1 - i), np.nan)
                        for i in range(count)], dtype=np.float32)
    if count < 48 or np.isfinite(context).sum() < max(48, count * 0.8) or not np.isfinite(context[-1]):
        raise SensorError("sensor_short")
    return context, last


def forecast(contents, target, units):
    context, last = parse_csv(contents, target, units)
    padded = np.full((1, 2048), np.nan, dtype=np.float32)
    padded[0, -len(context):] = context
    with MODEL_LOCK:
        path = download(f"https://huggingface.co/{MODEL_SOURCE}/resolve/main/{ARTIFACT}",
                        ARTIFACT, HASH, 131271973)
        model = session("chronos2-int8", path)
        output = model.run(["quantiles"], {"context": padded, "group_ids": np.array([0], dtype=np.int64)})[0]
    if output.shape != (1, 64, 21) or not np.isfinite(output[0, :6]).all():
        raise RuntimeError("Invalid forecast output")
    points = []
    for hour in range(6):
        values = sorted(float(output[0, hour, i]) for i in (2, 10, 18))
        if units != "raw":
            upper = 100 if units == "percent" else 1
            values = [min(upper, max(0, value)) for value in values]
        points.append({"time": (last + timedelta(hours=hour + 1)).isoformat(),
                       "p10": values[0], "p50": values[1], "p90": values[2]})
    return {"model": "Chronos-2 ONNX INT8", "modelVersion": HASH, "target": target, "units": units,
            "contextHours": len(context), "lastObservation": last.isoformat(),
            "stale": (datetime.now(timezone.utc) - last).total_seconds() > 7200,
            "history": [{"time": (last - timedelta(hours=len(context) - 1 - i)).isoformat(),
                         "value": float(value) if np.isfinite(value) else None}
                        for i, value in enumerate(context[-24:], start=max(0, len(context) - 24))],
            "forecast": points}
