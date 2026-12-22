from __future__ import annotations

import json
import math
import os
import re
import time as wall_time
from collections import Counter
from collections.abc import Mapping
from contextvars import ContextVar, Token
from dataclasses import dataclass
from typing import Any

from maapetit.agent.cast_aim_reach import CastAimReachMap
from maapetit.agent.coastal_vision import AimResult, FishShadow
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_shared import CastReelOutcome
from maapetit.agent.task_control import TaskStopped, task_time
from .state import InlandLakeFishingResult, _SessionCounters


@dataclass
class _FishAuditTrack:
    """Stable short-lived identity for a fish shadow across selection/approach."""

    fid: str
    source: str
    is_gold: bool
    cx: float
    cy: float
    first_seen_at: float
    last_seen_at: float
    hits: int = 1


class _FishAudit:
    """Failure-local, low-rate structured audit log for the inland fishing loop.

    The log line shape is stable: ``[audit][fish] {json}``.  All logging is
    best-effort and must never affect fishing behaviour.  A short signature
    throttle keeps repeated scan/patrol frames from flooding the log while
    preserving every state transition, cast and summary.
    """

    _FISH_MATCH_RADIUS_PX = 52.0
    _FISH_TRACK_SECONDS = 30.0
    _SCAN_MIN_INTERVAL_S = 8.0
    _SCAN_HEARTBEAT_S = 20.0
    _PATROL_MIN_INTERVAL_S = 6.0
    _PATROL_HEARTBEAT_S = 25.0
    _CONFIRM_FAIL_MIN_INTERVAL_S = 5.0
    _SENSITIVE_KEY_MARKERS = (
        "uid",
        "token",
        "secret",
        "password",
        "passwd",
        "cookie",
        "authorization",
        "path",
        "image",
        "frame",
        "screenshot",
    )
    _TOKEN_RE = re.compile(r"(?i)\b(token|secret|password|passwd|authorization|cookie)\s*[=:]\s*[^\s,;]+")
    _WIN_PATH_RE = re.compile(r"(?i)\b[a-z]:[\\/][^\s\"']*")
    _POSIX_PATH_RE = re.compile(r"(?<![\w.])(?:/[^\s\"']+){2,}")

    def __init__(
        self,
        runtime: Runtime,
        *,
        strategy: str,
        target_quality: str,
        route: str,
        patrol_mode: str,
        water_edge: bool,
        approach_shore: bool,
        motion_lead: bool,
    ) -> None:
        self.runtime = runtime
        self.sid = f"{os.getpid()}-{int(wall_time.time() * 1000)}"
        self.seq = 0
        self.cast = 0
        self.strategy = strategy
        self.target_quality = target_quality
        self.route = route
        self.patrol_mode = patrol_mode
        self.water_edge = bool(water_edge)
        self.approach_shore = bool(approach_shore)
        self.motion_lead = bool(motion_lead)
        self.counts: Counter[str] = Counter()
        self.discards: Counter[str] = Counter()
        self.cast_results: Counter[str] = Counter()
        self.early_causes: Counter[str] = Counter()
        self._tracks: dict[str, _FishAuditTrack] = {}
        self._next_fish = 0
        self._last_scan_sig: tuple[Any, ...] | None = None
        self._last_scan_at = -9999.0
        self._last_patrol_sig: tuple[Any, ...] | None = None
        self._last_patrol_at = -9999.0
        self._last_confirm_fail_at = -9999.0
        self._last_reach: dict[str, Any] | None = None
        self._last_water_side = 0
        self._cast_started_at: float | None = None
        self.counters: _SessionCounters | None = None
        self.enabled = True

    # ------------------------------------------------------------------ emit
    @classmethod
    def _sanitize(cls, value: Any, *, key: str = "") -> Any:
        """Drop sensitive keys and redact paths/tokens before a line reaches disk."""
        if key and any(marker in key.lower() for marker in cls._SENSITIVE_KEY_MARKERS):
            return "<redacted>"
        if isinstance(value, os.PathLike):
            return "<path>"
        if isinstance(value, Mapping):
            return {str(k): cls._sanitize(v, key=str(k)) for k, v in value.items()}
        if isinstance(value, (list, tuple)):
            return [cls._sanitize(v) for v in value]
        if isinstance(value, str):
            text = cls._TOKEN_RE.sub(r"\1=<redacted>", value)
            text = cls._WIN_PATH_RE.sub("<path>", text)
            return cls._POSIX_PATH_RE.sub("<path>", text)
        return value

    def bind_counters(self, counters: _SessionCounters | None) -> None:
        """Bind the live session counters when a school session starts."""
        self.counters = counters

    def emit(self, ev: str, /, **fields: Any) -> None:
        if not self.enabled:
            return
        try:
            self.seq += 1
            payload: dict[str, Any] = {
                "ev": ev,
                "t": round(wall_time.time(), 3),
                "seq": self.seq,
                "sid": self.sid,
                "cast": self.cast,
            }
            payload.update(fields)
            payload = self._sanitize(payload)
            self.runtime.log(
                f"[audit][fish] {json.dumps(payload, ensure_ascii=False, separators=(',', ':'), default=str)}",
                detail=True,
            )
        except TaskStopped:
            raise
        except Exception:
            # Audit logging is diagnostic only; never let it stop fishing.
            self.enabled = False

    # ----------------------------------------------------------- stable refs
    @staticmethod
    def _round_xy(x: Any, y: Any, digits: int = 1) -> list[float] | None:
        try:
            return [round(float(x), digits), round(float(y), digits)]
        except (TypeError, ValueError):
            return None

    def _track_fish(self, fish: FishShadow) -> _FishAuditTrack:
        now = task_time.monotonic()
        source = str(getattr(fish, "source", ""))
        is_gold = bool(getattr(fish, "is_gold", False))
        cx = float(fish.cx)
        cy = float(fish.cy)
        best: _FishAuditTrack | None = None
        best_dist = self._FISH_MATCH_RADIUS_PX
        for track in self._tracks.values():
            if track.source != source or track.is_gold != is_gold:
                continue
            if now - track.last_seen_at > self._FISH_TRACK_SECONDS:
                continue
            dist = math.hypot(cx - track.cx, cy - track.cy)
            if dist < best_dist:
                best_dist = dist
                best = track
        if best is None:
            self._next_fish += 1
            best = _FishAuditTrack(
                fid=f"f{self._next_fish:03d}",
                source=source,
                is_gold=is_gold,
                cx=cx,
                cy=cy,
                first_seen_at=now,
                last_seen_at=now,
            )
            self._tracks[best.fid] = best
        else:
            best.cx = cx
            best.cy = cy
            best.last_seen_at = now
            best.hits += 1
        return best

    def fish_ref(self, fish: FishShadow | None, *, distance_px: float | None = None, anchor: str = "") -> dict[str, Any] | None:
        if fish is None:
            return None
        try:
            track = self._track_fish(fish)
            payload: dict[str, Any] = {
                "id": track.fid,
                "xy": [round(float(fish.cx), 1), round(float(fish.cy), 1)],
                "nxy": [round(float(fish.cx) / 1280.0, 4), round(float(fish.cy) / 720.0, 4)],
                "src": str(getattr(fish, "source", "")),
                "gold": bool(getattr(fish, "is_gold", False)),
                "area": int(getattr(fish, "area_px", 0) or 0),
                "box": list(getattr(fish, "box", ()) or ()) or None,
                "d": round(float(distance_px if distance_px is not None else getattr(fish, "dist_to_player", 0.0)), 1),
                "seen": int(track.hits),
            }
            if anchor:
                payload["anchor"] = anchor
            return payload
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False
            return None

    def _map_payload(self, reach_map: CastAimReachMap | None, *, include_endpoints: bool = False) -> dict[str, Any]:
        if reach_map is None:
            return {"on": False}
        try:
            ellipse = reach_map.ellipse
            payload: dict[str, Any] = {
                "on": True,
                "valid": bool(reach_map.valid),
                "model": str(reach_map.outer_model),
                "src": str(reach_map.source),
                "content": list(reach_map.content_size),
                "player": [round(float(reach_map.player_center[0]), 1), round(float(reach_map.player_center[1]), 1)],
                "anchor": [round(float(reach_map.anchor[0]), 1), round(float(reach_map.anchor[1]), 1)],
                "endpoints": len(reach_map.endpoints),
                "inner_r": round(float(reach_map.inner_radius), 1),
            }
            if ellipse is not None:
                payload["ellipse"] = {
                    "center": [round(float(ellipse.center[0]), 1), round(float(ellipse.center[1]), 1)],
                    "rx": round(float(ellipse.radius_x), 1),
                    "ry": round(float(ellipse.radius_y), 1),
                    "angle": round(float(ellipse.angle), 4),
                }
            if include_endpoints:
                payload["endpoint_xy"] = [[round(float(x), 1), round(float(y), 1)] for _n, x, y in reach_map.endpoints]
            return payload
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False
            return {"on": True}

    # --------------------------------------------------------------- events
    def note_reach_map(
        self,
        *,
        stage: str,
        source: str | None = None,
        cache: str = "",
        reason: str = "",
        ok: bool = True,
        reach_map: CastAimReachMap | None = None,
        water_side: int | None = None,
        mirrored: bool | None = None,
        bias_side: int | None = None,
        facing: str | None = None,
        include_endpoints: bool = True,
    ) -> None:
        try:
            fields: dict[str, Any] = {
                "stage": stage,
                "ok": bool(ok),
                "src": source,
                "cache": cache or None,
                "reason": reason or None,
                "strategy": self.strategy,
                "route": self.route,
                "water_edge": int(self.water_edge),
                "motion_lead": int(self.motion_lead),
            }
            if reach_map is not None:
                fields.update(self._map_payload(reach_map, include_endpoints=include_endpoints))
            if water_side is not None:
                fields["water_side"] = int(water_side)
            if mirrored is not None:
                fields["mirrored"] = bool(mirrored)
            if bias_side is not None:
                fields["bias_side"] = int(bias_side)
            if facing is not None:
                fields["facing"] = facing
            self._last_reach = dict(fields)
            self.emit("reach_map", **fields)
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False

    def note_scan(
        self,
        *,
        now: float,
        signature: tuple[Any, ...],
        can_scan: bool = True,
        skip_reason: str = "",
        detected_count: int,
        castable_count: int,
        ready_count: int,
        **fields: Any,
    ) -> None:
        try:
            if can_scan:
                self.counts["scan_loops"] += 1
                self.counts["fish_seen"] += max(0, int(detected_count))
                if detected_count == 0:
                    self.counts["no_fish"] += 1
            else:
                self.counts["scan_skipped"] += 1
                if skip_reason:
                    self.counts["scan_skip_" + str(skip_reason)] += 1
            if can_scan and detected_count > 0 and castable_count == 0:
                self.counts["all_filtered"] += 1
            if can_scan and castable_count > 0 and ready_count == 0:
                self.counts["no_ready"] += 1
            selected = fields.get("selected")
            if selected:
                self.counts["selected"] += 1
            discards = fields.get("discard")
            if isinstance(discards, Mapping):
                for key, value in discards.items():
                    self.discards[str(key)] += int(value)
            if "water_side" in fields and fields["water_side"] is not None:
                self._last_water_side = int(fields["water_side"])
            sig = tuple(signature)
            age = now - self._last_scan_at
            if sig == self._last_scan_sig and age < self._SCAN_HEARTBEAT_S:
                return
            if age < self._SCAN_MIN_INTERVAL_S:
                return
            self._last_scan_at = now
            self._last_scan_sig = sig
            self.counts["scan_logs"] += 1
            self.emit("scan", can_scan=bool(can_scan), **fields)
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False

    def note_patrol(
        self,
        *,
        now: float,
        signature: tuple[Any, ...],
        status: str,
        **fields: Any,
    ) -> None:
        try:
            self.counts["patrol_loops"] += 1
            self.counts["patrol_" + str(status or "unknown")] += 1
            if "water_side" in fields and fields["water_side"] is not None:
                self._last_water_side = int(fields["water_side"])
            sig = tuple(signature)
            age = now - self._last_patrol_at
            if sig == self._last_patrol_sig and age < self._PATROL_HEARTBEAT_S:
                return
            if age < self._PATROL_MIN_INTERVAL_S:
                return
            self._last_patrol_at = now
            self._last_patrol_sig = sig
            self.counts["patrol_logs"] += 1
            self.emit("patrol", status=str(status), **fields)
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False

    def note_confirm(self, *, ok: bool = False, **fields: Any) -> None:
        try:
            self.counts["confirm_attempts"] += 1
            self.counts["confirm_ok" if ok else "confirm_fail"] += 1
            if not ok:
                now = task_time.monotonic()
                if now - self._last_confirm_fail_at < self._CONFIRM_FAIL_MIN_INTERVAL_S:
                    return
                self._last_confirm_fail_at = now
            self.counts["confirm_logs"] += 1
            self.emit("confirm", ok=bool(ok), **fields)
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False

    def note_approach(
        self,
        *,
        ok: bool = False,
        moved_pulses: int = 0,
        cum_dx: float = 0.0,
        cum_dy: float = 0.0,
        hit_airwall: bool = False,
        keys: tuple[str, ...] = (),
        cause: str = "",
        **fields: Any,
    ) -> None:
        try:
            self.counts["approach_attempts"] += 1
            if ok:
                self.counts["approach_ok"] += 1
            else:
                self.counts["approach_fail"] += 1
                if cause:
                    self.counts["approach_" + cause] += 1
            self.emit(
                "approach",
                ok=bool(ok),
                keys=list(keys),
                pulses=int(moved_pulses),
                dx=round(float(cum_dx), 1),
                dy=round(float(cum_dy), 1),
                airwall=bool(hit_airwall),
                cause=cause or None,
                **fields,
            )
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False

    def note_water_direction(self, *, stage: str, water_dir: Mapping[str, Any] | None = None, **fields: Any) -> None:
        try:
            payload: dict[str, Any] = {
                "stage": stage,
                "water_side": int((water_dir or {}).get("side", fields.pop("water_side", 0)) or 0),
                "panorama": bool((water_dir or {}).get("panorama", False)),
                "water_px": int((water_dir or {}).get("water_px", 0) or 0),
            }
            if water_dir is not None:
                for key in ("mask_ratio", "water_source", "source", "signature", "reason", "detected"):
                    if key in water_dir:
                        payload[key] = water_dir[key]
            payload.update(fields)
            self.emit("water_side", **payload)
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False

    def note_cast_end(
        self,
        *,
        target: FishShadow | None,
        outcome: str,
        try_index: int | None = None,
        cause: str = "",
        early: bool = False,
        aim: AimResult | None = None,
        aim_s: float | None = None,
        reel: CastReelOutcome | None = None,
        attempt_s: float | None = None,
        chained: bool = False,
        recast_used: bool = False,
        target_source: str = "",
        counters: _SessionCounters | None = None,
        **fields: Any,
    ) -> None:
        try:
            self.counts["cast_end"] += 1
            self.counts["cast_outcome_" + str(outcome)] += 1
            self.cast_results[str(outcome)] += 1
            if early:
                self.counts["early_end"] += 1
                if cause:
                    self.early_causes[str(cause)] += 1
            payload: dict[str, Any] = {
                "result": str(outcome),
                "try": int(try_index if try_index is not None else self.cast),
                "cause": cause or None,
                "early": bool(early),
                "chained": bool(chained),
                "recast_used": bool(recast_used),
                "target": self.fish_ref(target),
                "target_src": target_source or None,
                "elapsed_ms": None if attempt_s is None else int(round(max(0.0, attempt_s) * 1000)),
            }
            if aim is not None:
                payload["aim"] = {
                    "status": str(getattr(aim, "status", "")),
                    "reason": getattr(aim, "cancel_reason", None),
                    "drop_xy": list(getattr(aim, "drop_xy", ()) or ()) or None,
                }
                payload["aim_ms"] = None if aim_s is None else int(round(max(0.0, aim_s) * 1000))
            if reel is not None:
                reel_payload: dict[str, Any] = {
                    "type": type(reel).__name__,
                    "cause": getattr(reel, "cause", None),
                    "name": getattr(reel, "fish_name", None) or getattr(reel, "name", None),
                    "rarity": getattr(reel, "rarity", None),
                    "new": getattr(reel, "is_new", None),
                    "gold": getattr(reel, "is_gold", None),
                }
                payload["reel"] = {key: value for key, value in reel_payload.items() if value is not None}
            if counters is not None:
                payload["counts"] = {
                    "casts": int(counters.casts),
                    "catches": int(counters.catches),
                    "misses": int(counters.misses),
                    "escaped": int(counters.escaped),
                    "aim_cancels": int(counters.aim_cancels),
                }
            payload.update(fields)
            self.emit("cast_end", **payload)
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False

    def begin_cast(
        self,
        target: FishShadow | None,
        *,
        target_source: str = "",
        chained: bool = False,
        counters: _SessionCounters | None = None,
    ) -> None:
        try:
            self.cast += 1
            self.counts["cast_attempts"] += 1
            self._cast_started_at = task_time.monotonic()
            payload: dict[str, Any] = {
                "target": self.fish_ref(target),
                "target_src": target_source or None,
                "chained": bool(chained),
            }
            if counters is not None:
                payload["counts"] = {
                    "casts": int(counters.casts),
                    "catches": int(counters.catches),
                    "misses": int(counters.misses),
                }
            self.emit("cast_start", **payload)
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False

    def finish(
        self,
        *,
        ending: str,
        stop_reason: str,
        counters: _SessionCounters,
        runtime_stopped: bool,
        summary_text: str = "",
        grid_steps: int | None = None,
        telemetry_events: int | None = None,
        cast_retry_range: bool = False,
    ) -> None:
        try:
            self.emit(
                "summary",
                ending=ending,
                stop=stop_reason or None,
                stopped=bool(runtime_stopped),
                summary=summary_text or None,
                counters={
                    "casts": int(counters.casts),
                    "catches": int(counters.catches),
                    "eats": int(counters.eats),
                    "gold_catches": int(counters.gold_catches),
                    "new_catches": int(counters.new_catches),
                    "misses": int(counters.misses),
                    "escaped": int(counters.escaped),
                    "aim_cancels": int(counters.aim_cancels),
                    "cancel_reasons": dict(counters.cancel_reasons),
                    "miss_causes": dict(counters.miss_causes),
                    "stop_reason": counters.stop_reason or None,
                    "telemetry_stop_reason": counters.telemetry_stop_reason or None,
                    "range_retry": bool(counters.range_retry),
                },
                cast_retry_range=bool(cast_retry_range or counters.range_retry is not None),
                audit={
                    "events": self.seq,
                    "counts": dict(self.counts),
                    "discards": dict(self.discards),
                    "cast_results": dict(self.cast_results),
                    "early_causes": dict(self.early_causes),
                },
                strategy=self.strategy,
                target_quality=self.target_quality,
                route=self.route,
                patrol_mode=self.patrol_mode,
                water_edge=int(self.water_edge),
                approach_shore=int(self.approach_shore),
                motion_lead=int(self.motion_lead),
                water_side=self._last_water_side,
                reach_map=self._last_reach,
                grid_steps=grid_steps,
                telemetry_events=telemetry_events,
            )
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False

    def finish_result(
        self,
        *,
        ending: str,
        stop_reason: str,
        result: InlandLakeFishingResult | None,
        runtime_stopped: bool,
        summary_text: str = "",
    ) -> None:
        """Finish from the public action result when the loop was not instrumented."""
        try:
            counters = self.counters
            if counters is None:
                counters = _SessionCounters(
                    casts=int(result.casts) if result is not None else 0,
                    catches=int(result.catches) if result is not None else 0,
                    eats=int(result.eats) if result is not None else 0,
                    stop_reason=stop_reason,
                    telemetry_stop_reason=stop_reason,
                )
            grid_steps = int(result.grid_steps) if result is not None else None
            if not summary_text and result is not None:
                summary_text = (
                    f"鱼塘自动钓鱼{ending}：沿{self.route}走 {grid_steps} 步，"
                    f"共抛竿 {counters.casts} 次，完成收竿 {counters.catches} 条。"
                )
            self.finish(
                ending=ending,
                stop_reason=stop_reason,
                counters=counters,
                runtime_stopped=runtime_stopped,
                summary_text=summary_text,
                grid_steps=grid_steps,
            )
        except TaskStopped:
            raise
        except Exception:
            self.enabled = False


_ACTIVE_AUDIT: ContextVar[_FishAudit | None] = ContextVar("maapetit_inland_audit", default=None)


def inland_audit_enabled(value: object) -> bool:
    """Audit logging is opt-in; only a literal boolean true enables it."""
    return value is True


def current_audit() -> _FishAudit | None:
    """Return the active inland audit logger, if this session opted in."""
    return _ACTIVE_AUDIT.get()


def activate_audit(audit: _FishAudit | None) -> Token[_FishAudit | None]:
    return _ACTIVE_AUDIT.set(audit)


def deactivate_audit(token: Token[_FishAudit | None]) -> None:
    _ACTIVE_AUDIT.reset(token)
