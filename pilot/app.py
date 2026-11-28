import hashlib
import hmac
import io
import json
import os
import threading
import time
from functools import lru_cache
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse

import httpx
from fastapi import Body, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field
from shapely.errors import GEOSException
from starlette.concurrency import run_in_threadpool

from leaf_model import MODEL_NAME, classify
from satellite import analyze, project

ROOT = Path(__file__).resolve().parent
app = FastAPI(title="AgroAI Field Monitor")
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")
scans = threading.BoundedSemaphore(2)
PhotoLimit = 8 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 20_000_000


class Scan(BaseModel):
    geometry: dict
    days: int = Field(90, ge=15, le=730)


class Subscription(BaseModel):
    initData: str = Field(max_length=8192)
    fieldId: str = Field(max_length=80, pattern=r"^[a-zA-Z0-9_-]+$")
    name: str = Field(max_length=80)
    geometry: dict
    language: str = Field(pattern=r"^(ru|uz)$")
    enabled: bool


def setting(name):
    return os.getenv(name, "").strip()


def bot_url():
    value = setting("PUBLIC_APP_URL")
    return value if urlparse(value).scheme == "https" else ""


def webhook_secret():
    token = setting("TELEGRAM_BOT_TOKEN")
    return setting("TELEGRAM_WEBHOOK_SECRET") or (hmac.digest(token.encode(), b"AgroAI webhook", "sha256").hex() if token else "")


telegram_link = ""


@app.on_event("startup")
async def connect_telegram():
    global telegram_link
    token = setting("TELEGRAM_BOT_TOKEN")
    if not token or not bot_url():
        return
    base = f"https://api.telegram.org/bot{token}"
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            me = (await client.get(base + "/getMe")).json()
            if not me.get("ok"):
                return
            hook = (await client.post(base + "/setWebhook", json={
                "url": bot_url().rstrip("/") + "/api/telegram/webhook",
                "secret_token": webhook_secret(), "allowed_updates": ["message"]
            })).json()
            if hook.get("ok"):
                telegram_link = "https://t.me/" + me["result"]["username"]
    except (httpx.HTTPError, ValueError, KeyError):
        return


def safe_match(provided, expected):
    return bool(expected) and hmac.compare_digest(provided.encode(), expected.encode())


def telegram_user(init_data, token):
    pairs = parse_qsl(init_data, keep_blank_values=True)
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate field")
    signed_hash = fields.pop("hash")
    secret = hmac.digest(b"WebAppData", token.encode(), "sha256")
    signed_value = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
    if not safe_match(signed_hash, hmac.digest(secret, signed_value.encode(), "sha256").hex()):
        raise ValueError("invalid signature")
    if not -30 <= time.time() - int(fields["auth_date"]) <= 3600:
        raise ValueError("expired signature")
    user_id = int(json.loads(fields["user"])["id"])
    if user_id <= 0:
        raise ValueError("invalid user")
    return user_id


def rest(path, method="GET", data=None, prefer=None):
    key = setting("SUPABASE_SERVICE_ROLE_KEY")
    headers = {"apikey": key, "Authorization": f"Bearer {key}"}
    if prefer:
        headers["Prefer"] = prefer
    base = setting("SUPABASE_URL").rstrip("/")
    response = httpx.request(method, f"{base}/rest/v1/{path}", headers=headers, json=data, timeout=12)
    response.raise_for_status()
    return response


def telegram_send(chat_id, message, keyboard=None):
    token = setting("TELEGRAM_BOT_TOKEN")
    payload = {"chat_id": chat_id, "text": message}
    if keyboard:
        payload["reply_markup"] = {"inline_keyboard": keyboard}
    result = httpx.post(f"https://api.telegram.org/bot{token}/sendMessage", json=payload, timeout=10)
    if not result.is_success or not result.json().get("ok"):
        raise RuntimeError("telegram delivery")


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(ROOT / "static" / "index.html")


@lru_cache(maxsize=3)
def example_bytes(name):
    url = f"https://huggingface.co/spaces/Praneeth9392/plant-disease-detection/resolve/main/examples/{name}.jpg"
    response = httpx.get(url, follow_redirects=True, timeout=15)
    response.raise_for_status()
    return response.content


@app.get("/api/examples/{name}")
def example_photo(name: str):
    if name not in {"apple-scab", "tomato-healthy", "tomato-late-blight"}:
        raise HTTPException(404)
    try:
        return Response(example_bytes(name), media_type="image/jpeg")
    except httpx.HTTPError as exc:
        raise HTTPException(502, "example_unavailable") from exc


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/config")
def config():
    detector = bool(setting("YOLO_ENDPOINT") or setting("YOLO_MODEL_PATH"))
    name = "YOLO" if detector else MODEL_NAME if setting("AGROAI_LEAF_MODEL_DISABLED") != "1" else ""
    return {
        "photoModel": bool(name),
        "telegramBotUrl": telegram_link,
        "photoModelName": name,
        "photoLeafOnly": name == MODEL_NAME,
        "supabaseUrl": setting("SUPABASE_URL"),
        "supabaseKey": setting("SUPABASE_PUBLISHABLE_KEY"),
        "telegram": bool(setting("TELEGRAM_BOT_TOKEN") and telegram_link
                         and setting("AGROAI_CRON_SECRET") and setting("SUPABASE_SERVICE_ROLE_KEY")
                         and setting("SUPABASE_URL") and bot_url()),
    }


@lru_cache(maxsize=24)
def cached_scan(geometry_json, days, cache_slot):
    return analyze(json.loads(geometry_json), days)


@app.post("/api/scan")
def scan(request: Scan):
    if not scans.acquire(blocking=False):
        raise HTTPException(429, "scan_busy")
    try:
        return cached_scan(json.dumps(request.geometry, sort_keys=True), request.days, int(time.time() // 3600))
    except (ValueError, TypeError, AttributeError, GEOSException) as exc:
        raise HTTPException(422, "invalid_field") from exc
    except (httpx.HTTPError, RuntimeError, OSError, KeyError) as exc:
        raise HTTPException(502, "imagery_unavailable") from exc
    finally:
        scans.release()


@lru_cache(maxsize=1)
def load_yolo(path):
    from ultralytics import YOLO
    return YOLO(path, task="detect")


photo_lock = threading.Lock()


def infer(image):
    endpoint = setting("YOLO_ENDPOINT")
    if endpoint:
        binary = io.BytesIO()
        image.save(binary, format="JPEG", quality=86)
        key = setting("YOLO_ENDPOINT_TOKEN")
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        response = httpx.post(endpoint, files={"image": ("plant.jpg", binary.getvalue(), "image/jpeg")},
                              headers=headers, timeout=25)
        response.raise_for_status()
        return response.json()["detections"]
    with photo_lock:
        result = load_yolo(setting("YOLO_MODEL_PATH")).predict(
            image, device="cpu", conf=0.55, imgsz=640, max_det=25, verbose=False)[0]
        return [{"label": result.names[int(label)], "confidence": float(conf)}
                for label, conf in zip(result.boxes.cls, result.boxes.conf)]


class InvalidPhoto(Exception):
    pass


def check_photo(contents, crop, part):
    try:
        with Image.open(io.BytesIO(contents)) as opened:
            if opened.format not in ("JPEG", "PNG", "WEBP") or min(opened.size) < 96:
                raise InvalidPhoto()
            image = ImageOps.exif_transpose(opened).convert("RGB")
            image.thumbnail((1280, 1280))
    except (ValueError, Image.DecompressionBombError, UnidentifiedImageError, OSError) as exc:
        raise InvalidPhoto() from exc

    model = config()
    name = model["photoModelName"]
    if not model["photoModel"]:
        return {"status": "model_unconfigured", "matches": []}
    if model["photoLeafOnly"]:
        if part != "leaf":
            return {"status": "leaf_only", "matches": [], "model": name}
        matches = classify(image, crop)
    else:
        valid = {}
        for row in infer(image)[:25]:
            label, confidence = str(row["label"])[:120], float(row["confidence"])
            tokens = label.lower().replace("_", " ").replace("-", " ").split()
            if crop in tokens and 0.55 <= confidence <= 1:
                valid[label] = max(valid.get(label, 0), confidence)
        matches = [{"label": label, "confidence": round(score, 3)}
                   for label, score in sorted(valid.items(), key=lambda row: -row[1])[:4]]
    return {"status": "matched" if matches else "unknown", "matches": matches, "model": name}


photo_requests = threading.BoundedSemaphore(2)


@app.post("/api/photo")
async def photo(image: UploadFile = File(...), crop: str = "apple", part: str = "leaf"):
    try:
        if crop not in {"apple", "grape", "tomato", "strawberry"}:
            raise HTTPException(422, "invalid_crop")
        if part not in {"leaf", "fruit", "stem"}:
            raise HTTPException(422, "invalid_part")
        contents = await image.read(PhotoLimit + 1)
    finally:
        await image.close()
    if len(contents) > PhotoLimit:
        raise HTTPException(413, "photo_too_large")
    if not photo_requests.acquire(blocking=False):
        raise HTTPException(429, "photo_busy")
    try:
        return await run_in_threadpool(check_photo, contents, crop, part)
    except InvalidPhoto as exc:
        raise HTTPException(422, "invalid_photo") from exc
    except Exception as exc:
        raise HTTPException(502, "model_unavailable") from exc
    finally:
        photo_requests.release()


@app.post("/api/telegram/webhook")
def webhook(update: dict = Body(...), x_telegram_bot_api_secret_token: str = Header(default="")):
    if not safe_match(x_telegram_bot_api_secret_token, webhook_secret()):
        raise HTTPException(403, "forbidden")
    message = update.get("message") or {}
    chat = message.get("chat") or {}
    if chat.get("type") != "private" or not bot_url():
        return {"ok": True}
    if message.get("text", "").split()[:1] == ["/start"]:
        telegram_send(chat["id"], "Откройте карту AgroAI / AgroAI xaritasini oching",
                      [[{"text": "AgroAI", "web_app": {"url": bot_url()}}]])
    elif "photo" in message:
        telegram_send(chat["id"], "Загрузите фото в AgroAI / Suratni AgroAI ilovasiga yuklang",
                      [[{"text": "AgroAI", "web_app": {"url": bot_url()}}]])
    return {"ok": True}


@app.post("/api/telegram/subscription")
def subscription(data: Subscription):
    if not config()["telegram"]:
        raise HTTPException(503, "telegram_unconfigured")
    try:
        chat_id = telegram_user(data.initData, setting("TELEGRAM_BOT_TOKEN"))
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(403, "open_in_telegram") from exc
    try:
        if data.enabled:
            project(data.geometry)
            rest("agroai_subscriptions?on_conflict=chat_id,field_id", "POST",
                 {"chat_id": chat_id, "field_id": data.fieldId, "name": data.name,
                  "geometry": data.geometry, "language": data.language},
                 "resolution=merge-duplicates")
        else:
            filters = urlencode({"chat_id": f"eq.{chat_id}", "field_id": f"eq.{data.fieldId}"})
            rest(f"agroai_subscriptions?{filters}", "DELETE")
    except (ValueError, TypeError, AttributeError, GEOSException) as exc:
        raise HTTPException(422, "invalid_field") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, "sync_unavailable") from exc
    return {"enabled": data.enabled}


@app.get("/api/telegram/subscriptions")
def subscriptions(x_telegram_init_data: str = Header(default="")):
    if not config()["telegram"]:
        raise HTTPException(503, "telegram_unconfigured")
    try:
        chat_id = telegram_user(x_telegram_init_data, setting("TELEGRAM_BOT_TOKEN"))
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(403, "open_in_telegram") from exc
    try:
        rows = rest(f"agroai_subscriptions?chat_id=eq.{chat_id}&select=field_id").json()
    except httpx.HTTPError as exc:
        raise HTTPException(502, "sync_unavailable") from exc
    return {"fields": [row["field_id"] for row in rows]}


job_lock = threading.Lock()


@app.post("/api/jobs/scan")
def scheduled_scan(x_agroai_cron_secret: str = Header(default="")):
    if not safe_match(x_agroai_cron_secret, setting("AGROAI_CRON_SECRET")):
        raise HTTPException(403, "forbidden")
    if not config()["telegram"]:
        raise HTTPException(503, "telegram_unconfigured")
    if not job_lock.acquire(blocking=False):
        raise HTTPException(409, "job_busy")
    try:
        try:
            rows = rest("agroai_subscriptions?select=*&order=chat_id,field_id").json()
        except httpx.HTTPError as exc:
            raise HTTPException(502, "sync_unavailable") from exc
        sent, errors = 0, 0
        for row in rows:
            try:
                report = scan(Scan(geometry=row["geometry"]))
                alert = report["alert"]
                if not alert or alert["date"] == row["last_alert_date"]:
                    continue
                lon, lat = alert["coordinates"]
                text = (f"{row['name']} • {alert['zone']}\n"
                        f"{alert['metric'].upper()} −{alert['drop']:.0%} ({alert['date']})\n"
                        f"{lat:.5f}, {lon:.5f}\n")
                text += ("Осмотрите растения в этой зоне и сделайте фото." if row["language"] == "ru"
                         else "Shu zonadagi o‘simliklarni tekshiring va suratga oling.")
                telegram_send(row["chat_id"], text,
                              [[{"text": "AgroAI", "web_app": {"url": bot_url()}}]])
                filters = urlencode({"chat_id": f"eq.{row['chat_id']}", "field_id": f"eq.{row['field_id']}"})
                rest(f"agroai_subscriptions?{filters}", "PATCH", {"last_alert_date": alert["date"]})
                sent += 1
            except (HTTPException, httpx.HTTPError, RuntimeError, ValueError, KeyError):
                errors += 1
        return {"checked": len(rows), "sent": sent, "errors": errors}
    finally:
        job_lock.release()
