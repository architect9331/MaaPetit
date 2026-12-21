"""纯单步闭环视觉伺服状态机集合（零抓帧、零键鼠 I/O、零 `action/*` 反向依赖）。

保留 PierGlideServo 连续斜向看桥滑行伺服；SmoothTurnConfig / SmoothTurnServo /
SmoothTurnStep 仅从 smooth_turn 兼容导出，唯一实现位于 smooth_turn.py。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from .smooth_turn import SmoothTurnConfig, SmoothTurnServo, SmoothTurnStep


# --- 木栈桥连续斜向滑行伺服 ---


@dataclass(frozen=True)
class PierGlideConfig:
    """连续斜向看桥滑行（`PierGlideServo`）参数配置（基准 `1280×720`，运行时等比缩放）。"""

    ref_w: int = 1280
    ref_h: int = 720
    player_x: float = 640.0
    player_feet_y: float = 420.0
    hug_min_x: float = 50.0
    clear_margin_x: float = 75.0
    close_pause_y: float = 265.0
    beside_y: float = 310.0
    trailing_pass_offset_y: float = 20.0
    near_feet_backup_px: int = 2500
    backup_s: float = 0.30
    min_pier_total_px: int = 3500
    trailing_min_fwd_s: float = 0.45
    exit_beside_min_fwd_s: float = 0.65
    exit_blind_min_fwd_s: float = 1.75
    pass_timeout_s: float = 6.0
    return_timeout_s: float = 3.0
    stall_motion_thresh: float = 1.3
    stall_grace_s: float = 0.25
    max_stall_ticks: int = 6
    return_ocean_ratio: float = 0.14
    return_lane_err_px: float = 65.0
    return_front_ocean_ratio: float = 0.28
    final_min_ocean_ratio: float = 0.05


@dataclass(frozen=True)
class PierGlideStep:
    """`PierGlideServo` 单步输出：逻辑按键集合由外层映射到 `adapter.bindings` 增量下发。"""

    stage: Literal["backup", "pass", "return", "done", "failed"]
    keys: frozenset[str] = frozenset()
    reason: str = ""
    backup_s: float = 0.0
    reacquired: bool = False


class PierGlideServo:
    """连续斜向看桥滑行单步闭环伺服状态机（吸收上游 `8867455 -> b4743d0`，零镜头旋转）。

    三阶段严格无阻塞：
    - `backup`（Stage 0）：脚边贴靠（`near_feet_px >= 2500`，按面积缩放）先斜退 `backward + inland` `0.30s`；
    - `pass`（Stage 1）：紧贴木栈桥内陆侧边缘滑行（`50..75px` 滞回防抖），满足尾缘过脚
      （`pier_top_y >= feet_y + 20` 且 `forward_s >= 0.45s`）或桥出视野前移兜底即切 `return`；
    - `return`（Stage 2）：`forward + seaward` 平滑斜向返海（若桥仍挡先纯 `forward`），
      回线（`ocean_ratio >= 0.14` 且 `on_lane`）或 `front_ocean_ratio >= 0.28` 即完成。
    """

    def __init__(
        self,
        ocean_side: str,
        config: PierGlideConfig | None = None,
        *,
        near_feet_px: int = 0,
        frame_shape: tuple[int, int] = (720, 1280),
    ) -> None:
        if ocean_side not in ("left", "right"):
            raise ValueError(f"ocean_side must be 'left' or 'right', got {ocean_side!r}")
        self.ocean_side: str = ocean_side
        self.config: PierGlideConfig = PierGlideConfig() if config is None else config
        self.stage: Literal["backup", "pass", "return", "done", "failed"] = "pass"
        self.forward_s: float = 0.0
        self.seen_pier_beside: bool = False
        self.stall_ticks: int = 0
        self.reacquired: bool = False
        self._last_keys: frozenset[str] = frozenset()
        self._pass_start_at: float | None = None
        self._pass_last_at: float | None = None
        self._return_start_at: float | None = None
        self.reset(near_feet_px=near_feet_px, frame_shape=frame_shape)

    def _scales(self, frame_shape: tuple[int, int]) -> tuple[float, float, float]:
        fh = max(1, int(frame_shape[0]))
        fw = max(1, int(frame_shape[1]))
        sx = float(fw) / float(max(1, self.config.ref_w))
        sy = float(fh) / float(max(1, self.config.ref_h))
        return (sx, sy, sx * sy)

    def needs_initial_backup(
        self,
        near_feet_px: int,
        *,
        frame_shape: tuple[int, int] = (720, 1280),
    ) -> bool:
        """判断初始帧脚边木桥像素是否达到斜退门槛（相对 `1280×720` 按面积缩放）。"""
        _, _, area_scale = self._scales(frame_shape)
        thr = max(1, int(round(float(self.config.near_feet_backup_px) * area_scale)))
        return int(near_feet_px) >= thr

    def reset(
        self,
        *,
        near_feet_px: int = 0,
        frame_shape: tuple[int, int] = (720, 1280),
    ) -> None:
        """重置伺服状态；若 `near_feet_px` 超门槛则从 `backup` 阶段起步。"""
        self.stage = "backup" if self.needs_initial_backup(near_feet_px, frame_shape=frame_shape) else "pass"
        self.forward_s = 0.0
        self.seen_pier_beside = False
        self.stall_ticks = 0
        self.reacquired = False
        self._last_keys = frozenset()
        self._pass_start_at = None
        self._pass_last_at = None
        self._return_start_at = None

    def begin_backup(self) -> PierGlideStep:
        """产出 Stage 0 斜退指令并推进状态至 `pass`（不把斜退键带入 Stage 1 滞回）。"""
        self.stage = "pass"
        self._last_keys = frozenset()
        return PierGlideStep(
            stage="backup",
            keys=frozenset({"backward", "inland"}),
            reason="near_feet_backup",
            backup_s=float(self.config.backup_s),
        )

    def _inland_clearance(self, pier_state: Any, player_x: float) -> float | None:
        if self.ocean_side == "left":
            rx = getattr(pier_state, "pier_right_x", None)
            return (player_x - float(rx)) if rx is not None else None
        lx = getattr(pier_state, "pier_left_x", None)
        return (float(lx) - player_x) if lx is not None else None

    def step_pass(
        self,
        pier_state: Any,
        *,
        now: float,
        motion: float,
        frame_shape: tuple[int, int] = (720, 1280),
    ) -> PierGlideStep:
        """Stage 1 单步：连续斜向看桥滑行并检测双保险通过条件。"""
        if self.stage in ("done", "failed"):
            return PierGlideStep(stage=self.stage, keys=frozenset(), reacquired=self.reacquired)
        if self.stage == "backup":
            return self.begin_backup()
        cfg = self.config
        now_f = float(now)
        if self._pass_start_at is None:
            self._pass_start_at = now_f
            self._pass_last_at = now_f
            dt = 0.0
        else:
            prev_t = now_f if self._pass_last_at is None else self._pass_last_at
            dt = max(0.0, now_f - prev_t)
            self._pass_last_at = now_f
        if "forward" in self._last_keys:
            self.forward_s += dt

        sx, sy, area_scale = self._scales(frame_shape)
        player_x = cfg.player_x * sx
        feet_y = cfg.player_feet_y * sy
        hug_min_x = cfg.hug_min_x * sx
        clear_margin_x = cfg.clear_margin_x * sx
        close_pause_y = cfg.close_pause_y * sy
        beside_y = cfg.beside_y * sy
        trail_off_y = cfg.trailing_pass_offset_y * sy
        min_total = max(1, int(round(float(cfg.min_pier_total_px) * area_scale)))

        total_px = int(getattr(pier_state, "total_px", 0) or 0)
        top_y = getattr(pier_state, "pier_top_y", None)
        bot_y = getattr(pier_state, "pier_bottom_y", None)
        blocking = bool(getattr(pier_state, "blocking_center", False))

        has_pier = total_px >= min_total
        if has_pier and bot_y is not None and float(bot_y) >= beside_y:
            self.seen_pier_beside = True

        trailing_passed = (
            has_pier
            and top_y is not None
            and float(top_y) >= (feet_y + trail_off_y)
            and self.forward_s >= cfg.trailing_min_fwd_s
        )
        exited_after_pass = (not has_pier) and (
            (self.seen_pier_beside and self.forward_s >= cfg.exit_beside_min_fwd_s)
            or self.forward_s >= cfg.exit_blind_min_fwd_s
        )
        if trailing_passed or exited_after_pass:
            self.stage = "return"
            self.stall_ticks = 0
            self._return_start_at = None
            keep_fwd = frozenset({"forward"})
            self._last_keys = keep_fwd
            return PierGlideStep(
                stage="return",
                keys=keep_fwd,
                reason="trailing_passed" if trailing_passed else "exited_after_pass",
            )

        clr = self._inland_clearance(pier_state, player_x)
        if not has_pier:
            # 坡道暂出画面侧边时保持纯前进越过桥身，防止过早向海回拐撞回桥腰（上游 eaa3086）。
            want = frozenset({"forward"})
            reason = "pier_out_of_view_forward"
        else:
            pier_close = blocking or (bot_y is not None and float(bot_y) >= close_pause_y)
            if clr is not None and clr < hug_min_x:
                want = frozenset({"inland"}) if pier_close else frozenset({"forward", "inland"})
                reason = "sidestep_close" if pier_close else "glide_diagonal"
            elif clr is not None and clr < clear_margin_x and "inland" in self._last_keys:
                # 50..75px 滞回带：继续斜向微调直至拿满安全边距，消除单帧抖动。
                want = frozenset({"forward", "inland"})
                reason = "glide_hysteresis"
            else:
                want = frozenset({"forward"})
                reason = "pass_clear_forward"

        elapsed = now_f - self._pass_start_at
        if float(motion) < cfg.stall_motion_thresh and elapsed >= cfg.stall_grace_s:
            self.stall_ticks += 1
        else:
            self.stall_ticks = 0
        if self.stall_ticks >= int(cfg.max_stall_ticks):
            self.stage = "failed"
            self._last_keys = frozenset()
            return PierGlideStep(stage="failed", keys=frozenset(), reason="pass_stalled")
        if elapsed >= cfg.pass_timeout_s:
            self.stage = "failed"
            self._last_keys = frozenset()
            return PierGlideStep(stage="failed", keys=frozenset(), reason="pass_timeout")

        self._last_keys = want
        return PierGlideStep(stage="pass", keys=want, reason=reason)

    def step_return(
        self,
        pier_state: Any,
        *,
        now: float,
        motion: float,
        ocean_ratio: float,
        steer_err_x: float | None,
        front_ocean_ratio: float = 0.0,
        frame_shape: tuple[int, int] = (720, 1280),
    ) -> PierGlideStep:
        """Stage 2 单步：平滑斜向返海（`forward + seaward`）直至安全回到海岸线车道。"""
        if self.stage in ("done", "failed"):
            return PierGlideStep(stage=self.stage, keys=frozenset(), reacquired=self.reacquired)
        cfg = self.config
        now_f = float(now)
        if self._return_start_at is None:
            self._return_start_at = now_f

        sx, sy, area_scale = self._scales(frame_shape)
        feet_y = cfg.player_feet_y * sy
        lane_err = cfg.return_lane_err_px * sx
        min_total = max(1, int(round(float(cfg.min_pier_total_px) * area_scale)))

        total_px = int(getattr(pier_state, "total_px", 0) or 0)
        top_y = getattr(pier_state, "pier_top_y", None)
        blocking = bool(getattr(pier_state, "blocking_center", False))

        on_lane = steer_err_x is not None and (
            (self.ocean_side == "left" and float(steer_err_x) >= -lane_err)
            or (self.ocean_side == "right" and float(steer_err_x) <= lane_err)
        )
        if (
            (float(ocean_ratio) >= cfg.return_ocean_ratio and on_lane)
            or float(front_ocean_ratio) >= cfg.return_front_ocean_ratio
        ) and not blocking:
            self.stage = "done"
            self.reacquired = True
            self._last_keys = frozenset()
            return PierGlideStep(
                stage="done", keys=frozenset(), reason="shoreline_reacquired", reacquired=True
            )

        pier_still_blocking = (
            total_px >= min_total
            and top_y is not None
            and float(top_y) < feet_y
            and blocking
        )
        want = frozenset({"forward"}) if pier_still_blocking else frozenset({"forward", "seaward"})
        reason = "return_clear_pier_forward" if pier_still_blocking else "return_diagonal_seaward"

        elapsed = now_f - self._return_start_at
        if float(motion) < cfg.stall_motion_thresh and elapsed >= cfg.stall_grace_s:
            self.stall_ticks += 1
        else:
            self.stall_ticks = 0
        if self.stall_ticks >= int(cfg.max_stall_ticks):
            self.stage = "done"
            self.reacquired = False
            self._last_keys = frozenset()
            return PierGlideStep(stage="done", keys=frozenset(), reason="return_stalled", reacquired=False)
        if elapsed >= cfg.return_timeout_s:
            self.stage = "done"
            self.reacquired = False
            self._last_keys = frozenset()
            return PierGlideStep(stage="done", keys=frozenset(), reason="return_timeout", reacquired=False)

        self._last_keys = want
        return PierGlideStep(stage="return", keys=want, reason=reason)

    def step(
        self,
        pier_state: Any,
        *,
        now: float,
        motion: float,
        ocean_ratio: float = 0.0,
        steer_err_x: float | None = None,
        front_ocean_ratio: float = 0.0,
        frame_shape: tuple[int, int] = (720, 1280),
    ) -> PierGlideStep:
        """统一单步调度入口，按当前 `stage` 自动分派 `backup` / `pass` / `return`。"""
        if self.stage == "backup":
            return self.begin_backup()
        if self.stage == "pass":
            return self.step_pass(pier_state, now=now, motion=motion, frame_shape=frame_shape)
        if self.stage == "return":
            return self.step_return(
                pier_state,
                now=now,
                motion=motion,
                ocean_ratio=ocean_ratio,
                steer_err_x=steer_err_x,
                front_ocean_ratio=front_ocean_ratio,
                frame_shape=frame_shape,
            )
        return PierGlideStep(stage=self.stage, keys=frozenset(), reacquired=self.reacquired)


__all__ = [
    "PierGlideConfig",
    "PierGlideServo",
    "PierGlideStep",
    "SmoothTurnConfig",
    "SmoothTurnServo",
    "SmoothTurnStep",
]
