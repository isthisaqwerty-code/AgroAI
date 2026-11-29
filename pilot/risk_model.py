"""Features and optional risk ranking for confirmed field inspections."""
import hashlib
import json
import os
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path

import numpy as np

FEATURES = ["ndvi", "ndmi", "ndvi_change", "ndmi_change", "coverage",
            "observation_age_days", "temperature_7d", "rain_7d", "crop"]
SCHEMA_VERSION = 1


def features(history, crop, as_of, weather=()):
    cutoff = datetime.fromisoformat(as_of.replace("Z", "+00:00")).date()
    rows = sorted((p for p in history if p["date"] <= cutoff.isoformat()), key=lambda p: p["date"])
    if not rows:
        return None
    last = rows[-1]
    previous = rows[-2] if len(rows) > 1 else {}
    recent = [p for p in weather if 0 < (cutoff - datetime.fromisoformat(p["date"]).date()).days <= 7]
    temperatures = [p["temp"] for p in recent if p.get("temp") is not None]
    rain = [p["rain"] for p in recent if p.get("rain") is not None]
    # A partial week stays missing rather than becoming a smaller rainfall total.
    return [last["ndvi"], last["ndmi"],
            last["ndvi"] - previous["ndvi"] if previous else np.nan,
            last["ndmi"] - previous["ndmi"] if previous else np.nan,
            last["coverage"], (cutoff - datetime.fromisoformat(last["date"]).date()).days,
            float(np.mean(temperatures)) if len(temperatures) == 7 else np.nan,
            float(sum(rain)) if len(rain) == 7 else np.nan, crop or "unknown"]


@lru_cache(maxsize=1)
def load_risk():
    path = Path(os.environ.get("AGROAI_RISK_MODEL_PATH") or Path(__file__).parent / "models" / "tile-risk.cbm")
    if not path.exists():
        return None
    from catboost import CatBoostClassifier
    manifest = json.loads(path.with_suffix(".json").read_text(encoding="utf-8"))
    if manifest["schemaVersion"] != SCHEMA_VERSION or manifest["features"] != FEATURES:
        raise RuntimeError("Risk feature schema mismatch")
    if hashlib.sha256(path.read_bytes()).hexdigest() != manifest["version"]:
        raise RuntimeError("Risk checkpoint version mismatch")
    model = CatBoostClassifier()
    model.load_model(str(path))
    if list(model.feature_names_) != FEATURES:
        raise RuntimeError("Risk checkpoint feature mismatch")
    return model, manifest


def rank(zones, crop, as_of, weather=()):
    loaded = load_risk()
    if loaded is None:
        return {"status": "collecting_labels", "scores": []}
    model, manifest = loaded
    eligible = [(z["id"], features(z["history"], crop, as_of, weather)) for z in zones]
    eligible = [(zone_id, row) for zone_id, row in eligible if row is not None]
    if not eligible:
        return {"status": "no_observations", "scores": []}
    from catboost import Pool
    pool = Pool([row for _, row in eligible], cat_features=[8], feature_names=FEATURES)
    probabilities = model.predict_proba(pool)[:, 1]
    return {"status": "ready", "modelVersion": manifest["version"], "horizonDays": 7,
            "scores": sorted([{"tileId": zone_id, "probability": float(score)}
                              for (zone_id, _), score in zip(eligible, probabilities)],
                             key=lambda row: -row["probability"])}
