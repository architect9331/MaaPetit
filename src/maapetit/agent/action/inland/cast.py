from __future__ import annotations

import math
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any
from maapetit.agent.adaptive_flick import raw_size, scene_sample
from maapetit.agent.claim_assist import CollectionAssistVision, HudFootprintsClaimState
from maapetit.agent.coastal_samples import CoastalSampleCollector, submit_aim_samples
from maapetit.agent.cast_aim_forward_learning import (
    describe_learning_update,
    learn_from_verified_catch,
)
from maapetit.agent.cast_aim_forward_reach import ForwardReachStore
from maapetit.agent.cast_aim_reach import CastAimReachMap
from maapetit.agent.coastal_vision import (
    AimResult,
    CoastalAdaptiveTracker,
    CoastalVision,
    FishShadow,
    detect_runtime_reticle,
    resolve_inland_cast_strategy,
)
from maapetit.agent.daily.exploration import DialogueDetector
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_audio import KnockGate
from maapetit.agent.fishing_shared import (
    CastCaught,
    CastDurationReached,
    CastEscaped,
    CastMiss,
    CastNetworkFailed,
    CastNetworkRecovered,
    CastReelOutcome,
    CastStamina,
    CastStopped,
    FallbackEatBlocked,
    FallbackEatStopped,
    FallbackEatUnconfirmed,
    try_fallback_eat,
)
from maapetit.agent.fishing_bite import BiteProbe
from maapetit.agent.fishing_stats import FishingSessionTracker
from maapetit.agent.fishing_stop import FishingStopController
from maapetit.agent.fishing_vision import FishingVision
from maapetit.agent.stamina import FoodVision
from maapetit.agent.img_types import Frame
from maapetit.agent.inland_ai import InlandSegResult
from maapetit.agent.inland_fishing_vision import (
    SKIP_ZONE_OUT_OF_RANGE_TTL_S,
    SKIP_ZONE_TTL_S,
    SkipZone,
    filter_castable_inland_fishes,
    infer_cancel_hint,
)
from maapetit.agent.navigation.controller import ForegroundInput
from maapetit.agent.network_recovery import NetworkReconnectGuard
from maapetit.agent.time_budget import timed
from maapetit.agent.task_control import task_time
from .settings import (
    RECAST_SEARCH_RADIUS_PX,
    RECAST_SAME_SPOT_MIN_DIST_PX,
    _INLAND_MODE_CONFIG,
    _INLAND_CAST_REEL_POLICY,
)
from .state import _AIM_WINDOW_DEFAULT_S, _SessionCounters, _FishAttemptOutcome
from .shore import FishDetectorFn
from .patrol import _timed_stop_label
from .audit import _FishAudit
from .timing import _inland_aim_window_default_s


def _fish_confirmed_target(
    runtime: Runtime,
    adapter: ForegroundInput,
    coastal_vision: CoastalVision,
    fishing_vision: FishingVision,
    detector: DialogueDetector,
    food_vision: FoodVision,
    adaptive_tracker: CoastalAdaptiveTracker,
    stop_ctrl: FishingStopController,
    network_guard: NetworkReconnectGuard,
    stats_tracker: FishingSessionTracker,
    harvest_counts: Counter[str],
    counters: _SessionCounters,
    skip_zones: list[SkipZone],
    *,
    target: FishShadow,
    target_frame: Frame,
    aim_scan_factory: Callable[[], FishDetectorFn] | None = None,
    make_locked_aim_detector: Callable[[Frame | None, Frame | None], FishDetectorFn] | None = None,
    wrap_aim_scan: Callable[[FishDetectorFn], FishDetectorFn] | None = None,
    detect_fish: FishDetectorFn,
    segment_frame: Callable[[Frame], InlandSegResult | None] | None = None,
    detect_fish_with_water: Callable[[Frame, Frame | None], list[FishShadow]] | None = None,
    detect_fish_strict_with_water: Callable[[Frame, Frame | None], list[FishShadow]] | None = None,
    detect_weak_fish: Callable[[Frame, Frame], list[FishShadow]] | None = None,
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
    independent_tracker: CoastalAdaptiveTracker | None = None,
    recast_used: bool = False,
    chained_cast: bool = False,
    target_water_mask: Frame | None = None,
    target_water_frame: Frame | None = None,
    knock_gate: KnockGate | None = None,
    adaptive_predict: bool = False,
    at_shore: bool = False,
    bank_aware: bool = False,
    planner_reach_map: CastAimReachMap | None = None,
    reach_direction: str = "",
    forward_reach_store: ForwardReachStore | None = None,
    audit: _FishAudit | None = None,
) -> _FishAttemptOutcome:
    """Run strict reticle aim -> cast -> bite wait -> reel -> settle for one confirmed inland fish."""
    from .. import inland_lake_fishing as action

    exhausted_recoveries = 0
    cur_target = target
    cur_frame = target_frame
    # The legacy reach map is planner-only input for the independent aim engine.
    aim_reach_map = planner_reach_map
    cur_water = target_water_mask
    cur_water_frame = target_water_frame if target_water_frame is not None else (
        target_frame if target_water_mask is not None else None
    )
    attempt_started = task_time.monotonic()
    last_aim: AimResult | None = None
    last_aim_elapsed: float | None = None
    last_reel: CastReelOutcome | None = None

    def _attempt_log(
        outcome_name: str,
        *,
        cause: str = "",
        early: bool = False,
        **extra: Any,
    ) -> None:
        if audit is None:
            return
        audit.note_cast_end(
            target=cur_target,
            outcome=outcome_name,
            cause=cause,
            early=early,
            aim=last_aim,
            aim_s=last_aim_elapsed,
            reel=last_reel,
            attempt_s=max(0.0, task_time.monotonic() - attempt_started),
            chained=chained_cast,
            recast_used=recast_used,
            target_source=str(getattr(cur_target, "source", "")),
            counters=counters,
            **extra,
        )

    def _end(
        result: _FishAttemptOutcome,
        *,
        cause: str = "",
        early: bool = False,
        audit_outcome: str | None = None,
        **extra: Any,
    ) -> _FishAttemptOutcome:
        _attempt_log(
            audit_outcome or result.status,
            cause=cause or (result.cancel_reason or ""),
            early=early,
            **extra,
        )
        return result

    def _timed_stop_pending() -> bool:
        return stop_ctrl.timed_stop() is not None

    def _retry_candidates(
        img: Frame,
        *,
        exclude_near: tuple[float, float] | None = None,
    ) -> list[FishShadow]:
        water_mask: Frame | None = None
        if segment_frame is not None:
            seg = segment_frame(img)
            water_mask = (
                seg.water_mask
                if seg is not None and seg.water_px >= 2000
                else None
            )
        if detect_fish_strict_with_water is not None and water_mask is not None:
            fishes = detect_fish_strict_with_water(img, water_mask)
        elif detect_fish_with_water is not None and water_mask is not None:
            fishes = detect_fish_with_water(img, water_mask)
        else:
            fishes = detect_fish(img)
        ready = filter_castable_inland_fishes(
            fishes,
            target_quality=target_quality,
            skip_zones=skip_zones,
            now=action.task_time.monotonic(),
            water_mask=water_mask,
            bank_aware=cast_strategy_key == "adaptive_flick",
        )
        ready = [
            f
            for f in ready
            if action.is_ready_to_cast_inland(f, water_mask=water_mask, at_shore=at_shore, bank_aware=bank_aware)
        ]
        if exclude_near is not None:
            ex, ey = exclude_near
            ready = [f for f in ready if math.hypot(f.cx - ex, f.cy - ey) >= RECAST_SAME_SPOT_MIN_DIST_PX]
        return ready

    gold_tag = "金边高品质" if cur_target.is_gold else ""
    runtime.log(
        f"沿线发现并确认{gold_tag}鱼影（位置 {int(cur_target.cx)},{int(cur_target.cy)}，距 {int(cur_target.dist_to_player)}px），开始闭环瞄准抛竿。",
        detail=True,
    )

    def _note_detected_escape(
        fish_xy: tuple[float, float],
        ref_xy: tuple[int, int],
        limit_px: float,
        distance_px: float,
        elapsed_s: float,
    ) -> None:
        if independent_tracker is None:
            return
        # This callback is invoked only after a positive fish detection outside
        # the landing radius, so it is a valid speed-threshold failure sample.
        change = independent_tracker.confirm_cast_miss(confirmed_detected=True)
        if change is not None and change[2]:
            runtime.log(
                "移动抛竿速度档自学习：确认已检测到的鱼影离开落点范围，"
                f"直接档 {change[0]:.0f}→{independent_tracker.moving_speed_range.direct_max_speed_px_s:.0f}px/s，"
                f"预判档 {change[1]:.0f}→{independent_tracker.moving_speed_range.predict_max_speed_px_s:.0f}px/s。",
                detail=True,
            )

    while True:
        last_aim = None
        last_aim_elapsed = None
        last_reel = None
        attempt_started = task_time.monotonic()
        if audit is not None:
            audit.begin_cast(
                cur_target,
                target_source=str(getattr(cur_target, "source", "")),
                chained=chained_cast,
                counters=counters,
            )
        if _timed_stop_pending():
            counters.stop_reason = _timed_stop_label(stop_ctrl)
            return _end(
                _FishAttemptOutcome("stop"), cause="timed_stop_pending", early=True
            )

        aim_engine = resolve_inland_cast_strategy(cast_strategy_key).aim_engine
        if direct_first_move and aim_engine != "independent" and cast_strategy_key != "adaptive_flick":
            adaptive_tracker.begin_flick(runtime, "pond", pond_motion=cast_strategy_key == "predictive_flick")
        ocean_side, cancel_dir = infer_cancel_hint(cur_target)
        aim_start = action.task_time.monotonic()
        window_default_s = _inland_aim_window_default_s(cast_strategy_key)
        window_timeout = counters.flick_window.timeout(cur_target, default_s=window_default_s)
        if window_timeout < window_default_s - 0.05:
            runtime.log(
                f"近期连续快速命中，本竿瞄准时限缩短为 {window_timeout:.1f}s。",
                detail=True,
            )
        with timed("aim"):
            aim_fish_detector = detect_fish
            if aim_engine != "independent":
                if aim_scan_factory is not None:
                    aim_fish_detector = aim_scan_factory()
                elif make_locked_aim_detector is not None:
                    aim_fish_detector = make_locked_aim_detector(cur_water_frame, cur_water)
            if wrap_aim_scan is not None:
                aim_fish_detector = wrap_aim_scan(aim_fish_detector)
            if aim_engine == "independent":
                from maapetit.agent.cast_aim_entry import aim_and_cast_reticle_v2

                aim_res: AimResult = aim_and_cast_reticle_v2(
                    runtime,
                    adapter,
                    coastal_vision,
                    fishing_vision,
                    mode="strict",
                    timeout_s=window_timeout,
                    initial_target=cur_target,
                    ocean_side=ocean_side,
                    cancel_direction=cancel_dir,
                    target_quality=target_quality,
                    fish_detector=aim_fish_detector,
                    abort_check=lambda _frame, _ret: stop_ctrl.timed_stop(),
                    verify_fish_before_release=verify_fish_before_release,
                    predictive_lead=predictive_lead,
                    direct_first_move=direct_first_move,
                    unhide_upward_on_miss=True,
                    calibration_mode="pond",
                    session_tracker=independent_tracker,
                    adaptive_predict=adaptive_predict,
                    reach_map=aim_reach_map,
                )
            else:
                aim_res = action.aim_and_cast_reticle(
                    runtime,
                    adapter,
                    coastal_vision,
                    fishing_vision,
                    mode="strict",
                    timeout_s=window_timeout,
                    initial_target=cur_target,
                    ocean_side=ocean_side,
                    cancel_direction=cancel_dir,
                    target_quality=target_quality,
                    fish_detector=aim_fish_detector,
                    tracker=adaptive_tracker,
                    abort_check=lambda _frame, _ret: stop_ctrl.timed_stop(),
                    verify_fish_before_release=verify_fish_before_release,
                    predictive_lead=predictive_lead,
                    motion_lead=motion_lead,
                    adaptive_mode="pond" if cast_strategy_key == "adaptive_flick" else None,
                    direct_first_move=direct_first_move,
                    unhide_upward_on_miss=True,
                    confirm_unseen_hit=(
                        direct_first_move and chained_cast and cast_strategy_key != "adaptive_flick"
                    ),
                    initial_frame=cur_frame,
                    food_vision=food_vision,
                )
        last_aim = aim_res
        last_aim_elapsed = max(0.0, task_time.monotonic() - aim_start)
        # The independent engine has the same dynamic timeout contract as the
        # legacy path; both contribute observations to the shared window.
        window_note = counters.flick_window.observe(cur_target, aim_res, action.task_time.monotonic() - aim_start)
        if window_note == "moving":
            runtime.log(
                "目标在瞄准期间明显移动，清空快速命中记录并恢复默认瞄准时限。",
                detail=True,
            )
        elif window_note == "cleared":
            runtime.log(
                f"本次瞄准未正常命中（{aim_res.status}/{aim_res.cancel_reason or '无取消原因'}），清空快速命中记录。",
                detail=True,
            )
        if direct_first_move and aim_engine != "independent" and cast_strategy_key != "adaptive_flick":
            adaptive_tracker.finish_flick(runtime, aim_res)
        if aim_res.status == "stopped" or runtime.stopped:
            counters.stop_reason = "手动停止"
            return _end(
                _FishAttemptOutcome("stopped"),
                cause="runtime_stopped" if runtime.stopped else "aim_stopped",
                early=True,
            )
        if aim_res.status == "cancelled" and aim_res.cancel_reason in ("duration_reached", "no_catch_reached"):
            counters.stop_reason = _timed_stop_label(stop_ctrl)
            return _end(
                _FishAttemptOutcome("stop"),
                cause=aim_res.cancel_reason,
                early=True,
            )
        if aim_res.status == "cancelled":
            counters.aim_cancels += 1
            reason = aim_res.cancel_reason or "timeout"
            counters.cancel_reasons[reason] += 1
            if sampler is not None:
                submit_aim_samples(
                    sampler,
                    aim_res,
                    pre_aim_frame=cur_frame,
                    target=cur_target,
                    extra_meta={"cast_strategy": cast_strategy_key or None},
                    miss_event="inland_reticle_miss",
                )
            if reason == "out_of_range" and not recast_used:
                # Defer the skip zone: the same fish must remain detectable on the route.
                return _end(
                    _FishAttemptOutcome("retry_route", cancel_reason=reason),
                    cause=reason,
                    early=True,
                )
            runtime.log(
                f"{_aim_cancel_log_text(reason, aim_res.timeout_class)}，"
                "已跳过该位置并继续巡逻。",
                detail=True,
            )
            skip_ttl = SKIP_ZONE_OUT_OF_RANGE_TTL_S if reason == "out_of_range" else SKIP_ZONE_TTL_S
            skip_zones.append((cur_target.cx, cur_target.cy, action.task_time.monotonic() + skip_ttl))
            return _end(
                _FishAttemptOutcome("cancelled", cancel_reason=reason),
                cause=reason,
                early=True,
            )

        bite_probe = BiteProbe(fast_bite, aim_res.drop_xy, session=counters.bite_stats)
        loop_outcome: CastReelOutcome
        if aim_res.status == "stamina":
            loop_outcome = CastStamina(frame=aim_res.frame)
        else:
            on_landing = None
            profile = adaptive_tracker.adaptive_profile if cast_strategy_key == "adaptive_flick" else None
            if (profile is not None and aim_res.status == "hit_cast" and aim_res.drop_xy is not None
                    and aim_res.aim_frame is not None and profile.size == raw_size(runtime)):
                drop = aim_res.drop_xy
                before = scene_sample(aim_res.aim_frame)

                def on_landing(frame: Frame, bobber: tuple[int, int]) -> None:
                    if profile is not None and profile.size == raw_size(runtime):
                        profile.record_landing(before, frame, drop, bobber)

            if knock_gate is not None:
                knock_gate.arm(aim_res.released_at)
            check_escape, reset_escape = action._make_inland_escape_checker(
                detect_fish,
                aim_res.drop_xy,
                bite_probe=bite_probe,
                segment_frame=segment_frame,
                detect_fish_with_water=detect_fish_with_water,
                detect_weak_fish=detect_weak_fish,
                runtime=runtime,
                flick=direct_first_move,
                gold_target=(
                    cur_target.is_gold
                    or bool(aim_res.target_is_gold)
                    or target_quality == "gold_only"
                ),
                resume_after_ripple=cast_strategy_key == "predictive_flick",
                on_landing=on_landing,
                on_detected_escape=_note_detected_escape,
                bite_timeout=bite_timeout,
            )
            loop_outcome = action.finish_cast_and_reel(
                runtime,
                adapter,
                fishing_vision,
                detector,
                food_vision,
                policy=_INLAND_CAST_REEL_POLICY,
                bite_probe=bite_probe,
                bite_timeout=bite_timeout,
                reel_timeout=reel_timeout,
                record_harvest=record_harvest,
                cast_idx=counters.casts + 1,
                detect_radiant=True,
                screenshot_dir=screenshot_dir,
                mask_screenshot_uid=mask_screenshot_uid,
                detect_reticle=(
                    (lambda img: detect_runtime_reticle(coastal_vision, runtime, img))
                    if coastal_vision.reticle_ready
                    else None
                ),
                duration_expired_fn=_timed_stop_pending,
                network_guard=network_guard,
                check_escape=check_escape,
                reset_escape=reset_escape,
                # A broken line also restores the idle HUD; require a toast or dialogue.
                require_catch_evidence=True,
                knock_gate=knock_gate,
            )
            if (
                isinstance(loop_outcome, CastCaught)
                and loop_outcome.is_radiant
                and not loop_outcome.stopped
                and not runtime.stopped
            ):
                action.emit_radiant_catch(
                    mode="inland_lake",
                    fish_name=loop_outcome.name,
                    cast_index=counters.casts + 1,
                )

        last_reel = loop_outcome
        if isinstance(loop_outcome, CastStopped) or (runtime.stopped and not isinstance(loop_outcome, CastCaught)):
            counters.stop_reason = "手动停止"
            return _end(
                _FishAttemptOutcome("stopped"),
                cause="runtime_stopped" if runtime.stopped else "cast_stopped",
                early=True,
            )
        if isinstance(loop_outcome, CastNetworkFailed):
            counters.stop_reason = loop_outcome.message
            return _end(
                _FishAttemptOutcome("network_failed"),
                cause="network_failed",
                early=True,
            )
        if isinstance(loop_outcome, CastNetworkRecovered):
            return _end(
                _FishAttemptOutcome("network_recovered"),
                cause="network_recovered",
                early=True,
            )
        if isinstance(loop_outcome, CastDurationReached):
            counters.stop_reason = _timed_stop_label(stop_ctrl)
            return _end(
                _FishAttemptOutcome("stop"),
                cause="duration_reached",
                early=True,
            )

        if isinstance(loop_outcome, CastStamina):
            eat_res = try_fallback_eat(
                runtime,
                food_vision,
                loop_outcome.frame if loop_outcome.frame is not None else cur_frame,
                auto_eat=auto_eat,
                exhausted_recoveries=exhausted_recoveries,
                reason="抛竿时检测到角色没有力气",
                mode=_INLAND_MODE_CONFIG,
                cast_strategy_key=cast_strategy_key,
                eat_metrics=counters.eat_metrics,
                fishing_vision=fishing_vision,
                adapter=adapter,
                dialogue_detector=detector,
            )
            exhausted_recoveries = eat_res.next_recoveries
            if isinstance(eat_res, FallbackEatStopped) or runtime.stopped:
                counters.stop_reason = "手动停止"
                return _end(
                    _FishAttemptOutcome("stopped"),
                    cause="stamina_eat_stopped",
                    early=True,
                )
            if isinstance(eat_res, (FallbackEatBlocked, FallbackEatUnconfirmed)):
                counters.stop_reason = eat_res.stop_reason
                return _end(
                    _FishAttemptOutcome("stop"),
                    cause=str(getattr(eat_res, "stop_reason", "") or "stamina_eat_blocked"),
                    early=True,
                )
            counters.eats += eat_res.eaten
            runtime.log("体力已恢复，原地重新确认刚才的鱼影。", detail=True)
            refreshed = action.reacquire_nearby_fish(runtime, cur_target, _retry_candidates)
            if refreshed is None:
                return _end(
                    _FishAttemptOutcome("miss"),
                    cause="stamina_reacquire_failed",
                    early=True,
                )
            _attempt_log(
                "miss",
                cause="stamina_retry",
                early=True,
                refreshed_target=audit.fish_ref(refreshed[0]) if audit is not None else None,
            )
            cur_target, cur_frame = refreshed
            cur_water = None
            cur_water_frame = None
            continue

        counters.casts += 1
        if isinstance(loop_outcome, CastCaught):
            counters.catches += 1
            stop_ctrl.note_catch()
            if independent_tracker is not None:
                promoted = independent_tracker.confirm_cast_caught()
                if promoted is not None:
                    runtime.log(
                        "移动抛竿速度档自学习：实际钓获，"
                        f"直接档≤{independent_tracker.moving_speed_range.direct_max_speed_px_s:.0f}px/s，"
                        f"预判档≤{independent_tracker.moving_speed_range.predict_max_speed_px_s:.0f}px/s。",
                        detail=True,
                    )
            if sampler is not None:
                submit_aim_samples(
                    sampler,
                    aim_res,
                    pre_aim_frame=cur_frame,
                    target=cur_target,
                    bite_outcome="new_catch" if loop_outcome.is_new else "caught",
                    catch_name=loop_outcome.name,
                    catch_rarity=loop_outcome.rarity,
                    catch_badge_bgr=loop_outcome.badge_bgr,
                    extra_meta={"cast_strategy": cast_strategy_key or None},
                    miss_event="inland_reticle_miss",
                )
            if record_harvest and loop_outcome.name:
                harvest_counts[loop_outcome.name] += 1
            if cur_target.is_gold:
                counters.gold_catches += 1
            if loop_outcome.is_new:
                counters.new_catches += 1
            stats_tracker.try_detect_account(runtime)
            stats_tracker.record_catch(
                loop_outcome.name,
                timing=loop_outcome.timing,
                is_gold=cur_target.is_gold,
                rarity=loop_outcome.rarity,
                is_radiant=loop_outcome.is_radiant,
                is_new=loop_outcome.is_new,
                casts=counters.casts,
                eats=counters.eats,
                timeouts=counters.misses,
            )
            if forward_reach_store is not None:
                try:
                    update = learn_from_verified_catch(
                        forward_reach_store,
                        reach_direction,
                        (cur_target.cx, cur_target.cy),
                        audit=audit,
                    )
                    line = describe_learning_update(update)
                    if line:
                        runtime.log(line, detail=True)
                except Exception as exc:
                    runtime.log(
                        f"前向可达自学习异常：{type(exc).__name__}: {exc}",
                        detail=True,
                    )
            if loop_outcome.stopped or runtime.stopped:
                counters.stop_reason = "手动停止"
                return _end(
                    _FishAttemptOutcome("stopped"),
                    cause="caught_then_stopped",
                    early=True,
                    audit_outcome="caught",
                    catch_name=loop_outcome.name,
                    rarity=loop_outcome.rarity,
                    is_new=bool(loop_outcome.is_new),
                    is_radiant=bool(loop_outcome.is_radiant),
                )
            if footprints_vision is not None and footprints_vision.ready and not runtime.stopped:
                acct: object = getattr(stats_tracker, "account_key", None)
                fp_account = acct if (isinstance(acct, str) and acct and acct != "default") else None
                is_timed_fp = bool(
                    getattr(footprints_state, "is_scheduled_mode", False)
                    or getattr(footprints_state, "is_periodic_mode", False)
                )
                fp_due = (
                    action.is_scheduled_footprints_claim_due(
                        footprints_state,
                        now_fn=action.task_time.monotonic,
                        account_key=fp_account,
                    )
                    if is_timed_fp
                    else action.task_time.monotonic() >= footprints_state.cooldown_until
                )
                if fp_due:
                    cap = runtime.capture()
                    if cap is not None:
                        action.maybe_claim_hud_footprints(
                            runtime,
                            cap,
                            footprints_vision,
                            footprints_state,
                            adapter=adapter,
                            now_fn=action.task_time.monotonic,
                            account_key=fp_account,
                        )
            return _end(
                _FishAttemptOutcome("caught"),
                audit_outcome="caught",
                catch_name=loop_outcome.name,
                rarity=loop_outcome.rarity,
                is_new=bool(loop_outcome.is_new),
                is_radiant=bool(loop_outcome.is_radiant),
            )

        if isinstance(loop_outcome, CastEscaped):
            counters.escaped += 1
            bite_out_tag = "escaped"
            miss_cause = "escaped"
        else:
            counters.misses += 1
            miss_cause = loop_outcome.cause if isinstance(loop_outcome, CastMiss) else ""
            if isinstance(loop_outcome, CastMiss) and loop_outcome.cause:
                counters.miss_causes[loop_outcome.cause] += 1
            bite_out_tag = "miss"
        # A confirmed detected escape was already scored by
        # _note_detected_escape (which consumes the attempt).  If it is still
        # pending here, it is an unconfirmed escape; score it at unconfirmed
        # confidence.  Only escapes and pre-bite landing misses are attributable
        # to the release speed; wait, bite and post-bite reel failures merely
        # clear the pending sample.
        if independent_tracker is not None:
            if independent_tracker.has_release_attempt and (
                isinstance(loop_outcome, CastEscaped)
                or (
                    isinstance(loop_outcome, CastMiss)
                    and loop_outcome.speed_attributable
                )
            ):
                change = independent_tracker.confirm_cast_miss(
                    confirmed_detected=False
                )
                if change is not None and change[2]:
                    outcome = (
                        "cast_escaped"
                        if isinstance(loop_outcome, CastEscaped)
                        else f"cast_miss:{loop_outcome.cause or 'unknown'}"
                    )
                    runtime.log(
                        "移动抛竿速度档自学习：失败样本，"
                        f"outcome={outcome}, "
                        "confirmed_detected=false, "
                        f"直接档 {change[0]:.0f}→"
                        f"{independent_tracker.moving_speed_range.direct_max_speed_px_s:.0f}px/s，"
                        f"预判档 {change[1]:.0f}→"
                        f"{independent_tracker.moving_speed_range.predict_max_speed_px_s:.0f}px/s。",
                        detail=True,
                    )
            else:
                independent_tracker.clear_release_attempt()
        # 补抛可能紧接着开始，先保存本竿结果，避免等到下一次钓获才更新。
        stats_tracker.try_detect_account(runtime, frame=cur_frame)
        stats_tracker.sync(
            casts=counters.casts, eats=counters.eats,
            escaped=counters.escaped, timeouts=counters.misses,
        )
        stats_tracker.flush(force=True)
        if sampler is not None:
            submit_aim_samples(
                sampler,
                aim_res,
                pre_aim_frame=cur_frame,
                target=cur_target,
                bite_outcome=bite_out_tag,
                extra_meta={"cast_strategy": cast_strategy_key or None},
                miss_event="inland_reticle_miss",
            )
        if (
            not recast_used
            and not _timed_stop_pending()
            and (isinstance(loop_outcome, CastEscaped) or loop_outcome.frame is not None)
        ):
            recast_exclude = (float(cur_target.cx), float(cur_target.cy))
            refreshed = action.reacquire_nearby_fish(
                runtime,
                cur_target,
                lambda img: _retry_candidates(img, exclude_near=recast_exclude),
                first_frame=loop_outcome.frame,
                search_radius_px=RECAST_SEARCH_RADIUS_PX,
            )
            if refreshed is not None:
                recast_used = True
                if isinstance(loop_outcome, CastMiss) and loop_outcome.cause == "no_knock":
                    runtime.log("未听到碰钩声，收竿后原地快速补抛一次。", detail=True)
                else:
                    runtime.log("鱼影游离落点，收竿后原地快速补抛一次。", detail=True)
                _attempt_log(
                    bite_out_tag,
                    cause=miss_cause,
                    early=False,
                    recast_follow=True,
                    recast_target=audit.fish_ref(refreshed[0]) if audit is not None else None,
                )
                cur_target, cur_frame = refreshed
                cur_water = None
                cur_water_frame = None
                continue
        skip_zones.append((cur_target.cx, cur_target.cy, action.task_time.monotonic() + SKIP_ZONE_TTL_S))
        return _end(
            _FishAttemptOutcome("miss"),
            cause=miss_cause,
            audit_outcome=bite_out_tag,
        )


def _aim_cancel_log_text(reason: str, timeout_class: str | None) -> str:
    """Human log wording for an aim-cancel outcome; never touches the outcome itself."""
    if reason == "timeout":
        if timeout_class == "hit_locked_release_rejected":
            return f"鱼塘鱼影瞄准已有实线锁定，但安全复核未通过、未完成释放（{reason}）"
        if timeout_class in (None, "no_solid_hit"):
            return f"鱼塘鱼影瞄准未锁定实线（{reason}）"
        return f"鱼塘鱼影瞄准超时（{reason}，timeout_class={timeout_class}）"
    return f"鱼塘鱼影瞄准未锁定实线（{reason}）"
