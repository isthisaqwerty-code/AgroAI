import hashlib
import hmac
import io
import json
import math
import os
import threading
import time
from functools import lru_cache
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse

import httpx
from fastapi.middleware.cors import CORSMiddleware
from fastapi import Body, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field
from shapely.errors import GEOSException
from starlette.concurrency import run_in_threadpool

from leaf_model import MODEL_NAME, classify_with_score
from satellite import analyze, preview_tiles, project
from analysis_tiles import MAX_CELLS, TileError
from sensor_forecast import forecast as sensor_prediction, SensorError
from risk_model import features as tile_features, rank as rank_tiles
from tomato_model import detect as detect_tomato

ROOT = Path(__file__).resolve().parent
app = FastAPI(title="AgroAI Field Monitor")
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"https://[a-z0-9-]+\.netlify\.app",
    expose_headers=["Retry-After"],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-Telegram-Init-Data"],
)
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")
scans = threading.BoundedSemaphore(2)
PhotoLimit = 8 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 20_000_000


class TileGrid(BaseModel):
    geometry: dict
    tileMeters: int = Field(0, ge=0, le=25000, strict=True)


class Scan(TileGrid):
    tileIds: list[str] | None = Field(None, min_length=1, max_length=MAX_CELLS)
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
                "secret_token": webhook_secret(), "allowed_updates": ["message", "callback_query"]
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


def alert_store(action, **item):
    key = setting("SUPABASE_PUBLISHABLE_KEY")
    url = setting("SUPABASE_URL").rstrip("/") + "/rest/v1/rpc/agroai_alert_worker"
    response = httpx.post(url, headers={"apikey": key}, json={
        "secret": setting("AGROAI_CRON_SECRET"), "action": action, "item": item
    }, timeout=12)
    response.raise_for_status()
    return response.json()


def telegram_send(chat_id, message, keyboard=None, reply_to=None):
    token = setting("TELEGRAM_BOT_TOKEN")
    payload = {"chat_id": chat_id, "text": message}
    if reply_to is not None:
        payload["reply_parameters"] = {"message_id": reply_to}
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



sensor_jobs = threading.BoundedSemaphore(1)


@app.post("/api/sensor/forecast")
async def sensor_forecast(target: str = "Soil_Moisture", units: str = "raw", file: UploadFile = File(...)):
    if not sensor_jobs.acquire(blocking=False):
        raise HTTPException(429, "model_busy")
    try:
        contents = await file.read(2 * 1024 * 1024 + 1)
        if len(contents) > 2 * 1024 * 1024:
            raise HTTPException(413, "sensor_limit")
        return await run_in_threadpool(sensor_prediction, contents, target, units)
    except SensorError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (httpx.HTTPError, OSError, RuntimeError) as exc:
        raise HTTPException(503, "sensor_unavailable", headers={"Retry-After": "15"}) from exc
    finally:
        await file.close()
        sensor_jobs.release()


class RiskObservation(BaseModel):
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    ndvi: float = Field(ge=-1, le=1, allow_inf_nan=False)
    ndmi: float = Field(ge=-1, le=1, allow_inf_nan=False)
    coverage: float = Field(ge=0, le=1, allow_inf_nan=False)


class RiskZone(BaseModel):
    id: str = Field(max_length=32)
    history: list[RiskObservation] = Field(max_length=32)


class RiskWeather(BaseModel):
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    temp: float | None = Field(default=None, ge=-100, le=70, allow_inf_nan=False)
    rain: float | None = Field(default=None, ge=0, le=2000, allow_inf_nan=False)


class RiskRequest(BaseModel):
    zones: list[RiskZone] = Field(max_length=MAX_CELLS)
    crop: str = Field(max_length=32)
    weather: list[RiskWeather] = Field(default_factory=list, max_length=730)


@app.post("/api/risk")
def risk_report(request: RiskRequest):
    from datetime import datetime, timezone
    as_of = datetime.now(timezone.utc).isoformat()
    zones = [zone.model_dump() for zone in request.zones]
    weather = [row.model_dump() for row in request.weather]
    try:
        result = rank_tiles(zones, request.crop, as_of, weather)
        result["asOf"] = as_of
        result["features"] = {zone["id"]: tile_features(zone["history"], request.crop, as_of, weather)
                              for zone in zones}
        # JSON has no representation of NaN.
        result["features"] = {key: [None if isinstance(value, float) and not math.isfinite(value) else value
                                    for value in row] if row is not None else None
                              for key, row in result["features"].items()}
        return result
    except (ValueError, KeyError) as exc:
        raise HTTPException(422, "risk_invalid") from exc
    except (RuntimeError, OSError, ImportError) as exc:
        raise HTTPException(503, "risk_unavailable") from exc


@app.get("/api/config")
def config():
    detector = bool(setting("YOLO_ENDPOINT") or setting("YOLO_MODEL_PATH"))
    name = "YOLO" if detector else MODEL_NAME if setting("AGROAI_LEAF_MODEL_DISABLED") != "1" else ""
    return {
        "photoModel": bool(name),
        "tomatoDetector": ((ROOT / "models" / "tomato-yolov8.onnx").is_file()
                           or (ROOT / "models" / "tomato-yolov8.onnx.part0").is_file()),
        "sensorForecast": True,
        "riskLabels": True,
        "telegramBotUrl": telegram_link,
        "photoModelName": name,
        "photoLeafOnly": name == MODEL_NAME,
        "supabaseUrl": setting("SUPABASE_URL"),
        "supabaseKey": setting("SUPABASE_PUBLISHABLE_KEY"),
        "telegram": bool(setting("TELEGRAM_BOT_TOKEN") and telegram_link
                         and setting("AGROAI_CRON_SECRET") and setting("SUPABASE_PUBLISHABLE_KEY")
                         and setting("SUPABASE_URL") and bot_url()),
    }


@lru_cache(maxsize=24)
def cached_scan(geometry_json, days, cache_slot, tile_meters=0, tile_ids=None):
    return analyze(json.loads(geometry_json), days, tile_meters, tile_ids)


@app.post("/api/tiles")
def tile_preview(request: TileGrid):
    if not scans.acquire(blocking=False):
        raise HTTPException(429, "scan_busy")
    try:
        return preview_tiles(request.geometry, request.tileMeters)
    except TileError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (ValueError, TypeError, AttributeError, GEOSException) as exc:
        raise HTTPException(422, "invalid_field") from exc
    finally:
        scans.release()


@app.post("/api/scan")
def scan(request: Scan):
    if not scans.acquire(blocking=False):
        raise HTTPException(429, "scan_busy")
    try:
        return cached_scan(json.dumps(request.geometry, sort_keys=True), request.days, int(time.time() // 3600),
                           request.tileMeters, tuple(sorted(request.tileIds)) if request.tileIds is not None else None)
    except TileError as exc:
        raise HTTPException(422, str(exc)) from exc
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
    if crop == "tomato" and part == "leaf" and model["tomatoDetector"]:
        return detect_tomato(image)
    name = model["photoModelName"]
    if not model["photoModel"]:
        return {"status": "model_unconfigured", "matches": []}
    if model["photoLeafOnly"]:
        if part != "leaf":
            return {"status": "leaf_only", "matches": [], "model": name}
        matches, confidence = classify_with_score(image, crop)
    else:
        valid = {}
        for row in infer(image)[:25]:
            label, confidence = str(row["label"])[:120], float(row["confidence"])
            tokens = label.lower().replace("_", " ").replace("-", " ").split()
            if crop in tokens and 0.55 <= confidence <= 1:
                valid[label] = max(valid.get(label, 0), confidence)
        matches = [{"label": label, "confidence": round(score, 3)}
                   for label, score in sorted(valid.items(), key=lambda row: -row[1])[:4]]
        confidence = matches[0]["confidence"] if matches else None
    return {"confidence": confidence, "status": "matched" if matches else "unknown", "matches": matches, "model": name}


photo_requests = threading.BoundedSemaphore(2)


@app.post("/api/photo")
async def photo(image: UploadFile = File(...), crop: str = "apple", part: str = "leaf"):
    try:
        if crop not in {"apple", "grape", "tomato", "strawberry", "cherry", "peach"}:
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
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 503:
            delay = exc.response.headers.get("Retry-After", "5")
            raise HTTPException(503, "model_loading", headers={"Retry-After": delay}) from exc
        raise HTTPException(502, "model_unavailable") from exc
    except InvalidPhoto as exc:
        raise HTTPException(422, "invalid_photo") from exc
    except Exception as exc:
        raise HTTPException(502, "model_unavailable") from exc
    finally:
        photo_requests.release()


CROP_BUTTONS = {"apple": ("Яблоня", "Olma"), "grape": ("Виноград", "Uzum"),
                "tomato": ("Томат", "Pomidor"), "strawberry": ("Клубника", "Qulupnay"),
                "cherry": ("Вишня / черешня", "Gilos"), "peach": ("Персик", "Shaftoli")}


def chat_photo_result(callback):
    prompt = callback.get("message") or {}
    chat = prompt.get("chat", {})
    crop = callback.get("data", "").removeprefix("leaf:")
    user = callback.get("from", {})
    if chat.get("type") != "private" or chat.get("id") != user.get("id") or crop not in CROP_BUTTONS:
        return
    uz = user.get("language_code", "").startswith("uz")
    base = "https://api.telegram.org/bot" + setting("TELEGRAM_BOT_TOKEN")
    httpx.post(base + "/answerCallbackQuery", json={"callback_query_id": callback["id"]}, timeout=8)
    photos = prompt.get("reply_to_message", {}).get("photo", [])
    result = "Отправьте фото листа ещё раз." if not uz else "Barg suratini yana yuboring."
    if photos and photo_requests.acquire(blocking=False):
        try:
            file = httpx.post(base + "/getFile", json={"file_id": photos[-1]["file_id"]}, timeout=10)
            file.raise_for_status()
            path = file.json()["result"]["file_path"]
            with httpx.stream("GET", base.replace("/bot", "/file/bot") + "/" + path, timeout=15) as response:
                response.raise_for_status()
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > PhotoLimit:
                        raise InvalidPhoto()
            prediction = check_photo(bytes(data), crop, "leaf")
            if prediction["matches"]:
                match = prediction["matches"][0]
                prefix = "Возможное совпадение" if not uz else "Taxminiy moslik"
                result = f"{prefix}: {match['label']} ({match['confidence']:.0%})."
            else:
                result = ("Уверенного совпадения нет. Снимите один лист крупнее при дневном свете."
                          if not uz else "Ishonchli moslik topilmadi. Bitta bargni kunduzgi yorug‘likda yaqindan suratga oling.")
        except Exception:
            result = "Не удалось проверить фото. Попробуйте ещё раз." if not uz else "Surat tekshirilmadi. Qayta urinib ko‘ring."
        finally:
            photo_requests.release()
    elif photos:
        telegram_send(chat["id"], "Модель занята. Нажмите на культуру ещё раз." if not uz else "Model band. Ekin tugmasini yana bosing.")
        return
    httpx.post(base + "/editMessageText", json={"chat_id": chat["id"], "message_id": prompt["message_id"],
               "text": result}, timeout=10).raise_for_status()


@app.post("/api/telegram/webhook")
def webhook(update: dict = Body(...), x_telegram_bot_api_secret_token: str = Header(default="")):
    if not safe_match(x_telegram_bot_api_secret_token, webhook_secret()):
        raise HTTPException(403, "forbidden")
    if update.get("callback_query"):
        chat_photo_result(update["callback_query"])
        return {"ok": True}
    message = update.get("message") or {}
    chat = message.get("chat") or {}
    if chat.get("type") != "private" or not bot_url():
        return {"ok": True}
    uz = message.get("from", {}).get("language_code", "").startswith("uz")
    if message.get("photo"):
        buttons = [{"text": labels[int(uz)], "callback_data": "leaf:" + crop}
                   for crop, labels in CROP_BUTTONS.items()]
        telegram_send(chat["id"], "Какое растение на фото?" if not uz else "Suratda qaysi ekin?",
                      [buttons[i:i+2] for i in range(0, len(buttons), 2)], reply_to=message["message_id"])
    else:
        telegram_send(chat["id"], "Отправьте фото одного листа для проверки или откройте карту участка."
                      if not uz else "Tekshirish uchun bitta barg suratini yuboring yoki maydon xaritasini oching.",
                      [[{"text": "Карта участка" if not uz else "Maydon xaritasi", "web_app": {"url": bot_url()}}]])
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
            alert_store("enable", chat_id=chat_id, field_id=data.fieldId, name=data.name,
                        geometry=data.geometry, language=data.language)
        else:
            alert_store("disable", chat_id=chat_id, field_id=data.fieldId)
    except (ValueError, TypeError, AttributeError, GEOSException) as exc:
        raise HTTPException(422, "invalid_field") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, "sync_unavailable") from exc
    return {"enabled": data.enabled}


@app.get("/api/telegram/me")
def telegram_identity(x_telegram_init_data: str = Header(default="")):
    token = setting("TELEGRAM_BOT_TOKEN")
    if not token:
        raise HTTPException(503, "telegram_unconfigured")
    try:
        return {"id": str(telegram_user(x_telegram_init_data, token))}
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(403, "open_in_telegram") from exc


@app.get("/api/telegram/subscriptions")
def subscriptions(x_telegram_init_data: str = Header(default="")):
    if not config()["telegram"]:
        raise HTTPException(503, "telegram_unconfigured")
    try:
        chat_id = telegram_user(x_telegram_init_data, setting("TELEGRAM_BOT_TOKEN"))
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(403, "open_in_telegram") from exc
    try:
        rows = alert_store("mine", chat_id=chat_id)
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
            rows = alert_store("all")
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
                alert_store("delivered", chat_id=row["chat_id"], field_id=row["field_id"], date=alert["date"])
                sent += 1
            except (HTTPException, httpx.HTTPError, RuntimeError, ValueError, KeyError):
                errors += 1
        return {"checked": len(rows), "sent": sent, "errors": errors}
    finally:
        job_lock.release()
