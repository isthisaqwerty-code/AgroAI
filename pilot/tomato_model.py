"""YOLOv8 tomato screening with letterbox correction and class-aware NMS."""
import ast
import json

import numpy as np
from PIL import Image

from model_runtime import MODEL_LOCK, detector_path, session

MODEL_NAME = "YOLOv8 · tomato"
SOURCE = "peachfawn/yolov8-plant-disease-Better@371662c5acfd79e31206d6041a99e5257c28c3a5"


def detect(image):
    width, height = image.size
    scale = min(640 / width, 640 / height)
    resized = image.resize((round(width * scale), round(height * scale)), Image.Resampling.BILINEAR)
    left = (640 - resized.width) // 2
    top = (640 - resized.height) // 2
    padded = Image.new("RGB", (640, 640), (114, 114, 114))
    padded.paste(resized, (left, top))
    tensor = np.asarray(padded, dtype=np.float32).transpose(2, 0, 1)[None] / 255
    with MODEL_LOCK:
        model = session("tomato-yolo", detector_path())
        names = ast.literal_eval(model.get_modelmeta().custom_metadata_map["names"])
        prediction = model.run(None, {model.get_inputs()[0].name: np.ascontiguousarray(tensor)})[0][0].T
    if prediction.ndim != 2 or prediction.shape[1] != 4 + len(names) or not np.isfinite(prediction).all():
        raise RuntimeError("Unexpected detector output")
    candidates = []
    for row in prediction:
        label_id = int(row[4:].argmax())
        confidence = float(row[4 + label_id])
        if confidence < 0.55:
            continue
        label = names[label_id]
        if not label.casefold().startswith("tomato"):
            continue
        cx, cy, w, h = row[:4]
        x1 = float(np.clip((cx - w / 2 - left) / scale, 0, width))
        y1 = float(np.clip((cy - h / 2 - top) / scale, 0, height))
        x2 = float(np.clip((cx + w / 2 - left) / scale, 0, width))
        y2 = float(np.clip((cy + h / 2 - top) / scale, 0, height))
        if x2 > x1 and y2 > y1:
            candidates.append({"label": label.replace("_", " "), "confidence": round(confidence, 4),
                               "box": [x1 / width, y1 / height, x2 / width, y2 / height]})
    kept = []
    for candidate in sorted(candidates, key=lambda row: -row["confidence"])[:300]:
        a = candidate["box"]
        suppressed = False
        for previous in kept:
            if previous["label"] != candidate["label"]:
                continue
            b = previous["box"]
            intersection = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
            union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - intersection
            if intersection / union > 0.45:
                suppressed = True
                break
        if not suppressed:
            kept.append(candidate)
        if len(kept) == 25:
            break
    scores = {}
    for row in kept:
        scores[row["label"]] = max(scores.get(row["label"], 0), row["confidence"])
    matches = [{"label": label, "confidence": score} for label, score in
               sorted(scores.items(), key=lambda item: -item[1])[:4]]
    return {"model": MODEL_NAME, "modelVersion": SOURCE, "matches": matches,
            "detections": kept, "confidence": matches[0]["confidence"] if matches else None,
            "status": "matched" if matches else "unknown"}
