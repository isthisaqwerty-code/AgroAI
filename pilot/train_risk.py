"""Train and evaluate risk from exported, manually confirmed field inspections."""
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from shapely.geometry import Point, shape

from risk_model import FEATURES, SCHEMA_VERSION


def timestamp(value):
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("Inspection timestamps require time zones")
    return result


def samples(fields):
    rows = []
    seen = set()
    for field in fields:
        notes = [n for n in field.get("notes", []) if n.get("reviewOutcome") in ("problem", "healthy") and n.get("point")]
        # Each confirmed inspection labels its latest preceding scan once.
        for note in sorted(notes, key=lambda n: n["date"]):
            when = timestamp(note["date"])
            point = Point(note["point"]["lng"], note["point"]["lat"])
            candidates = []
            for snapshot in field.get("measurements", []):
                elapsed = (when - timestamp(snapshot["asOf"])).total_seconds()
                if not 0 <= elapsed <= 7 * 86400:
                    continue
                for zone in snapshot["zones"]:
                    if shape(zone["geometry"]).covers(point) and zone["features"] is not None:
                        candidates.append((snapshot, zone))
            if not candidates:
                continue
            snapshot, zone = max(candidates, key=lambda pair: pair[0]["asOf"])
            key = (field["id"], snapshot["id"], zone["id"])
            if key in seen:
                continue
            seen.add(key)
            features = zone["features"]
            if len(features) != len(FEATURES):
                raise ValueError("Incorrect feature schema")
            values = [np.nan if x is None else x for x in features[:8]] + [str(features[8])]
            rows.append({"field": field["id"], "zone": zone["id"], "asOf": timestamp(snapshot["asOf"]).astimezone(timezone.utc).isoformat(), "features": values,
                         "target": int(note["reviewOutcome"] == "problem"),
                         "rule": float(zone.get("ruleScore", 0))})
    return rows


def recall_at_five(rows, scores):
    hits, positives = 0, sum(r["target"] for r in rows)
    groups = {}
    for i, row in enumerate(rows):
        groups.setdefault((row["field"], row["asOf"]), []).append(i)
    for indices in groups.values():
        chosen = sorted(indices, key=lambda i: -scores[i])[:5]
        hits += sum(rows[i]["target"] for i in chosen)
    return hits / positives if positives else 0


def train(source, destination):
    document = json.loads(Path(source).read_text(encoding="utf-8"))
    rows = samples(document["fields"])
    field_ids = sorted(set(r["field"] for r in rows))
    if len(field_ids) < 2:
        raise ValueError("Confirmed inspections from at least two fields are required for a farm holdout")
    # Deterministic farm holdout with a later forecast origin than training data.
    holdout = set(sorted(field_ids, key=lambda x: hashlib.sha256(x.encode()).hexdigest())[:max(1, len(field_ids) // 5)])
    cutoff = sorted(r["asOf"] for r in rows)[int(len(rows) * 0.7)]
    training = [r for r in rows if r["field"] not in holdout and r["asOf"] < cutoff]
    test = [r for r in rows if r["field"] in holdout and r["asOf"] >= cutoff]
    if min(len(training), len(test)) < 2 or any(len({r["target"] for r in split}) < 2 for split in (training, test)):
        raise ValueError("Farm and future-time holdout needs both outcomes in training and test")
    from catboost import CatBoostClassifier, Pool
    def pool(split):
        return Pool([r["features"] for r in split], [r["target"] for r in split],
                    feature_names=FEATURES, cat_features=[8])
    model = CatBoostClassifier(iterations=300, depth=5, learning_rate=0.04, loss_function="Logloss",
                               random_seed=42, thread_count=2, verbose=False, allow_writing_files=False)
    model.fit(pool(training))
    scores = model.predict_proba(pool(test))[:, 1]
    learned = recall_at_five(test, scores)
    baseline = recall_at_five(test, [r["rule"] for r in test])
    if learned <= baseline:
        raise ValueError(f"Model did not improve holdout recall@5: {learned:.3f} <= {baseline:.3f}")
    target = Path(destination)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".pending.cbm")
    model.save_model(str(temporary))
    version = hashlib.sha256(temporary.read_bytes()).hexdigest()
    manifest = {"schemaVersion": SCHEMA_VERSION, "features": FEATURES, "version": version,
                "trainCount": len(training), "testCount": len(test), "holdoutFields": sorted(holdout),
                "cutoff": cutoff, "recallAt5": learned, "baselineRecallAt5": baseline,
                "evaluation": "future dates on held-out fields", "horizonDays": 7}
    target.with_suffix(".json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    temporary.replace(target)
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", help="JSON exported from the AgroAI journal")
    parser.add_argument("--output", default="models/tile-risk.cbm")
    args = parser.parse_args()
    try:
        print(json.dumps(train(args.source, args.output), indent=2))
    except (ValueError, KeyError, TypeError) as error:
        parser.exit(2, str(error) + "\n")
