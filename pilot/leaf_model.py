"""CPU inference for the Verdant export of linkanjarad's PlantVillage MobileNetV2."""
import hashlib
import os
import tempfile
from functools import lru_cache
from pathlib import Path
from threading import Lock

import httpx
import numpy as np
from PIL import Image

MODEL_NAME = "MobileNetV2 · PlantVillage"
ARTIFACT = "disease_mobilenetv2_fp32.onnx"
URL = f"https://huggingface.co/m3r1al/verdant-plant-model/resolve/239d591/{ARTIFACT}"
MODEL_SIZE = 9_227_018
MODEL_SHA256 = "ba19b7c2717ee1efcfc66fbca72487a43d8cd0500eb3af2100c5da7987dc08ed"
# Output order from the pinned export's config.json. Keep the complete label space
# so the selected crop cannot force a prediction from an unrelated photo.
LABELS = (
    "Apple Scab", "Apple with Black Rot", "Cedar Apple Rust", "Healthy Apple",
    "Healthy Blueberry Plant", "Cherry with Powdery Mildew", "Healthy Cherry Plant",
    "Corn (Maize) with Cercospora and Gray Leaf Spot", "Corn (Maize) with Common Rust",
    "Corn (Maize) with Northern Leaf Blight", "Healthy Corn (Maize) Plant",
    "Grape with Black Rot", "Grape with Esca (Black Measles)", "Grape with Isariopsis Leaf Spot",
    "Healthy Grape Plant", "Orange with Citrus Greening", "Peach with Bacterial Spot",
    "Healthy Peach Plant", "Bell Pepper with Bacterial Spot", "Healthy Bell Pepper Plant",
    "Potato with Early Blight", "Potato with Late Blight", "Healthy Potato Plant",
    "Healthy Raspberry Plant", "Healthy Soybean Plant", "Squash with Powdery Mildew",
    "Strawberry with Leaf Scorch", "Healthy Strawberry Plant", "Tomato with Bacterial Spot",
    "Tomato with Early Blight", "Tomato with Late Blight", "Tomato with Leaf Mold",
    "Tomato with Septoria Leaf Spot", "Tomato with Spider Mites or Two-spotted Spider Mite",
    "Tomato with Target Spot", "Tomato Yellow Leaf Curl Virus", "Tomato Mosaic Virus",
    "Healthy Tomato Plant",
)
MIN_SCORE = 0.70
MIN_MARGIN = 0.15
load_lock = Lock()


def verified(data):
    return len(data) == MODEL_SIZE and hashlib.sha256(data).hexdigest() == MODEL_SHA256


def model_bytes():
    default = Path(__file__).resolve().parent / "models" / ARTIFACT
    path = Path(os.environ.get("AGROAI_LEAF_MODEL_PATH") or default)
    try:
        data = path.read_bytes()
    except FileNotFoundError:
        data = None
    if data is not None and verified(data):
        return data

    data = bytearray()
    with httpx.stream("GET", URL, follow_redirects=True, timeout=25) as response:
        response.raise_for_status()
        for chunk in response.iter_bytes():
            if len(data) + len(chunk) > MODEL_SIZE:
                raise RuntimeError("Unexpected model size")
            data.extend(chunk)
    if not verified(data):
        raise RuntimeError("Leaf model checksum mismatch")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as download:
            tmp = Path(download.name)
            download.write(data)
        tmp.replace(path)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)
    return bytes(data)


@lru_cache(maxsize=1)
def session():
    import onnxruntime as ort
    ort.disable_telemetry_events()

    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    return ort.InferenceSession(model_bytes(), options, providers=["CPUExecutionProvider"])


def tensor(image):
    width, height = image.size
    scale = 256 / min(width, height)
    resized = image.resize((round(width * scale), round(height * scale)), Image.Resampling.BILINEAR)
    left, top = (resized.width - 224) // 2, (resized.height - 224) // 2
    cropped = resized.crop((left, top, left + 224, top + 224))
    pixels = np.asarray(cropped, dtype=np.float32) * (2.0 / 255.0) - 1.0
    return np.ascontiguousarray(pixels.transpose(2, 0, 1)[None])


def score_logits(logits, crop):
    if logits.shape != (len(LABELS),) or not np.isfinite(logits).all():
        raise RuntimeError("Unexpected leaf model output")
    scores = np.exp(logits - logits.max())
    scores /= scores.sum()
    best, runner_up = np.argsort(scores)[-2:][::-1]
    score, runner_score = float(scores[best]), float(scores[runner_up])
    label = LABELS[best]
    if crop not in label.casefold().split() or score < MIN_SCORE or score - runner_score < MIN_MARGIN:
        return [], round(score, 3) if crop in label.casefold().split() else None
    return [{"label": label, "confidence": round(score, 3)}], round(score, 3)


def matches_from_logits(logits, crop):
    return score_logits(logits, crop)[0]


def classify_with_score(image, crop):
    if np.asarray(image.convert("L").resize((64, 64)), dtype=np.float32).std() < 5:
        return [], None
    with load_lock:
        model = session()
    logits, = model.run(["logits"], {"pixel_values": tensor(image)})
    return score_logits(logits[0], crop)


def classify(image, crop):
    return classify_with_score(image, crop)[0]


if __name__ == "__main__":
    session()
    print(f"Verified and loaded {MODEL_NAME}")
