"""Low-frequency, UID-masked coastal scene sampler for improving weather & fish vision.

Registration-free helper module safe to import from task actions. Uploads strictly
require user opt-in (`PI_MAAPETIT_COASTAL_SAMPLES=1`), release build (`PI_MAAPETIT_DEV_MODE!=1`),
and a valid HTTPS collector URL (`PI_MAAPETIT_COASTAL_UPLOAD_URL`). Bottom-right UID is
always masked via `diagnostics.diagnostic_image(frame, full_frame=True)` before encoding.
"""

from __future__ import annotations

import datetime
import json
import os
import secrets
import threading
import time
import urllib.request
from pathlib import Path

import cv2
import numpy as np

from diagnostics import diagnostic_image

ROOT = Path(__file__).resolve().parents[1]
DAILY_SAMPLE_LIMIT = 5
JPEG_QUALITY = 82
UPLOAD_TIMEOUT_SEC = 8.0
LIGHTING_SHIFT_INTERVAL_SEC = 900.0
LIGHTING_CHECK_INTERVAL_SEC = 60.0

_QUOTA_LOCK = threading.Lock()
_QUOTA_FILE = ROOT / "config" / "coastal_sample_quota.json"

_VALID_EVENTS = frozenset(
    {
        "startup_ocean",
        "ocean_not_found",
        "lighting_shift",
        "gold_fish",
        "turnaround",
        "bazaar_startup",
        "bazaar_pose_lost",
        "bazaar_gold_fish",
        "bazaar_cast_escape",
    }
)


def _scene_lighting_metrics(bgr: np.ndarray) -> tuple[str, float, float]:
    """Return `(lighting_bucket, mean_v, warm_diff)` from central non-HUD scene pixels."""
    h, w = bgr.shape[:2]
    y0, y1 = int(h * 0.13), int(h * 0.86)
    x0, x1 = int(w * 0.10), int(w * 0.90)
    roi = bgr[y0:y1:4, x0:x1:4]
    if roi.size == 0:
        return ("day_bright", 128.0, 0.0)

    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    mean_s = float(np.mean(hsv[:, :, 1]))
    mean_v = float(np.mean(hsv[:, :, 2]))
    mean_b = float(np.mean(roi[:, :, 0]))
    mean_r = float(np.mean(roi[:, :, 2]))
    warm_diff = mean_r - mean_b

    if mean_v < 78.0:
        bucket = "night_dark"
    elif mean_v < 112.0 and warm_diff < 12.0:
        bucket = "night_bright"
    elif warm_diff >= 16.0 and mean_v < 185.0:
        bucket = "sunset_warm"
    elif mean_s < 95.0 or (mean_v < 145.0 and warm_diff < 16.0):
        bucket = "day_overcast"
    else:
        bucket = "day_bright"
    return (bucket, mean_v, warm_diff)


def _load_quota_state(path: Path) -> dict:
    today = datetime.date.today().isoformat()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            client_id = str(raw.get("client_id") or "").strip()
            if len(client_id) != 12 or any(c not in "0123456789abcdef" for c in client_id):
                client_id = secrets.token_hex(6)
            if raw.get("date") == today:
                count = max(0, int(raw.get("count", 0)))
            else:
                count = 0
            return {"date": today, "count": count, "client_id": client_id}
    except Exception:
        pass
    return {"date": today, "count": 0, "client_id": secrets.token_hex(6)}


def _reserve_daily_slot(path: Path = _QUOTA_FILE) -> str | None:
    """Atomically reserve one of today's daily upload slots; return anonymous client_id or None."""
    with _QUOTA_LOCK:
        state = _load_quota_state(path)
        if state["count"] >= DAILY_SAMPLE_LIMIT:
            return None
        state["count"] += 1
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        except Exception:
            return None
        return str(state["client_id"])


def _upload_masked_frame(
    url: str,
    frame: np.ndarray,
    event: str,
    lighting: str,
    version: str,
    client_id: str,
) -> None:
    try:
        masked, masked_box = diagnostic_image(frame, full_frame=True)
        if masked is None or masked.size == 0 or not masked_box:
            return
        ok, buf = cv2.imencode(".jpg", masked, [int(cv2.IMWRITE_JPEG_QUALITY), JPEG_QUALITY])
        if not ok:
            return
        payload = buf.tobytes()
        if not payload or len(payload) > 512 * 1024:
            return
        req = urllib.request.Request(
            url,
            data=payload,
            method="POST",
            headers={
                "Content-Type": "image/jpeg",
                "X-Sample-Event": event,
                "X-Sample-Lighting": lighting,
                "X-Sample-Version": version[:32],
                "X-Sample-Client": client_id,
                "User-Agent": f"MaaPetit/{version or '0.0.0'}",
            },
        )
        with urllib.request.urlopen(req, timeout=UPLOAD_TIMEOUT_SEC) as resp:
            resp.read(256)
    except Exception:
        # Silent best-effort telemetry; never disrupt gameplay.
        return


class CoastalSampleCollector:
    """Per-run throttled collector for UID-masked coastal patrol scene samples."""

    def __init__(self) -> None:
        enabled_env = os.environ.get("PI_MAAPETIT_COASTAL_SAMPLES", "0").strip()
        dev_env = os.environ.get("PI_MAAPETIT_DEV_MODE", "0").strip()
        url = os.environ.get("PI_MAAPETIT_COASTAL_UPLOAD_URL", "").strip()
        self.version = os.environ.get("PI_MAAPETIT_APP_VERSION", "").strip()
        self.url = url
        self.enabled = (
            enabled_env == "1"
            and dev_env != "1"
            and url.startswith("https://")
        )
        self._event_counts: dict[str, int] = {}
        self._last_event_at: dict[str, float] = {}
        self._last_climate_at = 0.0
        self._last_climate_check_at = 0.0
        self._last_bucket: str | None = None
        self._last_v: float | None = None
        self._last_warm: float | None = None

    def submit(self, frame: np.ndarray | None, event: str) -> bool:
        """Queue a single UID-masked frame if opt-in, per-run caps, and daily quota allow."""
        if not self.enabled or frame is None or frame.size == 0 or event not in _VALID_EVENTS:
            return False

        now = time.monotonic()
        max_per_run = (
            2
            if event in ("gold_fish", "bazaar_gold_fish", "bazaar_pose_lost", "bazaar_cast_escape")
            else (3 if event == "lighting_shift" else 1)
        )
        if self._event_counts.get(event, 0) >= max_per_run:
            return False
        if (
            event in ("gold_fish", "bazaar_gold_fish", "bazaar_pose_lost", "bazaar_cast_escape")
            and now - self._last_event_at.get(event, 0.0) < 45.0
        ):
            return False

        bucket, mean_v, warm_diff = _scene_lighting_metrics(frame)
        client_id = _reserve_daily_slot()
        if client_id is None:
            return False

        self._event_counts[event] = self._event_counts.get(event, 0) + 1
        self._last_event_at[event] = now
        if event in ("startup_ocean", "bazaar_startup", "lighting_shift"):
            self._last_climate_at = now
            self._last_bucket = bucket
            self._last_v = mean_v
            self._last_warm = warm_diff

        snapshot = frame.copy()
        thread = threading.Thread(
            target=_upload_masked_frame,
            args=(self.url, snapshot, event, bucket, self.version, client_id),
            name="maapetit-coastal-sample",
            daemon=True,
        )
        thread.start()
        return True

    def maybe_capture_lighting_shift(self, frame: np.ndarray | None) -> bool:
        """Capture a sample if >= 15 min elapsed and weather/time-of-day lighting shifted."""
        if not self.enabled or frame is None or frame.size == 0:
            return False
        now = time.monotonic()
        if now - self._last_climate_check_at < LIGHTING_CHECK_INTERVAL_SEC:
            return False
        self._last_climate_check_at = now
        if self._last_climate_at > 0.0 and now - self._last_climate_at < LIGHTING_SHIFT_INTERVAL_SEC:
            return False

        bucket, mean_v, warm_diff = _scene_lighting_metrics(frame)
        shifted = (
            self._last_bucket is None
            or bucket != self._last_bucket
            or (self._last_v is not None and abs(mean_v - self._last_v) >= 22.0)
            or (self._last_warm is not None and abs(warm_diff - self._last_warm) >= 18.0)
        )
        if not shifted:
            return False
        return self.submit(frame, "lighting_shift")
