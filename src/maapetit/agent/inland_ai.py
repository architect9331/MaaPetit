"""Registration-free ONNX inland lake & white-line semantic segmenter for 《星布谷地》(Petit Planet).

Runs pure-CPU ONNX inference with zero extra Python dependencies by reusing
MaaFramework's bundled ONNX Runtime shared library via `ort_ctypes` (with
automatic fallback to OpenCV's `cv2.dnn` CPU backend):

`InlandSegmenterAI` (`resource/model/inland/inland_seg.onnx`, MobileNetV2-FPN 320x192):
  - class 0: land / grass / soil / cliffs / trees / buildings / HUD
  - class 1: white_line (耕种土路 + 绿茵场 white route ribbon across day/dusk/night/shadows)
  - class 2: inland_water (inland lakes, ponds, and rivers across day/snow/dusk/sunset/night)
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import threading

import cv2
import numpy as np

from maapetit.agent.coastal_ai import _OnnxNet, _infer_net, _load_onnx_net, _net_backend_name
from maapetit.agent.daily.runtime import RESOURCE
from maapetit.agent.img_types import Frame
from maapetit.agent.ort_ctypes import OrtCtypesSession

INLAND_SEG_MODEL_PATH = RESOURCE / "model" / "inland" / "inland_seg.onnx"
_INLAND_SEG_INPUT_W = 320
_INLAND_SEG_INPUT_H = 192


@dataclass(frozen=True)
class InlandSegResult:
    white_line_mask: Frame
    water_mask: Frame
    white_line_px: int
    water_px: int


class InlandSegmenterAI:
    """Thread-safe MobileNetV2-FPN inland semantic segmenter (`land / white_line / inland_water`)."""

    def __init__(
        self,
        model_path: Path = INLAND_SEG_MODEL_PATH,
        *,
        input_w: int = _INLAND_SEG_INPUT_W,
        input_h: int = _INLAND_SEG_INPUT_H,
        prefer_ort: bool = True,
    ) -> None:
        self.model_path = Path(model_path)
        self.input_w = int(input_w)
        self.input_h = int(input_h)
        self._lock = threading.Lock()
        self._net: _OnnxNet | None = _load_onnx_net(
            self.model_path,
            prefer_ort=prefer_ort,
            warmup_shape=(1, 3, self.input_h, self.input_w),
        )

    @property
    def ready(self) -> bool:
        return self._net is not None

    @property
    def backend(self) -> str:
        return _net_backend_name(self._net)

    def close(self) -> None:
        with self._lock:
            net = self._net
            self._net = None
        if isinstance(net, OrtCtypesSession):
            net.close()

    def segment(
        self,
        bgr: Frame,
        *,
        white_line_thr: float = 0.45,
        water_thr: float = 0.50,
    ) -> InlandSegResult | None:
        if self._net is None or bgr.size == 0:
            return None

        h, w = bgr.shape[:2]
        small = cv2.resize(bgr, (self.input_w, self.input_h), interpolation=cv2.INTER_AREA)
        blob = cv2.dnn.blobFromImage(
            small, 1.0 / 255.0, (self.input_w, self.input_h), swapRB=True, crop=False
        )
        with self._lock:
            net = self._net
            if net is None:
                return None
            out = _infer_net(net, blob)

        logits = out[0] if out.ndim == 4 else out  # (3, H, W)
        logits = logits - np.max(logits, axis=0, keepdims=True)
        ex = np.exp(logits)
        probs = ex / np.sum(ex, axis=0, keepdims=True)

        wl_s = (probs[1] >= float(white_line_thr)).astype(np.uint8) * 255
        wa_s = (probs[2] >= float(water_thr)).astype(np.uint8) * 255

        k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        wa_s = cv2.morphologyEx(wa_s, cv2.MORPH_OPEN, k3)

        wl_full = cv2.resize(wl_s, (w, h), interpolation=cv2.INTER_NEAREST)
        wa_full = cv2.resize(wa_s, (w, h), interpolation=cv2.INTER_NEAREST)
        return InlandSegResult(
            white_line_mask=wl_full,
            water_mask=wa_full,
            white_line_px=int(np.count_nonzero(wl_full)),
            water_px=int(np.count_nonzero(wa_full)),
        )


_inland_seg_lock = threading.Lock()
_inland_seg_singleton: InlandSegmenterAI | None = None
_inland_seg_init_attempted: bool = False


def get_inland_segmenter() -> InlandSegmenterAI | None:
    """Return the shared `InlandSegmenterAI` singleton if `inland_seg.onnx` is present and valid."""
    global _inland_seg_singleton, _inland_seg_init_attempted
    if _inland_seg_init_attempted:
        return _inland_seg_singleton
    with _inland_seg_lock:
        if not _inland_seg_init_attempted:
            seg = InlandSegmenterAI()
            _inland_seg_singleton = seg if seg.ready else None
            _inland_seg_init_attempted = True
    return _inland_seg_singleton
