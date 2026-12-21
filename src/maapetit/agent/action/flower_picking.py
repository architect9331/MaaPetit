"""White-line route loop for auto flower picking.

Reuses the shared white-line navigator (`LineRouteNavigator`) for startup alignment, corner handling,
off-line recovery and route-end detection, and the shared pickup prompt detector (`PickupDetector`) plus
the `interact` hold for picking. No flower species or maturity recognition is attempted: the game's own
`[F] 拾取` prompt is the only trigger.
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from typing import Any, assert_never

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.daily.exploration import PickupDetector
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.controller import ForegroundInput, relative_camera
from maapetit.agent.navigation.line_route import (
    DEFAULT_WALK_STEP_S,
    RAIL_OFF_ROAD_PX,
    LineRouteNavigator,
    hold_binding_timed,
    light_zh,
    lighting_label_zh,
    recenter_on_rail,
    view_log,
)
from maapetit.agent.navigation.models import NavigationError
from maapetit.agent.network_recovery import (
    NetworkFatal,
    NetworkOk,
    NetworkReconnectGuard,
    NetworkRecovered,
    NetworkStopped,
)
from maapetit.agent.registration import agent_action
from maapetit.agent.tree_chopping_line import (
    GAME_DEFAULT_SUNRISE_H,
    GAME_DEFAULT_SUNSET_H,
    game_hour_now,
    observe_line_route,
    parse_sun_hours,
    set_line_segmenter,
)

DEFAULT_PICKUP_HOLD_S: float = 1.0
DEFAULT_LINE_DETECTOR: str = "ai"
PICKUP_HOLD_RETRY_S: float = 0.50
PICKUP_MAX_HOLDS: int = 2

__all__ = ["FlowerPickingResult", "FlowerPickingAction", "run_flower_picking_route"]


@dataclass(frozen=True)
class FlowerPickingResult:
    succeeded: bool
    flowers_picked: int
    grid_steps: int
    stop_reason: str


def _is_pickup_prompt(hit: object) -> bool:
    return hit is not None and hit != "other"


def _pickup_prompt(
    runtime: Runtime,
    adapter: ForegroundInput,
    pickup_detector: PickupDetector,
    pickup_hold_s: float,
    frame: Frame,
) -> int:
    """Hold `interact` while the `[F] 拾取` prompt is visible, then re-check once for a follow-up prompt."""
    holds = 0
    current: Frame | None = frame
    while holds < PICKUP_MAX_HOLDS and not runtime.stopped:
        if not _is_pickup_prompt(
            pickup_detector.probe(current, runtime, allow_key_fallback=True) if current is not None else None
        ):
            break
        hold_binding_timed(
            adapter,
            "interact",
            max(0.20, pickup_hold_s) if holds == 0 else PICKUP_HOLD_RETRY_S,
        )
        holds += 1
        runtime.sleep(0.14 if holds == 1 else 0.12)
        current = runtime.capture()
    return holds


def run_flower_picking_route(
    runtime: Runtime,
    adapter: ForegroundInput,
    *,
    pickup_hold_s: float = DEFAULT_PICKUP_HOLD_S,
    walk_step_s: float = DEFAULT_WALK_STEP_S,
    align_camera: bool = True,
    sunrise_h: float = GAME_DEFAULT_SUNRISE_H,
    sunset_h: float = GAME_DEFAULT_SUNSET_H,
    line_detector: str = DEFAULT_LINE_DETECTOR,
    line_segmenter: Any | None = None,
    pickup_detector: PickupDetector | None = None,
    reconnect_guard: NetworkReconnectGuard | None = None,
) -> FlowerPickingResult:
    """Follow the white line and long-press `interact` whenever the game shows a pickup prompt."""
    scale_fn = lambda: getattr(runtime, "capture_horizontal_scale", 1.0)  # noqa: E731
    p_detector = pickup_detector
    if p_detector is None:
        p_detector = PickupDetector(horizontal_scale_fn=scale_fn)
    net_guard = NetworkReconnectGuard() if reconnect_guard is None else reconnect_guard

    req_detector = str(line_detector or DEFAULT_LINE_DETECTOR).strip().lower()
    if req_detector not in ("cv", "ai"):
        req_detector = DEFAULT_LINE_DETECTOR
    active_detector = "cv"
    seg_backend = "cv"
    ai_seg: Any | None = None
    if req_detector == "ai":
        if line_segmenter is not None:
            ai_seg = line_segmenter
        else:
            from maapetit.agent.inland_ai import get_inland_segmenter

            ai_seg = get_inland_segmenter()
        if ai_seg is not None:
            active_detector = "ai"
            seg_backend = str(getattr(ai_seg, "backend", "ai"))
        else:
            seg_backend = "ai_fallback_cv"
            runtime.log("AI 语义分割模型不可用，自动摘花白线识别已自动回退至经典视觉方案。")

    observe_ms_samples: list[float] = []

    def _observe(frame: Frame):
        t0 = time.perf_counter()
        view = observe_line_route(frame)
        if len(observe_ms_samples) < 256:
            observe_ms_samples.append((time.perf_counter() - t0) * 1000.0)
        return view

    nav = LineRouteNavigator(
        observe=_observe,
        camera_move_fn=lambda *args, **kwargs: relative_camera(*args, **kwargs),
        clock_hour_fn=lambda: game_hour_now(),
        sunrise_h=sunrise_h,
        sunset_h=sunset_h,
    )

    flowers_picked = 0
    set_line_segmenter(ai_seg)
    try:
        if not p_detector.ready:
            runtime.log("拾取检测器不可用，自动摘花停止。")
            return FlowerPickingResult(False, 0, 0, "pickup_detector_unavailable")

        start = nav.startup(
            runtime,
            adapter,
            align_camera=align_camera,
            missing_line_msg=(
                "未在角色脚下找到白线。白线路线需要：路面铺耕种土路，路中间印上「印花 → 绿茵场」白线；"
                "请站在路线起点的白线上，并先把镜头转到白线朝屏幕上方延伸、前方一段不被遮挡，再启动。"
            ),
            no_camera_msg="白线没有朝屏幕上方延伸，且未开启自动转镜头：请把镜头转到路线朝前的方向再启动。",
        )
        if not start.ok or start.view is None:
            if start.reason == "empty_frame":
                runtime.log("未获取到游戏画面，自动摘花停止。")
            return FlowerPickingResult(False, 0, 0, start.reason or "no_start_line")

        lighting_zh = lighting_label_zh(start.view.lighting)
        detector_zh = f"AI 语义分割({seg_backend})" if active_detector == "ai" else "经典视觉"
        runtime.log(
            f"自动摘花已启动（白线路线：耕种土路 + 绿茵场白线，{detector_zh}，{lighting_zh}，"
            f"{light_zh(start.light, sunrise_h, sunset_h, now_hour=game_hour_now())}；"
            f"长按拾取 {max(0.20, pickup_hold_s):.1f}s）。"
        )

        while not runtime.stopped:
            probe, chain_before, light = nav.consume_step_context()
            frame = runtime.capture()
            if frame is None:
                runtime.log("未获取到游戏画面，自动摘花停止。")
                return FlowerPickingResult(False, flowers_picked, nav.grid_steps, "empty_frame")

            rec_res = net_guard.check_and_recover(runtime, frame, adapter=adapter, require_visual_hint=True)
            match rec_res:
                case NetworkOk():
                    pass
                case NetworkRecovered():
                    nav.reset_after_activity(runtime, adapter, align_camera=align_camera)
                    continue
                case NetworkFatal() | NetworkStopped():
                    runtime.log(f"网络连接中断，自动摘花安全停止（共拾取 {flowers_picked} 处）。")
                    return FlowerPickingResult(False, flowers_picked, nav.grid_steps, "network_disconnected")
                case _ as unreachable:
                    assert_never(unreachable)

            state = nav.observe_frame(
                runtime,
                adapter,
                frame,
                probe=probe,
                chain_before=chain_before,
                light=light,
                align_camera=align_camera,
            )
            frame = state.frame
            view = state.view

            hit = p_detector.probe(frame, runtime, allow_key_fallback=True)
            if runtime.stopped:
                break
            if _is_pickup_prompt(hit):
                picked = _pickup_prompt(runtime, adapter, p_detector, pickup_hold_s, frame)
                if picked:
                    flowers_picked += picked
                    runtime.log(
                        f"检测到「拾取」提示，已长按交互键拾取（累计 {flowers_picked} 次）。",
                        detail=True,
                    )
                    nav.reset_after_activity(runtime, adapter, align_camera=align_camera)
                    final_rail, moved_side = recenter_on_rail(
                        runtime,
                        adapter,
                        _observe,
                        min_offset_px=RAIL_OFF_ROAD_PX,
                        log_tag="拾取后",
                    )
                    nav.lateral_facing = moved_side
                    if final_rail is not None:
                        nav.prev_rail_x = final_rail
                    continue

            runtime.log(
                f"步{nav.grid_steps} {view_log(view)} 累计拾取={flowers_picked} "
                f"速度={nav.fwd_speed:.0f}",
                detail=True,
            )

            miss_res = nav.handle_missing_line(runtime, adapter, state, walk_step_s=walk_step_s)
            if miss_res == "lost":
                runtime.log(
                    f"看不到脚下的白线，自动摘花停止（共拾取 {flowers_picked} 处）。"
                    "请检查白线是否连续、有没有被物件挡住。"
                )
                return FlowerPickingResult(False, flowers_picked, nav.grid_steps, "line_lost")
            if miss_res != "ok":
                continue

            recentered, _shift_dx = nav.handle_off_line(runtime, adapter, state)
            if recentered:
                continue

            adv = nav.advance(
                runtime,
                adapter,
                state,
                align_camera=align_camera,
                walk_step_s=walk_step_s,
                loop_at_end=False,
            )
            if adv.kind == "corner_needs_camera":
                runtime.log("白线在此转弯，但未开启自动转镜头，自动摘花停止。")
                return FlowerPickingResult(False, flowers_picked, nav.grid_steps, "corner_needs_camera")
            if adv.kind == "route_end":
                runtime.log(f"已沿白线走到路线终点，自动摘花完成（共拾取 {flowers_picked} 处）。")
                return FlowerPickingResult(True, flowers_picked, nav.grid_steps, "route_end")

        runtime.log(f"已停止自动摘花（共拾取 {flowers_picked} 处）。")
        return FlowerPickingResult(False, flowers_picked, nav.grid_steps, "stopped")
    except NavigationError:
        if runtime.stopped:
            runtime.log(f"已停止自动摘花（共拾取 {flowers_picked} 处）。")
        raise
    finally:
        set_line_segmenter(None)
        nav.close()
        adapter.release()
        from maapetit.agent.telemetry import record_task_metrics

        obs_p50: float | None = None
        if observe_ms_samples:
            ordered = sorted(observe_ms_samples)
            obs_p50 = round(ordered[len(ordered) // 2], 1)
        record_task_metrics(
            line_detector=req_detector,
            seg_backend=seg_backend,
            observe_ms_p50=obs_p50,
        )


@agent_action("maapetit.flower_picking")
class FlowerPickingAction(CustomAction):
    """CustomAction entry point for white-line auto flower picking."""

    def run(self, context, argv) -> bool:
        params = parse_custom_param(argv.custom_action_param)
        runtime = Runtime(context)
        version = os.environ.get("PI_MAAPETIT_APP_VERSION", "").strip()[:32] or "未知"
        runtime.log(f"自动摘花（版本 {version}）。")

        sunrise, sunset, sun_ok = parse_sun_hours(params.get("sunrise"), params.get("sunset"))
        if not sun_ok:
            runtime.log(
                f"游戏日照设置无效（日出 {params.get('sunrise')!s}，日落 {params.get('sunset')!s}；"
                "日落要晚于日出，白昼和夜晚都至少 6 小时），按游戏默认日出 07:00、日落 16:00 识别。"
            )
        line_detector = str(params.get("line_detector") or DEFAULT_LINE_DETECTOR).strip().lower()
        if line_detector not in ("cv", "ai"):
            line_detector = DEFAULT_LINE_DETECTOR
        pickup_hold_s = max(0.20, float(params.get("pickup_hold_s", DEFAULT_PICKUP_HOLD_S)))
        walk_step_s = max(0.08, float(params.get("walk_step_s", DEFAULT_WALK_STEP_S)))
        align_camera = bool(params.get("align_camera", True))

        adapter = runtime._foreground_input()
        reconnect_guard = NetworkReconnectGuard.from_context(
            getattr(runtime, "context", context),
            params=params,
        )
        result = run_flower_picking_route(
            runtime,
            adapter,
            pickup_hold_s=pickup_hold_s,
            walk_step_s=walk_step_s,
            align_camera=align_camera,
            sunrise_h=sunrise,
            sunset_h=sunset,
            line_detector=line_detector,
            reconnect_guard=reconnect_guard,
        )
        from maapetit.agent.telemetry import record_task_metrics

        record_task_metrics(
            line_detector=line_detector,
            flowers_picked=int(result.flowers_picked),
            grid_steps=int(result.grid_steps),
            align_camera=align_camera,
            stop_reason=result.stop_reason,
        )
        return result.succeeded
