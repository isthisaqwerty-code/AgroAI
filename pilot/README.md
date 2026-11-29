# AgroAI Field Monitor

A Russian and Uzbek pilot for mapping fields near Tashkent, screening them with Sentinel‑2, and keeping a photo scouting journal. Select **Сад · Зангиата** to explore an illustrative report, then click **Получить снимки** to request an actual scan. Draw a boundary or import a single Polygon GeoJSON to work with your own field. The example field is illustrative and browser journal entries for the example reset on reload.

## Run locally

From this folder, use Python 3.12.

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

Open http://127.0.0.1:8000. On Windows activate with `.venv\Scripts\activate`. Map tiles and live scans require internet. The field geometry is sent to the Earth Search catalog during a scan. Field boundaries and journal entries otherwise live in the browser until you explicitly sync them. The app does not store photo files. When inference is connected, a resized image is sent to that configured model.

## Satellite method

- Draw the field perimeter. The backend applies a 10 m interior buffer. The area limit is 10,000 km² and the oriented bounding rectangle can be up to 100 km per side in the local UTM projection. The grid starts at 20 m and doubles its spacing until it fits within 512 by 512 cells. A 100 km axis-aligned square uses a 320 m grid. At regional scale the result is a sampled overview.
- Earth Search provides Sentinel‑2 L2A assets. The backend reads the field footprint, masks cloud, shadow, water and other excluded SCL classes, and reports NDVI `(B08−B04)/(B08+B04)` and NDMI `(B08−B11)/(B08+B11)`. The guide calls the NIR/SWIR index NDWI. NDMI reflects canopy moisture conditions and cannot measure soil moisture directly.
- A usable field or zone observation must have at least eight valid pixels and 60% coverage. Each observation mosaics intersecting Sentinel‑2 tiles from the same UTC date. The backend samples up to 12 dates for grids at 20–40 m and up to four spread across the available history for coarser grids. A zone needs four qualifying readings including the latest field observation. A decline of at least 10% from the median of up to six previous positive-baseline readings opens a scouting alert. Zone boundaries are spatial grid intersections, so a zone ID is independent of farm row numbering.
- The starting rule is the guide’s threshold. Seasonal baselines, trained LightGBM/XGBoost ranking, and agronomic validation need field labels. Record the visit outcome before treating a signal as evidence of crop stress.

## Connect optional services

### Render

Deploy as a Python web service using the repository Blueprint. For a manual service, use `pip install -r pilot/requirements.txt` and `uvicorn app:app --app-dir pilot --host 0.0.0.0 --port $PORT`. Configure HTTPS on the host and keep credentials in environment variables. A service with one worker uses a two-scan concurrency limit. Set a 5-day scheduler to invoke the protected job below if Telegram is enabled.

### Supabase

Apply `supabase/001_agroai.sql` once in a dedicated AgroAI project. Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` to expose email/password sign-in and explicit sync. Enable email/password sign-in and set the canonical redirect URL in Supabase. Row-level security scopes field state to the signed-in account. Sync merges local and remote fields and scouting entries, and the newest field edit wins. Signed-in accounts use separate local workspaces. To move a boundary from the guest workspace into an account, export its GeoJSON, sign in and import the file.

### Telegram

Set `PUBLIC_APP_URL` (the HTTPS origin), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `AGROAI_CRON_SECRET`, and `SUPABASE_SERVICE_ROLE_KEY` on the server. Register `/api/telegram/webhook` with Bot API `setWebhook`, passing the matching secret token and limiting updates to `message`. Send `/start` in a private chat, open the map, create a field, and opt into alerts. A recurring scheduler should POST `/api/jobs/scan` with the matching `X-AgroAI-Cron-Secret` header. The scheduler should retry requests that return errors. Telegram's send API does not support idempotency keys, so a retry after delivery and before recording the date can repeat an alert. The endpoint is intended for a small pilot and should run with one worker.

### Kaggle and YOLO

Kaggle is for training and evaluation. Use a four-crop working scope (apple, grape, tomato, strawberry), then train only on supported labels. A PlantVillage-style classification dataset uses image-level labels, while detection requires bounding box annotations. Before splitting, group images by farm and collection session so near-duplicates and images of the same plants stay in the same partition. Keep at least one real farm as a held-out test set and include images of unrelated crops, non-disease damage and poor-quality frames in the unknown-class evaluation. Report per-class metrics and coverage alongside model confidence.

For local detection install `ultralytics` and `onnxruntime` separately, export reviewed weights with `yolo export model=best.pt format=onnx imgsz=640`, and set `YOLO_MODEL_PATH` to the exported model. For a hosted model, set `YOLO_ENDPOINT` and an optional `YOLO_ENDPOINT_TOKEN`. The endpoint accepts multipart `image` and returns a JSON object such as `{"detections":[{"label":"apple scab","confidence":0.87}]}`. Include the English crop name in each model class label. The UI reports low-confidence or out-of-scope cases as unknown. Unconfigured installations support manual notes and report the unavailable model. The default CPU classifier downloads a checksum-verified MobileNetV2 ONNX checkpoint from m3r1al/verdant-plant-model, derived from linkanjarad’s PlantVillage checkpoint. It classifies leaves only. The selected crop must match the global top class. Scores below 0.70 or top-two margins below 0.15 return unknown. Field accuracy requires independent validation.


## Public CPU models

Tomato leaf uploads use the bundled YOLOv8 detection export from peachfawn/yolov8-plant-disease-Better, pinned at revision 371662c5acfd79e31206d6041a99e5257c28c3a5. The original detector includes pepper and potato classes, while the application enables tomato screening. Bounding boxes are normalized to the oriented uploaded image. The four binary artifact parts are assembled atomically and SHA-256 checked before inference. The export metadata carries the upstream Ultralytics AGPL-3.0 license. Two public examples verify the inference contract. Independent farm accuracy remains to be measured.

The profile's sensor panel accepts an UTF-8 CSV up to 2 MB with Time and either Humidity or Soil_Moisture. Time must include a time zone. At least 48 hourly values and 80% context coverage are required. Select percent, fraction or raw sensor units explicitly. The API returns six hourly forecasts and P10/P50/P90 quantiles. Older files are labeled historical. Public sktime/chronos2-onnx-int8 is an unofficial quantized export of amazon/chronos-2, with Apache-2.0 licensing. It runs through ONNX Runtime and downloads without credentials. Model sessions are shared under a lock and replaced to limit memory.

Confirmed GPS inspections and up to eight recent feature snapshots per field are saved locally, then uploaded only by the existing Sync action. Outcomes are explicitly supplied by the observer. Export the journal JSON and run `python train_risk.py agroai-inspections.json --output models/tile-risk.cbm` from pilot. Training requires confirmed examples with both outcomes on training and held-out farms across a time cutoff. A candidate must improve holdout recall@5 over the saved rule scores before it is saved. The generated checkpoint and JSON manifest are deployed together. With no accepted checkpoint the interface reports collection of labels. No trained risk model is bundled with this release.
