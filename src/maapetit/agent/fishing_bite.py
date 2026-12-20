"""Per-cast pond bite search and diagnostics. No frames are retained."""
from __future__ import annotations

from dataclasses import dataclass, field
from time import perf_counter

from maapetit.agent.fishing_vision import BITE_SEARCH_ROI, BiteHit, FishingVision, ReelResult
from maapetit.agent.img_types import Frame
from maapetit.agent.protocols import FishingVisionProtocol


# Recheck the full area even with a plausible but stale cast target. Schedule
# from the sampled frame, not from completion of the expensive full scan.
_FULL_SCAN_INTERVAL_S = 0.20


def _local_roi(center: tuple[int, int]) -> tuple[int, int, int, int] | None:
    x, y = center
    left, top, w, h = BITE_SEARCH_ROI
    if not (left <= x < left + w and top <= y < top + h):
        return None
    # The hook floats above the bobber. Never search outside the original ROI.
    x0, y0 = max(left, x - 120), max(top, y - 160)
    return x0, y0, min(left + w, x + 120) - x0, min(top + h, y + 80) - y0


def _percentiles(samples: list[float]) -> str:
    if not samples:
        return "-"
    values = sorted(samples)
    n = len(values)
    return f"{values[(n - 1) // 2] * 1000:.1f}/{values[(95 * n - 1) // 100] * 1000:.1f}ms"


@dataclass
class BiteProbe:
    fast: bool
    center: tuple[int, int] | None
    _last_frame: float | None = None
    _next_full: float = 0.0
    _intervals: list[float] = field(default_factory=list)
    _costs: list[float] = field(default_factory=list)
    _local: int = 0
    _full: int = 0
    _hit_at: float | None = None
    _hit_source: str = "无"

    def detect(self, vision: FishingVisionProtocol, frame: Frame, sampled_at: float) -> BiteHit | None:
        if self._last_frame is not None:
            self._intervals.append(sampled_at - self._last_frame)
        self._last_frame = sampled_at
        start = perf_counter()
        hit = None
        roi = _local_roi(self.center) if self.fast and self.center is not None else None
        if roi is not None and isinstance(vision, FishingVision):
            self._local += 1
            hit = vision.detect_bite(frame, search_roi=roi)
            if hit is not None:
                self._hit_source = "局部"
        else:
            roi = None
        if hit is None and (roi is None or sampled_at >= self._next_full):
            self._full += 1
            self._next_full = sampled_at + _FULL_SCAN_INTERVAL_S
            hit = vision.detect_bite(frame)
            if hit is not None:
                self._hit_source = "原范围"
        end = perf_counter()
        self._costs.append(end - start)
        if hit is not None:
            self._hit_at = end
        return hit

    def summary(self, cast_idx: int, outcome: str, reel: ReelResult | None = None) -> str:
        text = (
            f"[咬钩性能] 第 {cast_idx} 竿 模式={'快速' if self.fast else '原版'} 帧数={len(self._costs)} "
            f"局部={self._local} 原范围={self._full} 命中={self._hit_source} "
            f"采样间隔P50/P95={_percentiles(self._intervals)} 识别耗时P50/P95={_percentiles(self._costs)} "
            f"结果={outcome}"
        )
        if reel is not None:
            if self._hit_at is not None and reel.first_hold_at is not None:
                text += (
                    f" 命中至首次按下={(reel.first_hold_at - self._hit_at) * 1000:.1f}ms"
                    f" 按下至收线结束={perf_counter() - reel.first_hold_at:.2f}s"
                )
            text += f" 收线={reel.outcome} 渔获提示={'有' if reel.toast_detected else '无'}"
        return text
