from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from maapetit.agent import video_annotations
from maapetit.agent.adaptive_flick import bank_offset
from maapetit.agent.claim_assist import CollectionAssistVision, HudFootprintsClaimState
from maapetit.agent.coastal_samples import CoastalSampleCollector
from maapetit.agent.coastal_vision import (
    CoastalAdaptiveTracker,
    CoastalVision,
    FishShadow,
    RouteRecast,
    capture_view_scale,
)
from maapetit.agent.daily.exploration import DialogueDetector
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_audio import KnockGate
from maapetit.agent.fishing_stats import FishingSessionTracker
from maapetit.agent.fishing_stop import FishingStopController
from maapetit.agent.fishing_vision import FishingVision
from maapetit.agent.stamina import FoodVision
from maapetit.agent.img_types import Frame
from maapetit.agent.inland_ai import InlandSegResult
from maapetit.agent.inland_fishing_vision import (
    SKIP_ZONE_TTL_S,
    SkipZone,
    filter_castable_inland_fishes,
    inland_cancel_cooldown_s,
    within_pond_cast_reach,
)
from maapetit.agent.inland_turn_view import TurnResult
from maapetit.agent.navigation.controller import ForegroundInput
from maapetit.agent.navigation.inner_bank import InnerBankRoute
from maapetit.agent.navigation.inner_bank_fishing import paired_bank_scan, position_ring_cast
from maapetit.agent.navigation.line_contour import LineContour2DPlan
from maapetit.agent.network_recovery import NetworkReconnectGuard
from maapetit.agent.task_control import task_time
from maapetit.agent.time_budget import timed
from .settings import (
    SHORE_APPROACH_CLOSE_FISH_PX,
    SHORE_RETURN_DONE_LINE_DIST_PX,
    WATER_BANK_RETURN_DONE_LINE_DIST_PX,
)
from .state import _SessionCounters, _ShoreApproachResult
from .shore import FishDetectorFn
from .patrol import _ContinuousLinePatrol


def _fresh_frame_or(fallback: Any, fresh: Any) -> Any:
    """Pick a fresh frame by identity; numpy arrays reject truth tests."""
    return fallback if fresh is None else fresh


@dataclass
class _SchoolChainContext:
    action: Any
    runtime: Runtime
    detect_fish: FishDetectorFn
    detect_fish_with_water: Callable[[Frame, Frame | None], list[FishShadow]]
    strict_water_scan: Callable[[Frame, Frame | None], list[FishShadow]]
    segment_frame: Callable[[Frame], InlandSegResult | None]
    adaptive_tracker: CoastalAdaptiveTracker
    skip_zones: list[SkipZone]
    target_quality: str
    direct_cast: bool
    bank_aware: bool
    at_shore_now: bool
    bank_side: int


@dataclass
class _SchoolChainChoice:
    continue_chain: bool
    target: FishShadow | None = None
    frame: Frame | None = None
    water: Frame | None = None
    water_frame: Frame | None = None
    last_frame: Frame | None = None
    last_seg: InlandSegResult | None = None


def _standing_capture(
    ctx: _SchoolChainContext, frame: Frame, seg: InlandSegResult | None,
) -> tuple[Frame, InlandSegResult | None]:
    return frame, seg if (seg is not None and (ctx.bank_side != 0 or seg.white_line_px >= 600)) else None


def _select_chained_school_target(ctx: _SchoolChainContext) -> _SchoolChainChoice:
    after_cap = ctx.runtime.capture()
    if after_cap is None:
        return _SchoolChainChoice(continue_chain=False)
    chain_frame_at = ctx.action.task_time.monotonic()
    after_seg = ctx.segment_frame(after_cap)
    after_water = after_seg.water_mask if (after_seg is not None and after_seg.water_px >= 2000) else None
    after_fishes = ctx.strict_water_scan(after_cap, after_water)
    if ctx.adaptive_tracker is not None and ctx.adaptive_tracker.pond_patrol is not None:
        ctx.adaptive_tracker.pond_patrol.observe(after_cap, after_fishes, chain_frame_at)
    after_castable = filter_castable_inland_fishes(
        after_fishes,
        target_quality=ctx.target_quality,
        skip_zones=ctx.skip_zones,
        now=ctx.action.task_time.monotonic(),
        direct_cast=ctx.direct_cast,
        water_mask=after_water,
        bank_aware=ctx.bank_aware,
    )
    view_scale = capture_view_scale(ctx.runtime)
    if ctx.direct_cast:
        nearby_ready = [
            f
            for f in after_castable
            if ctx.action.is_ready_to_cast_inland(
                f,
                water_mask=after_water,
                at_shore=ctx.at_shore_now,
                bank_aware=ctx.bank_aware,
                direct_cast=True,
                view_scale=view_scale,
            )
        ]
        if not nearby_ready and any(
            ctx.action.is_ready_to_cast_inland(f, water_mask=after_water, at_shore=ctx.at_shore_now, bank_aware=ctx.bank_aware)
            for f in after_castable
        ):
            ctx.runtime.log("鱼影在当前站位的稳妥抛距外，沿岸靠近后再判断。", detail=True)
    else:
        nearby_ready = [
            f
            for f in after_castable
            if ctx.action.is_ready_to_cast_inland(f, water_mask=after_water, at_shore=ctx.at_shore_now, bank_aware=ctx.bank_aware)
        ]
    if not nearby_ready:
        frame, seg = _standing_capture(ctx, after_cap, after_seg)
        return _SchoolChainChoice(continue_chain=False, last_frame=frame, last_seg=seg)
    video_annotations.publish_fish(nearby_ready, nearby_ready[0])
    with timed("confirm"):
        next_confirmed = ctx.action._confirm_inland_fish(
            ctx.runtime,
            nearby_ready[0],
            ctx.detect_fish,
            target_quality=ctx.target_quality,
            skip_zones=ctx.skip_zones,
            chain_frame_at=chain_frame_at,
            require_reach=ctx.direct_cast,
            direct_cast=ctx.direct_cast,
            segment_frame=ctx.segment_frame,
            detect_fish_with_water=ctx.detect_fish_with_water,
            bank_aware=ctx.bank_aware,
        )
    if next_confirmed is None:
        frame, seg = _standing_capture(ctx, after_cap, after_seg)
        return _SchoolChainChoice(continue_chain=False, last_frame=frame, last_seg=seg)
    return _SchoolChainChoice(
        continue_chain=True,
        target=next_confirmed[0],
        frame=next_confirmed[1],
        water=after_water,
        water_frame=after_cap if after_water is not None else None,
    )


def _run_confirmed_school_session(
    runtime: Runtime,
    adapter: ForegroundInput,
    patrol: _ContinuousLinePatrol,
    *,
    initial_target: FishShadow,
    initial_frame: Frame,
    water_mask: Frame | None,
    approach_shore: bool,
    water_bank_side: int = 0,
    segment_frame: Callable[[Frame], InlandSegResult | None],
    plan_frame: Callable[[Frame], LineContour2DPlan],
    aim_scan_factory: Callable[[], FishDetectorFn] | None = None,
    plan_frame_with_seg: Callable[[Frame, InlandSegResult | None], LineContour2DPlan] | None = None,
    detect_fish: FishDetectorFn,
    detect_fish_with_water: Callable[[Frame, Frame | None], list[FishShadow]],
    detect_patrol_fish_with_water: Callable[[Frame, Frame | None], list[FishShadow]] | None = None,
    detect_weak_fish: Callable[[Frame, Frame], list[FishShadow]] | None = None,
    c_vision: CoastalVision,
    f_vision: FishingVision,
    detector: DialogueDetector,
    fd_vision: FoodVision,
    adaptive_tracker: CoastalAdaptiveTracker,
    stop_ctrl: FishingStopController,
    net_guard: NetworkReconnectGuard,
    tracker: FishingSessionTracker,
    harvest_counts: Counter[str],
    counters: _SessionCounters,
    skip_zones: list[SkipZone],
    target_quality: str,
    verify_fish_before_release: bool,
    predictive_lead: bool,
    motion_lead: bool = False,
    direct_first_move: bool = False,
    fast_bite: bool = False,
    bite_timeout: float,
    reel_timeout: float,
    auto_eat: bool,
    record_harvest: bool,
    screenshot_dir: Path | None = None,
    mask_screenshot_uid: bool = True,
    footprints_vision: CollectionAssistVision | None,
    footprints_state: HudFootprintsClaimState,
    sampler: CoastalSampleCollector | None = None,
    cast_strategy_key: str = "",
    knock_gate: KnockGate | None = None,
    independent_tracker: CoastalAdaptiveTracker | None = None,
    adaptive_predict: bool = False,
    initial_water_mask_ready: bool = False,
    make_locked_aim_detector: Callable[[Frame | None, Frame | None], FishDetectorFn] | None = None,
    preaim_recenter: Callable[[FishShadow, Frame], TurnResult | None] | None = None,
) -> tuple[Literal["continue", "stop", "stopped", "network_disconnected", "rod_equip_failed"], float]:
    """Approach shoreline air-wall, chain catches in the same pond, then resume patrol when the route permits."""
    from .. import inland_lake_fishing as action

    retrying_range = counters.range_retry is not None
    counters.range_retry = None
    cur_target, cur_frame = initial_target, initial_frame
    cur_water: Frame | None = water_mask if initial_water_mask_ready else None
    cur_water_frame: Frame | None = initial_frame if (initial_water_mask_ready and water_mask is not None) else None
    approach_res: _ShoreApproachResult | None = None
    next_skip_until = 0.0
    bank_side = int(water_bank_side)
    return_done_dist = WATER_BANK_RETURN_DONE_LINE_DIST_PX if bank_side != 0 else SHORE_RETURN_DONE_LINE_DIST_PX

    bank_aware = cast_strategy_key == "adaptive_flick"
    direct_cast = cast_strategy_key == "predictive_flick"
    if (approach_shore and bank_aware and initial_target.dist_to_player <= SHORE_APPROACH_CLOSE_FISH_PX
            and bank_offset(water_mask, initial_target.cx, initial_target.cy) is not None
            and action.is_ready_to_cast_inland(initial_target, water_mask=water_mask, bank_aware=True)):
        # Stepping right up to this fish can hide it behind the player mask.
        runtime.log("近岸鱼影已在短抛范围，保留当前站位。", detail=True)
        approach_shore = False
    if approach_shore or bank_side != 0:
        with timed("approach"):
            if bank_side != 0:
                approach_res = action._approach_water_bank_side(
                    runtime,
                    adapter,
                    cur_target,
                    cur_frame,
                    water_side=bank_side,
                    detect_fish=detect_fish,
                    target_quality=target_quality,
                    skip_zones=skip_zones,
                    water_mask=water_mask,
                    bank_aware=bank_aware,
                    segment_frame=segment_frame,
                    detect_fish_with_water=detect_patrol_fish_with_water,
                )
            else:
                approach_res = action._approach_shore_airwall(
                    runtime,
                    adapter,
                    cur_target,
                    cur_frame,
                    detect_fish=detect_fish,
                    plan_line_fn=plan_frame,
                    target_quality=target_quality,
                    skip_zones=skip_zones,
                    water_mask=water_mask,
                    bank_aware=bank_aware,
                    segment_frame=segment_frame,
                    detect_fish_with_water=detect_patrol_fish_with_water,
                    plan_line_with_seg=plan_frame_with_seg,
                )
        if runtime.stopped:
            counters.stop_reason = "手动停止"
            return ("stopped", next_skip_until)
        post_water = approach_res.water_mask
        land_barrier_abort = (
            approach_res.target is not None
            and action.is_fish_separated_by_land_barrier(
                approach_res.target, post_water, bank_aware=bank_aware,
            )
        )
        if approach_res.target is None or land_barrier_abort:
            abort_ttl = 10.0 if land_barrier_abort else 8.0
            skip_x = (
                float(approach_res.target.cx)
                if approach_res.target is not None
                else float(initial_target.cx) + approach_res.cum_dx
            )
            skip_y = (
                float(approach_res.target.cy)
                if approach_res.target is not None
                else float(initial_target.cy) + approach_res.cum_dy
            )
            skip_zones.append((skip_x, skip_y, action.task_time.monotonic() + abort_ttl))
            with timed("approach"):
                action._return_to_white_line(
                    runtime,
                    adapter,
                    approach_res,
                    plan_line_fn=plan_frame,
                    skip_zones=skip_zones,
                    initial_frame=approach_res.frame,
                    done_line_dist_px=return_done_dist,
                )
            return ("continue", action.task_time.monotonic() + 1.2)
        cur_target, cur_frame = approach_res.target, approach_res.frame
        cur_water = post_water
        cur_water_frame = approach_res.frame if post_water is not None else None

    chained = 0
    cancel_switches = 0
    last_standing_frame: Frame | None = None
    last_standing_seg: InlandSegResult | None = None
    strict_water_scan = detect_patrol_fish_with_water or detect_fish_with_water
    at_shore_now = approach_res is not None and approach_res.hit_airwall
    chain_ctx = _SchoolChainContext(
        action=action,
        runtime=runtime,
        detect_fish=detect_fish,
        detect_fish_with_water=detect_fish_with_water,
        strict_water_scan=strict_water_scan,
        segment_frame=segment_frame,
        adaptive_tracker=adaptive_tracker,
        skip_zones=skip_zones,
        target_quality=target_quality,
        direct_cast=direct_cast,
        bank_aware=bank_aware,
        at_shore_now=at_shore_now,
        bank_side=bank_side,
    )
    ring: InnerBankRoute | None = patrol.inner_bank if hasattr(patrol, "inner_bank") else None
    while chained < action.MAX_CHAINED_SCHOOL_CATCHES:
        wrap_aim_scan = None
        if ring is not None:
            approached = position_ring_cast(
                runtime, lambda keys, duration: patrol.walk_bank(adapter, keys, duration),
                cur_target, cur_frame, ring=ring, segment=segment_frame,
                water=water_mask if cur_frame is initial_frame else None,
                detect=strict_water_scan, target_quality=target_quality,
                skip_zones=skip_zones, expired=lambda: stop_ctrl.timed_stop() is not None,
                ground_shift=action._measure_ground_shift_px,
                swim=ring.swim if predictive_lead and cur_frame is initial_frame else None,
            )
            if approached is None or (
                direct_cast and not within_pond_cast_reach(approached[0], capture_view_scale(runtime))
            ):
                if runtime.stopped:
                    return ("stopped", next_skip_until)
                if stop_ctrl.timed_stop() is not None:
                    return ("stop", next_skip_until)
                ring.advance_once = True
                runtime.log("当前站位无法抛竿，沿内岸调整后复查鱼影。", detail=True)
                return ("continue", next_skip_until)
            cur_target, cur_frame, cur_water = approached
            cur_water_frame = cur_frame if cur_water is not None else None
            pair = ring.sightings.pair
            partner = pair[1] if pair is not None and pair[0] is cur_target else None
            wrap_aim_scan = paired_bank_scan(cur_frame, cur_target, partner)
        if ring is None and preaim_recenter is not None:
            recentered = preaim_recenter(cur_target, cur_frame)
            if recentered is not None:
                recentered_status = getattr(recentered, "status", "")
                recentered_reason = getattr(recentered, "reason", "")
                recentered_target = getattr(recentered, "target", None)
                recentered_frame = getattr(recentered, "frame", None)
                recentered_water = getattr(recentered, "water_mask", None)
                recentered_elapsed = float(getattr(recentered, "elapsed_s", 0.0) or 0.0)
                if recentered_status == "aligned":
                    if recentered_target is not None:
                        cur_target = recentered_target
                    cur_frame = _fresh_frame_or(cur_frame, recentered_frame)
                    cur_water = recentered_water
                    cur_water_frame = cur_frame if cur_water is not None else None
                    runtime.log(
                        "抛竿前重新对焦完成：目标已回到正前方"
                        f"（{cur_target.cx:.0f},{cur_target.cy:.0f}），"
                        f"耗时 {recentered_elapsed:.2f}s。",
                        detail=True,
                    )
                elif recentered_status == "deferred":
                    if recentered_reason == "stopped" or runtime.stopped:
                        return ("stopped", next_skip_until)
                    return ("continue", max(next_skip_until, task_time.monotonic() + 0.12))
                else:
                    runtime.log(
                        f"抛竿前重新对焦失败（{recentered_reason}），放弃当前鱼影并继续巡逻。",
                        detail=True,
                    )
                    lost = recentered_target or cur_target
                    skip_zones.append(
                        (
                            lost.cx,
                            lost.cy,
                            task_time.monotonic() + SKIP_ZONE_TTL_S,
                        )
                    )
                    return ("continue", max(next_skip_until, task_time.monotonic() + 0.5))
        last_standing_frame = None
        last_standing_seg = None
        outcome = action._fish_confirmed_target(
            runtime,
            adapter,
            c_vision,
            f_vision,
            detector,
            fd_vision,
            adaptive_tracker,
            stop_ctrl,
            net_guard,
            tracker,
            harvest_counts,
            counters,
            skip_zones,
            target=cur_target,
            target_frame=cur_frame,
            motion_lead=motion_lead,
            aim_scan_factory=aim_scan_factory,
            make_locked_aim_detector=make_locked_aim_detector,
            wrap_aim_scan=wrap_aim_scan,
            detect_fish=detect_fish,
            segment_frame=segment_frame,
            detect_fish_with_water=detect_fish_with_water,
            detect_fish_strict_with_water=detect_patrol_fish_with_water,
            detect_weak_fish=detect_weak_fish,
            target_quality=target_quality,
            verify_fish_before_release=verify_fish_before_release,
            predictive_lead=predictive_lead,
            direct_first_move=direct_first_move,
            fast_bite=fast_bite,
            bite_timeout=bite_timeout,
            reel_timeout=reel_timeout,
            auto_eat=auto_eat,
            record_harvest=record_harvest,
            screenshot_dir=screenshot_dir,
            mask_screenshot_uid=mask_screenshot_uid,
            footprints_vision=footprints_vision,
            footprints_state=footprints_state,
            sampler=sampler,
            cast_strategy_key=cast_strategy_key,
            independent_tracker=independent_tracker,
            adaptive_predict=adaptive_predict,
            recast_used=retrying_range,
            chained_cast=chained > 0,
            target_water_mask=cur_water,
            target_water_frame=cur_water_frame,
            knock_gate=knock_gate,
            at_shore=at_shore_now,
            bank_aware=bank_aware,
        )
        retrying_range = False
        if outcome.status == "retry_route":
            patrol.restore_pitch_quick(runtime, adapter)
            # Use the fish's original route coordinates, not its position at the water's edge.
            if approach_res is not None:
                with timed("approach"):
                    action._return_to_white_line(
                        runtime,
                        adapter,
                        approach_res,
                        plan_line_fn=plan_frame,
                        skip_zones=skip_zones,
                        done_line_dist_px=return_done_dist,
                    )
            if not runtime.stopped and stop_ctrl.timed_stop() is None:
                origin = initial_target if not chained and not cancel_switches else cur_target
                counters.range_retry = RouteRecast(origin, patrol.walk_seconds, action.task_time.monotonic())
                runtime.log("鱼塘抛竿越界，继续沿岸巡逻，靠近原鱼影后再试。", detail=True)
            return ("continue", next_skip_until)
        if outcome.status == "stopped":
            return ("stopped", next_skip_until)
        if outcome.status == "network_failed":
            return ("network_disconnected", next_skip_until)
        if outcome.status == "stop":
            return ("stop", next_skip_until)
        if outcome.status == "network_recovered":
            if not action.ensure_fishing_rod_equipped(runtime, adapter, f_vision):
                return ("rod_equip_failed", next_skip_until)
            skip_zones.clear()
            patrol.restore_pitch_quick(runtime, adapter)
            break
        if outcome.status == "cancelled":
            patrol.restore_pitch_quick(runtime, adapter)
            if cancel_switches < 1 and stop_ctrl.check(counters.catches) is None and stop_ctrl.timed_stop() is None:
                alt_cap = runtime.capture()
                if alt_cap is not None:
                    alt_seg = segment_frame(alt_cap)
                    alt_water = (
                        alt_seg.water_mask
                        if (alt_seg is not None and alt_seg.water_px >= 2000)
                        else None
                    )
                    alt_ready = [
                        f
                        for f in filter_castable_inland_fishes(
                            strict_water_scan(alt_cap, alt_water),
                            target_quality=target_quality,
                            skip_zones=skip_zones,
                            now=action.task_time.monotonic(),
                            direct_cast=direct_cast,
                            water_mask=alt_water,
                            bank_aware=bank_aware,
                        )
                        if action.is_ready_to_cast_inland(
                            f,
                            water_mask=alt_water,
                            at_shore=at_shore_now,
                            bank_aware=bank_aware,
                            direct_cast=direct_cast,
                            view_scale=capture_view_scale(runtime),
                        )
                    ]
                    if alt_ready:
                        video_annotations.publish_fish(alt_ready, alt_ready[0])
                        with timed("confirm"):
                            alt_confirmed = action._confirm_inland_fish(
                                runtime,
                                alt_ready[0],
                                detect_fish,
                                target_quality=target_quality,
                                skip_zones=skip_zones,
                                sightings=ring.sightings if ring is not None else None,
                                require_reach=direct_cast,
                                direct_cast=direct_cast,
                                segment_frame=segment_frame,
                                detect_fish_with_water=detect_fish_with_water,
                                bank_aware=bank_aware,
                            )
                        if alt_confirmed is not None:
                            cancel_switches += 1
                            cur_target, cur_frame = alt_confirmed
                            cur_water = alt_water
                            cur_water_frame = alt_cap if alt_water is not None else None
                            continue
                    last_standing_frame = alt_cap
                    last_standing_seg = (
                        alt_seg
                        if (alt_seg is not None and (bank_side != 0 or alt_seg.white_line_px >= 600))
                        else None
                    )
            next_skip_until = action.task_time.monotonic() + inland_cancel_cooldown_s(outcome.cancel_reason)
            break
        if outcome.status == "miss":
            next_skip_until = action.task_time.monotonic() + 1.0
            patrol.restore_pitch_quick(runtime, adapter)
            break

        chained += 1
        patrol.restore_pitch_quick(runtime, adapter)
        if stop_ctrl.check(counters.catches) is not None or stop_ctrl.timed_stop() is not None:
            break
        if ring is not None:
            break
        if chained >= action.MAX_CHAINED_SCHOOL_CATCHES:
            break
        choice = _select_chained_school_target(chain_ctx)
        last_standing_frame = choice.last_frame
        last_standing_seg = choice.last_seg
        if not choice.continue_chain or choice.target is None or choice.frame is None:
            break
        cur_target, cur_frame = choice.target, choice.frame
        cur_water = choice.water
        cur_water_frame = choice.water_frame

    if approach_res is not None:
        with timed("approach"):
            if (
                patrol.legacy_white_line
                or bank_side != 0
                or outcome.status == "network_recovered"
                or stop_ctrl.check(counters.catches) is not None
                or stop_ctrl.timed_stop() is not None
            ):
                action._return_to_white_line(
                    runtime,
                    adapter,
                    approach_res,
                    plan_line_fn=plan_frame,
                    skip_zones=skip_zones,
                    initial_frame=last_standing_frame,
                    initial_seg=last_standing_seg,
                    plan_line_with_seg=plan_frame_with_seg,
                    allow_cv_fallback=(bank_side == 0),
                    done_line_dist_px=return_done_dist,
                )
            else:
                patrol.resume_from_shore(
                    runtime, adapter, approach_res, plan_frame, skip_zones,
                    initial_frame=last_standing_frame,
                    initial_seg=last_standing_seg,
                    plan_line_with_seg=plan_frame_with_seg,
                )
    return ("continue", next_skip_until)
