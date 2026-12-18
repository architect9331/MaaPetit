from __future__ import annotations

from dataclasses import replace
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np

from maapetit.agent import coastal_vision as cv_mod
from maapetit.agent import fishing_vision as fv_mod


_F0 = np.zeros((720, 1280, 3), dtype=np.uint8)
_F1 = np.full((720, 1280, 3), 25, dtype=np.uint8)
_F2 = np.full((720, 1280, 3), 50, dtype=np.uint8)
_F3 = np.full((720, 1280, 3), 75, dtype=np.uint8)


def _ret(state: str, cx: int, cy: int) -> cv_mod.CastReticle:
    if state == "hit":
        return cv_mod.CastReticle("hit", cx, cy, 0.95, 0.97, 0, 195)
    if state == "red":
        return cv_mod.CastReticle("red", cx, cy, 0.9, 0.8, 0, 100)
    return cv_mod.CastReticle("miss", cx, cy, 0.9, 0.4, 8, 50)


def _fish(cx: int, cy: int, *, dist: int = 160, is_gold: bool = False) -> cv_mod.FishShadow:
    return cv_mod.FishShadow(cx, cy, 400, 82, (cx - 20, cy - 15, 40, 30), dist, is_gold, "ai_gold" if is_gold else "ai_fish")


def _tracker(gx: float, gy: float, *, samples: int = 2, seeded: tuple[float | None, float | None] | None = None) -> cv_mod.CoastalAdaptiveTracker:
    from maapetit.agent.flick_calibration import GainHistory

    tr = cv_mod.CoastalAdaptiveTracker()
    for _ in range(samples):
        tr.record_reticle_gain(gx, gy)
    if seeded is not None:
        tr._gain_history = GainHistory(seeded)
    return tr


def _aim_rt(capture=None, *, logs: list[str] | None = None, sleep=None, viewport=None) -> SimpleNamespace:
    if capture is None:
        cap = lambda: _F0
    elif callable(capture):
        cap = capture
    else:
        it, last = iter(capture), capture[-1]
        cap = lambda: next(it, last)
    return SimpleNamespace(
        controller=object(), stopped=False, capture_vertical_scale=1.0, frame_viewport=viewport,
        capture=cap, sleep=sleep or (lambda _s: None),
        log=(lambda m, **_kw: logs.append(m)) if logs is not None else (lambda *_a, **_kw: None),
        find_text=lambda *_a, **_kw: None,
    )


def _run_aim(
    rings,
    target: cv_mod.FishShadow,
    *,
    tracker: cv_mod.CoastalAdaptiveTracker,
    frames=_F0,
    rt: SimpleNamespace | None = None,
    logs: list[str] | None = None,
    sleep=None,
    ocean_side: str = "right",
    verify: bool = True,
    direct: bool = True,
    unhide: bool = False,
    move_fn=None,
    fish_detector=None,
) -> tuple[cv_mod.AimResult, list[tuple[int, int]], dict[int, tuple[int, int]]]:
    if rt is None:
        rt = _aim_rt(frames if callable(frames) or isinstance(frames, (list, tuple)) else (lambda: frames), logs=logs, sleep=sleep)
    ad = SimpleNamespace(release=lambda: None, check=lambda: None)
    fv_stub = SimpleNamespace(tool_tab_ready=False, rod_action_ready=False)
    moves: list[tuple[int, int]] = []
    grouped: dict[int, tuple[int, int]] = {}
    step = [-1]
    r_fn = rings if callable(rings) else (lambda *_a, _it=iter(rings), **_kw: next(_it, None))

    def _det(*a, **kw):
        step[0] += 1
        return r_fn(*a, **kw)

    def _mv(c, dx: int, dy: int, **kw) -> bool:
        ok = True if move_fn is None else bool(move_fn(c, dx, dy, **kw))
        if ok:
            moves.append((dx, dy))
            px, py = grouped.get(step[0], (0, 0))
            grouped[step[0]] = (px + dx, py + dy)
        return ok

    with (
        patch("maapetit.agent.fishing_vision.set_left_hold"),
        patch("maapetit.agent.navigation.controller.relative_camera", side_effect=_mv),
    ):
        res = cv_mod.aim_and_cast_reticle(
            rt, ad, SimpleNamespace(detect_cast_reticle=_det), fv_stub,  # type: ignore[arg-type]
            mode="strict", initial_target=target, ocean_side=ocean_side,
            fish_detector=fish_detector or (lambda _f: [target]),
            tracker=tracker, verify_fish_before_release=verify,
            predictive_lead=False, direct_first_move=direct, unhide_upward_on_miss=unhide,
        )
    return res, moves, grouped


def _run_confirm(
    ret: cv_mod.CastReticle,
    fish: cv_mod.FishShadow,
    servo: cv_mod._ReticleServo,
    *,
    rt: SimpleNamespace | None = None,
    detect_reticle=None,
    scan_fish=None,
    abort_check=None,
    move_fn=None,
    monotonic_fn=None,
    aim_deadline: float = 4.5,
    center_nudges_done: int = 0,
    quality_policy: str = "all",
    reuse_frame: np.ndarray | None = None,
    reuse_anchor_xy: tuple[int, int] | None = None,
    confirm_unseen_hit: bool = False,
    confirm_fragmented_unseen_hit: bool = False,
):
    return cv_mod._confirm_verified_hit(
        ret=ret, phase=cv_mod._ApproachTarget(target=cv_mod._TrackedFish.from_live(fish, 0.0)),
        now_t=0.0, aim_deadline=aim_deadline, center_nudges_done=center_nudges_done,
        quality_policy=quality_policy, runtime=rt or _aim_rt(), servo=servo,  # type: ignore[arg-type]
        evidence=cv_mod._AimEvidence(last_frame=_F0),
        detect_reticle=detect_reticle or (lambda _f, _h: ret),
        scan_fish=scan_fish or (lambda _f, _ex, _snap: [fish]),
        abort_check=abort_check, move_fn=move_fn or (lambda *_a, **_kw: True),
        monotonic_fn=monotonic_fn or (lambda: 0.0),
        reuse_frame=reuse_frame, reuse_anchor_xy=reuse_anchor_xy, confirm_unseen_hit=confirm_unseen_hit,
        confirm_fragmented_unseen_hit=confirm_fragmented_unseen_hit,
    )


def _run_cancel_pull(
    servo: cv_mod._ReticleServo,
    start_ret: cv_mod.CastReticle | None,
    detect_reticle,
    *,
    ocean_side: str | None = "left",
    cancel_direction: str | None = None,
    reason: str = "timeout",
    abort_triggered: bool = False,
    fast_red_release: bool = False,
    scaled_cancel_pull: bool = True,
    verify: bool = True,
    move_fn=None,
) -> tuple[cv_mod._ReleasePlan, list[tuple[int, int]], list[tuple[int, int]], list[str]]:
    logs, all_moves, attempt_sums, cur = [], [], [], [0, 0]
    d_fn = detect_reticle if callable(detect_reticle) else (lambda _f, _h, _it=iter(detect_reticle): next(_it, None))

    def _rec_move(c, dx: int, dy: int, **kw):
        ok = True if move_fn is None else move_fn(c, dx, dy, **kw)
        all_moves.append((dx, dy))
        cur[0] += dx
        cur[1] += dy
        return ok

    def _cap() -> np.ndarray:
        attempt_sums.append((cur[0], cur[1]))
        cur[0] = cur[1] = 0
        return _F0

    plan = cv_mod._execute_cancel_pull(
        cv_mod._ExitNeedCancelPull(reason=reason, abort_triggered=abort_triggered, target=None),
        runtime=_aim_rt(_cap, logs=logs), servo=servo,  # type: ignore[arg-type]
        evidence=cv_mod._AimEvidence(last_frame=_F0, last_ret=start_ret),
        detect_reticle=d_fn, move_fn=_rec_move, ocean_side=ocean_side, cancel_direction=cancel_direction,
        verify_fish_before_release=verify, quality_policy="all", track_coastal_target=True,
        fast_red_release=fast_red_release, scaled_cancel_pull=scaled_cancel_pull,
    )
    return plan, attempt_sums, all_moves, logs


def _cal_step(servo: cv_mod._ReticleServo, p0: tuple[int, int], d: tuple[int, int], p1: tuple[int, int], *, direct: bool = False, split: bool = False) -> None:
    r0, r1 = _ret("miss", *p0), _ret("miss", *p1)
    (servo.send_split if split else servo.send_single)(object(), r0, d[0], d[1], move_fn=lambda *_a, **_kw: True)
    servo.calibrate(r1, direct=direct)


class CoastalAdaptiveTrackerEncapsulationTests(unittest.TestCase):
    def test_coupled_fields_are_read_only_and_transitions_enforce_bounds(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker(global_scale=0.1)
        self.assertEqual(tracker.global_scale, tracker.MIN_SCALE)
        self.assertIsNone(tracker.reticle_gain)
        self.assertEqual(tracker.verify_reject_streak, 0)
        self.assertEqual(tracker.last_ocean_mode, "init")

        for attr, value in (
            ("global_scale", 1.0),
            ("reticle_gain", (3.0, 3.0)),
            ("verify_reject_streak", 2),
            ("last_ocean_mode", "static"),
            ("ema_v", 50.0),
            ("fallback_streak", 1),
            ("hit_count", 1),
            ("false_positive_count", 1),
        ):
            with self.assertRaises(AttributeError):
                setattr(tracker, attr, value)

        with self.assertRaises(TypeError):
            tracker.branch_bias["primary"] = 9.0  # type: ignore[index]

        tracker.record_reticle_gain(0.05, 99.0)
        self.assertEqual(tracker.reticle_gain, (0.5, 40.0))

        tracker.observe_ai_ocean(has_ocean=True)
        self.assertEqual(tracker.last_ocean_mode, "ai_seg")
        tracker.observe_ai_ocean(has_ocean=False)
        self.assertEqual(tracker.last_ocean_mode, "ai_lost")

        cand = cv_mod.FishShadow(400.0, 300.0, 220, 45.0, (380, 285, 40, 30), 180.0, False, "day_neutral")
        self.assertIsNone(tracker.record_verify_result(verified=False, candidate=cand, now=1.0))
        self.assertEqual(tracker.verify_reject_streak, 1)
        self.assertIsNone(tracker.record_verify_result(verified=True, candidate=cand, now=2.0))
        self.assertEqual(tracker.verify_reject_streak, 0)


class RouteRecastTests(unittest.TestCase):
    def test_route_retry_uses_patrol_distance_and_tolerates_a_missed_frame(self) -> None:
        start = cv_mod.FishShadow(870, 182, 500, 40, (850, 167, 40, 30), 330)
        retry = cv_mod.RouteRecast(start, 10.0, 20.0)
        closer = replace(start, cx=840, cy=240, dist_to_player=275)
        self.assertIsNone(retry.observe([closer], 10.0))  # camera change before walking
        self.assertIsNone(retry.observe([], 10.3))
        self.assertIsNone(retry.observe([replace(start, dist_to_player=325)], 10.4))
        self.assertEqual(retry.observe([closer], 10.5), closer)
        self.assertFalse(retry.expired(10.5, 21.0))
        self.assertTrue(retry.expired(11.7, 21.7))
        self.assertTrue(retry.expired(10.0, 24.1))


class ReticleServoAndAimFsmTests(unittest.TestCase):
    def test_direct_approach_scales_and_splits_without_losing_motion(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        ret = cv_mod.CastReticle("miss", 500, 500, 0.9, 0.4, 8, 50)
        servo = cv_mod._ReticleServo(tracker, vertical_scale=1.0)
        self.assertEqual(servo.approach_move(ret, 900, 500, 400, direct=True), (998, 0))
        self.assertEqual(servo.approach_move(ret, 900, 500, 400), (320, 0))
        self.assertEqual(servo.approach_move(ret, 560, 500, 60, direct=True), servo.approach_move(ret, 560, 500, 60))
        tracker.record_reticle_gain(4, 4)
        servo = cv_mod._ReticleServo(tracker, vertical_scale=1.25)
        delta = servo.approach_move(ret, 200, 200, 424, direct=True)
        self.assertEqual(delta, (-1008, -806))
        chunks = cv_mod._split_reticle_move(*delta)
        self.assertEqual(len(chunks), 4)
        self.assertTrue(all(abs(dy) <= 260 for _, dy in chunks))
        self.assertEqual((sum(x for x, _ in chunks), sum(y for _, y in chunks)), delta)
        self.assertEqual(servo.approach_move(ret, 1150, 500, 650, direct=True), (2184, 0))

    def test_coastal_direct_approach_only_on_first_live_move(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        initial = cv_mod.FishShadow(800, 340, 400, 82, (780, 325, 40, 30), 180, False, "ai_fish")
        fish = cv_mod.FishShadow(900, 340, 400, 82, (880, 325, 40, 30), 180, False, "ai_fish")
        # Intermediate x positions from the camera before the final solid lock.
        for enabled, visible, positions, expected, waits_ms in (
            (True, True, [700, 700], [1344], [120, 30, 30]),  # Repeated capture: wait for fresh feedback.
            (True, True, [865], [1344], [120, 65]),  # A near miss turns solid without nudging.
            (True, True, [700, 840], [1344], [120, 30, 65]),  # Still moving, then locks.
            (True, True, [], [1344], [120]),  # Instant hit does not need an extra sample.
            (True, False, [700], [320, 320], [65, 65]),
            (False, True, [700], [320, 320], [65, 65]),
        ):
            with self.subTest(enabled=enabled, visible=visible, positions=positions):
                tracker = cv_mod.CoastalAdaptiveTracker()
                tracker.record_reticle_gain(4, 4)
                rings = iter([
                    cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50),
                    *(cv_mod.CastReticle("miss", x, 340, 0.9, 0.4, 8, 50) for x in positions),
                    cv_mod.CastReticle("hit", 900, 340, 0.95, 0.97, 0, 195),
                ])
                scans = iter([[fish] if visible else [], [fish]])
                waits: list[float] = []
                rt = SimpleNamespace(stopped=False, controller=object(), capture_vertical_scale=1.0,
                                     capture=lambda: frame, sleep=waits.append, log=lambda *a, **kw: None)
                with (
                    patch("maapetit.agent.navigation.controller.relative_camera", return_value=True) as move,
                    patch.object(fv_mod, "set_left_hold", return_value=True),
                ):
                    result = cv_mod.aim_and_cast_reticle(
                        rt, SimpleNamespace(release=lambda: None, check=lambda: None),  # type: ignore[arg-type]
                        SimpleNamespace(detect_cast_reticle=lambda *a, **kw: next(rings)),  # type: ignore[arg-type]
                        SimpleNamespace(tool_tab_ready=False),  # type: ignore[arg-type]
                        mode="strict", ocean_side="right", initial_target=initial, tracker=tracker,
                        fish_detector=lambda _: next(scans, [fish]), direct_first_move=enabled,
                    )
                self.assertEqual(result.status, "hit_cast")
                self.assertEqual([c.args[1:] for c in move.call_args_list], [(chunk, 0) for dx in expected for chunk in ([448] * 3 if dx == 1344 else [dx])])
                self.assertEqual([round(sec * 1000) for sec in waits[1:] if 0.02 <= sec < 0.2], waits_ms)
                if len(expected) == 1:
                    expected_gain = 4.0 if positions else 3.872
                    self.assertEqual(tracker.reticle_gain, (expected_gain, 4.0))

    def test_flick_waits_for_stable_samples_and_recenters_before_probing(self) -> None:
        fish = cv_mod.FishShadow(900, 340, 400, 82, (880, 325, 40, 30), 180, False, "ai_fish")
        for positions, stamps in (
            ([920, 920], [1, 2]),  # Overshoot inside the old probe radius.
            ([700, 700, 950, 950], [1, 1, 2, 3]),  # Same render returned twice.
            ([650, 750, 850, 970, 970], [1, 2, 3, 4, 5]),  # Still moving at sample three.
        ):
            with self.subTest(positions=positions):
                tracker = cv_mod.CoastalAdaptiveTracker()
                tracker.record_reticle_gain(4, 4)
                samples = iter([(500, 0), *zip(positions, stamps), (900, 9)])
                moves: list[tuple[int, int, int]] = []
                frame = np.zeros((720, 1280, 3), dtype=np.uint8)

                def detect(*_args, **_kwargs):
                    x, stamp = next(samples)
                    frame.fill(stamp)
                    return cv_mod.CastReticle("hit" if stamp == 9 else "miss", x, 340, 0.9, 0.4, 8, 50)

                def send(_ctrl, dx, dy, **_kwargs):
                    moves.append((int(frame[0, 0, 0]), dx, dy))
                    return True

                rt = SimpleNamespace(stopped=False, controller=object(), capture_vertical_scale=1.0,
                                     capture=lambda: frame, sleep=lambda _: None, log=lambda *a, **kw: None)
                with (
                    patch("maapetit.agent.navigation.controller.relative_camera", side_effect=send),
                    patch.object(fv_mod, "set_left_hold", return_value=True),
                ):
                    result = cv_mod.aim_and_cast_reticle(
                        rt, SimpleNamespace(release=lambda: None, check=lambda: None),
                        SimpleNamespace(detect_cast_reticle=detect), SimpleNamespace(tool_tab_ready=False),
                        ocean_side="right", initial_target=fish, tracker=tracker,
                        fish_detector=lambda _: [fish], direct_first_move=True,
                    )
                self.assertEqual(result.status, "hit_cast")
                corrections = [move for move in moves if move[0] != 0]
                self.assertEqual(len(corrections), 1)
                self.assertLess(corrections[0][1], 0)
                self.assertEqual(corrections[0][0], stamps[-1])

    def test_flick_waits_for_response_even_when_background_changes(self) -> None:
        fish = cv_mod.FishShadow(900, 340, 400, 82, (880, 325, 40, 30), 180, False, "ai_fish")
        # Fresh frames and a little detector jitter are not evidence that either
        # the initial flick or subsequent correction has reached the game.
        positions = iter([500, 501, 500, 501, 800, 800, 801, 800, 900])
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        moves: list[tuple[int, int]] = []

        def detect(*_args, **_kwargs):
            x = next(positions)
            frame[0, 0, 0] += 1
            return cv_mod.CastReticle("hit" if x == 900 else "miss", x, 340, 0.9, 0.4, 8, 50)

        def send(_ctrl, dx, dy, **_kwargs):
            moves.append((int(frame[0, 0, 0]), dx))
            return True

        rt = SimpleNamespace(stopped=False, controller=object(), capture_vertical_scale=1.0,
                             capture=lambda: frame, sleep=lambda _: None, log=lambda *a, **kw: None)
        with (
            patch("maapetit.agent.navigation.controller.relative_camera", side_effect=send),
            patch.object(fv_mod, "set_left_hold", return_value=True),
        ):
            result = cv_mod.aim_and_cast_reticle(
                rt, SimpleNamespace(release=lambda: None, check=lambda: None),
                SimpleNamespace(detect_cast_reticle=detect), SimpleNamespace(tool_tab_ready=False),
                ocean_side="right", initial_target=fish, tracker=cv_mod.CoastalAdaptiveTracker(),
                fish_detector=lambda _: [fish], direct_first_move=True,
            )
        self.assertEqual(result.status, "hit_cast")
        self.assertEqual({stamp for stamp, _ in moves}, {1, 6})
        self.assertEqual(len([dx for stamp, dx in moves if stamp == 6]), 1)

    def test_small_response_only_counts_for_close_corrections(self) -> None:
        servo = cv_mod._ReticleServo(cv_mod.CoastalAdaptiveTracker(), 1.0, flick=True)
        start = cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50)
        servo.send_split(None, start, 128, 0, move_fn=lambda *a, **kw: True)
        self.assertTrue(servo.awaiting_response(replace(start, cx=505)))
        self.assertFalse(servo.awaiting_response(replace(start, cx=505), near=True))
        self.assertTrue(servo.awaiting_response(replace(start, cy=365), near=True))
        self.assertTrue(servo.awaiting_response(replace(start, cx=501), near=True))

    def test_verified_center_nudge_waits_for_its_own_response(self) -> None:
        fish = cv_mod.FishShadow(680, 340, 400, 82, (660, 325, 40, 30), 180, False, "ai_fish")
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        now = [0.0]
        logs: list[str] = []
        # Initial solid lock, verification, two delayed frames, then a new lock.
        samples = iter([("hit", 640)] * 2 + [("miss", 640)] * 2 + [("hit", 668)] * 2)

        def sleep(seconds):
            now[0] += seconds

        def detect(*_args, **_kwargs):
            state, x = next(samples)
            return cv_mod.CastReticle(state, x, 340, 0.9, 0.4, 8, 50)

        rt = SimpleNamespace(stopped=False, controller=object(), capture_vertical_scale=1.0,
                             capture=lambda: frame, sleep=sleep, log=lambda s, **kw: logs.append(s))
        with (
            patch("maapetit.agent.task_control.task_time.monotonic", side_effect=lambda: now[0]),
            patch("maapetit.agent.navigation.controller.relative_camera", return_value=True) as move,
            patch.object(cv_mod, "detect_runtime_reticle", side_effect=detect),
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "_execute_cancel_pull", return_value=cv_mod._ReleaseCancelled(
                reason="timeout", on_red=True, target=None,
            )) as cancel,
        ):
            result = cv_mod.aim_and_cast_reticle(
                rt, SimpleNamespace(release=lambda: None, check=lambda: None),
                SimpleNamespace(), SimpleNamespace(tool_tab_ready=False, rod_action_ready=False),
                ocean_side="right", initial_target=fish, fish_detector=lambda _: [fish],
                direct_first_move=True, verify_fish_before_release=True,
            )
        self.assertEqual(result.status, "hit_cast")
        move.assert_called_once()
        cancel.assert_not_called()
        self.assertFalse(any("复测落点" in s for s in logs))

    def test_flick_rechecks_before_one_bounded_retry(self) -> None:
        fish = cv_mod.FishShadow(690, 340, 400, 82, (670, 325, 40, 30), 180, False, "ai_fish")
        for outcome, expected_moves in (
            ("late_hit", 1), ("retry_hit", 2), ("stuck", 2), ("frozen", 1), ("clamped_retry", 2),
        ):
            with self.subTest(outcome=outcome):
                moves: list[int] = []
                hints: list[object] = []
                logs: list[str] = []
                now = [0.0]
                frame = np.zeros((720, 1280, 3), dtype=np.uint8)
                tracker = cv_mod.CoastalAdaptiveTracker()
                start_x = 640
                if outcome == "clamped_retry":
                    # Force a segmented approach with a retry still above the 90-count clamp threshold.
                    tracker.record_flick_result(overshot=True)
                    tracker.record_flick_result(overshot=True)
                    start_x = 590

                def sleep(seconds):
                    now[0] += seconds

                def detect(_coastal, _runtime, _img, *, hint_xy):
                    hints.append(hint_xy)
                    if outcome != "frozen":
                        frame[0, 0, 0] += 1
                    hit = (outcome == "late_hit" and any("复测落点" in s for s in logs)) or (
                        outcome == "retry_hit" and len(moves) == 2
                    )
                    return cv_mod.CastReticle("hit" if hit else "miss", 690 if hit else start_x, 340, 0.9, 0.4, 8, 50)

                rt = SimpleNamespace(stopped=False, controller=object(), capture_vertical_scale=1.0,
                                     capture=lambda: frame, sleep=sleep, log=lambda s, **kw: logs.append(s))
                with (
                    patch("maapetit.agent.task_control.task_time.monotonic", side_effect=lambda: now[0]),
                    patch("maapetit.agent.navigation.controller.relative_camera",
                          side_effect=lambda _c, dx, dy, **kw: moves.append(dx)),
                    patch.object(cv_mod, "detect_runtime_reticle", side_effect=detect),
                    patch.object(fv_mod, "set_left_hold", return_value=True),
                    patch.object(cv_mod, "_execute_cancel_pull", return_value=cv_mod._ReleaseCancelled(
                        reason="timeout", on_red=True, target=None,
                    )) as cancel,
                ):
                    result = cv_mod.aim_and_cast_reticle(
                        rt, SimpleNamespace(release=lambda: None, check=lambda: None),
                        SimpleNamespace(), SimpleNamespace(tool_tab_ready=False, rod_action_ready=False),
                        ocean_side="right", initial_target=fish, tracker=tracker,
                        fish_detector=lambda _: [fish], direct_first_move=True,
                    )
                self.assertEqual(len(moves), expected_moves)
                self.assertTrue(any("复测落点" in s and "沿输入方向" in s for s in logs))
                self.assertGreaterEqual(hints.count(None), 2)
                if expected_moves == 2:
                    self.assertEqual(moves[1], round(moves[0] / 2))
                    self.assertIsNone(tracker.reticle_gain)
                if outcome.endswith("hit"):
                    self.assertEqual(result.status, "hit_cast")
                    cancel.assert_not_called()
                else:
                    cancel.assert_called_once()
                    reason = "out_of_range" if outcome == "clamped_retry" else "timeout"
                    self.assertEqual(cancel.call_args.args[0].reason, reason)

    def test_flick_rejects_delayed_motion_and_keeps_unobserved_axis_conservative(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        start = cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50)
        servo = cv_mod._ReticleServo(tracker, 1.0, flick=True)
        servo.send_split(None, start, 320, 0, move_fn=lambda *a, **kw: True)
        servo.calibrate(cv_mod.CastReticle("miss", 750, 340, 0.9, 0.4, 8, 50))
        self.assertIsNone(tracker.reticle_gain)
        servo.send_split(None, start, 320, 0, move_fn=lambda *a, **kw: True)
        servo.calibrate(cv_mod.CastReticle("miss", 600, 340, 0.9, 0.4, 8, 50))
        fresh = cv_mod._ReticleServo(tracker, 1.0, flick=True)
        dx, _ = fresh.approach_move(start, 700, 340, 200, direct=True)
        _, dy = fresh.approach_move(start, 500, 540, 200, direct=True)
        self.assertLess(dy, dx)
        self.assertLess(dx, 640)

    def test_flick_learns_short_travel_only_after_independent_confirmation(self) -> None:
        for axis in (0, 1):
            with self.subTest(axis=axis):
                tracker = cv_mod.CoastalAdaptiveTracker()
                servo = cv_mod._ReticleServo(tracker, 1.0, flick=True)

                def ring(pos):
                    x, y = (pos, 340) if axis == 0 else (640, pos)
                    return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

                # Actual gain 4.6 instead of 3.2: both motions fall outside the 25% gate.
                for start, sent, travel in [(100, 920, 200), (300, 230, 50)]:
                    move = (sent, 0) if axis == 0 else (0, sent)
                    servo.send_split(None, ring(start), *move, move_fn=lambda *a, **kw: True)
                    servo.calibrate(ring(start + travel), direct=start == 100)
                    if start == 100:
                        servo.calibrate(ring(start + travel))  # same command is not confirmation
                        self.assertIsNone(tracker.reticle_gain)
                fresh = cv_mod._ReticleServo(tracker, 1.0, flick=True)
                target = ring(400)
                delta = fresh.approach_move(ring(200), target.cx, target.cy, 200, direct=True)
                self.assertGreater(abs(delta[axis]) / 4.6, 150)
                self.assertLess(abs(delta[axis]) / 4.6, 200)

    def test_flick_does_not_learn_clipped_or_inconsistent_short_motion(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        servo = cv_mod._ReticleServo(tracker, 1.0, flick=True)
        start = cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50)
        for sent, travel in [(920, 200), (320, 0), (320, 70), (320, 50), (320, -50)]:
            servo.send_split(None, start, sent, 0, move_fn=lambda *a, **kw: True)
            servo.calibrate(cv_mod.CastReticle("miss", 500 + travel, 340, 0.9, 0.4, 8, 50), direct=sent == 920)
            self.assertIsNone(tracker.reticle_gain)

    def test_learned_vertical_flick_is_not_limited_to_four_inputs(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(5.2, 5.2)
        tracker.record_reticle_gain(5.2, 5.2)
        servo = cv_mod._ReticleServo(tracker, 1.0, flick=True)
        start = cv_mod.CastReticle("miss", 640, 480, 0.9, 0.4, 8, 50)
        dx, dy = servo.approach_move(start, 840, 80, 447, direct=True)
        self.assertAlmostEqual(dy / 5.2, -400, delta=1)
        self.assertAlmostEqual(dx / 5.2, 200, delta=1)
        events = []
        servo.send_split(None, start, dx, dy, move_fn=lambda _, x, y, **kw: events.append((x, y)),
                         between_chunks=lambda: events.append(None))
        self.assertEqual(events[1::2], [None] * 7)
        chunks = events[::2]
        self.assertTrue(all(abs(x) <= 460 and abs(y) <= 260 for x, y in chunks))
        self.assertEqual(tuple(map(sum, zip(*chunks))), (dx, dy))

    def test_late_response_and_reverse_correction_calibrate_fast_device(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        servo = cv_mod._ReticleServo(tracker, 1.0, flick=True)

        def ring(x, y=340):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        servo.send_split(None, ring(500), 998, 0, move_fn=lambda *a, **kw: True)
        self.assertTrue(servo.awaiting_response(ring(501, 360)))
        self.assertTrue(servo.awaiting_response(ring(490)))
        self.assertFalse(servo.awaiting_response(ring(999)))
        servo.calibrate(ring(999), direct=True)
        self.assertIsNone(tracker.reticle_gain)
        servo.send_split(None, ring(999), -200, 0, move_fn=lambda *a, **kw: True)
        self.assertTrue(servo.awaiting_response(ring(999)))
        self.assertFalse(servo.awaiting_response(ring(899)))
        servo.calibrate(ring(899))
        self.assertAlmostEqual(servo.gain_x, 2.06)

    def test_flick_learns_high_sensitivity_from_two_independent_corrections(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        start = cv_mod.CastReticle("miss", 500, 300, 0.9, 0.4, 8, 50)
        for sign in (1, -1):
            servo = cv_mod._ReticleServo(tracker, 1.2, flick=True)
            servo.send_split(None, start, 120 * sign, 120 * sign, move_fn=lambda *a, **kw: True)
            end = replace(start, cx=start.cx + 100 * sign, cy=start.cy + 120 * sign)
            servo.calibrate(end)
            servo.calibrate(end)  # Re-reading one command must not count twice.
            if sign == 1:
                self.assertIsNone(tracker.reticle_gain)
        self.assertEqual(tracker.reticle_gain, (1.6, 1.6))  # 80% toward 1.2 on both axes.

    def test_flick_preserves_first_move_candidate_through_tiny_adjustment(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        servo = cv_mod._ReticleServo(tracker, 1.0, flick=True)
        start = cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50)
        for sent, travel in [(400, 200), (-40, -20), (-160, -80)]:
            servo.send_split(None, start, sent, 0, move_fn=lambda *a, **kw: True)
            servo.calibrate(replace(start, cx=start.cx + travel), direct=sent == 400)
        self.assertAlmostEqual(servo.gain_x, 2.06)

    def test_flick_learns_from_coastal_corrections_despite_camera_shift(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()

        def ring(x, y):
            return cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)

        # Recorded first moves include a camera shift. Corrections are independent
        # observations on the locked camera, not confirmations of the first ratio.
        for start, move, settled, correction, after in (
            ((623, 248), (1042, 80), (741, 293), (320, 42), (795, 301)),
            ((624, 236), (577, -31), (691, 282), (260, -25), (730, 282)),
            ((624, 235), (326, 0), (666, 282), (246, -1), (704, 287)),
        ):
            servo = cv_mod._ReticleServo(tracker, 1.0, flick=True)
            servo.send_split(None, ring(*start), *move, move_fn=lambda *a, **kw: True)
            servo.calibrate(ring(*settled), direct=True)
            servo.send_split(None, ring(*settled), *correction, move_fn=lambda *a, **kw: True)
            servo.calibrate(ring(*after))

        fresh = cv_mod._ReticleServo(tracker, 1.0, flick=True)
        self.assertGreater(fresh.gain_x, 5.0)
        self.assertLess(fresh.gain_x, 7.0)
        self.assertEqual(fresh.gain_y, 3.2)
        dx, dy = fresh.approach_move(ring(624, 235), 1024, 246, 400, direct=True)
        self.assertGreater(dx, 1900)
        self.assertLessEqual(dy, 36)

    def test_flick_does_not_promote_a_single_slow_correction(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        servo = cv_mod._ReticleServo(tracker, 1.0, flick=True)
        ret = cv_mod.CastReticle("miss", 500, 300, 0.9, 0.4, 8, 50)
        servo.send_split(None, ret, 320, 0, move_fn=lambda *a, **kw: True)
        servo.calibrate(cv_mod.CastReticle("miss", 554, 300, 0.9, 0.4, 8, 50))
        self.assertIsNone(tracker.reticle_gain)

    def test_flick_overrun_in_either_direction_falls_back_for_one_cast(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        servo = cv_mod._ReticleServo(tracker, 1.0, flick=True)
        fish = cv_mod.FishShadow(500, 340, 400, 82, (480, 325, 40, 30), 180, False, "ai_fish")
        target = cv_mod._TrackedFish.from_live(fish, 0.0)
        for x, y in ((800, 340), (500, 500)):
            self.assertTrue(tracker.allow_flick())
            start = cv_mod.CastReticle("miss", x, y, 0.9, 0.4, 8, 50)
            dx, dy = servo.approach_move(start, 500, 340, 300, direct=True)
            servo.send_split(None, start, dx, dy, move_fn=lambda *a, **kw: True)
            end = cv_mod.CastReticle("miss", 480 if dx else 500, 320 if dy else 340, 0.9, 0.4, 8, 50)
            self.assertTrue(servo.crossed_target(end, target))
            tracker.record_flick_result(overshot=True)
        self.assertFalse(tracker.allow_flick())
        self.assertTrue(tracker.allow_flick())

    def test_flick_distinguishes_frozen_capture_from_cast_radius_limit(self) -> None:
        for updated, reason in ((False, "timeout"), (True, "out_of_range")):
            with self.subTest(updated=updated):
                self._check_stalled_flick(updated, reason)

    def _check_stalled_flick(self, updated: bool, reason: str) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        now = [0.0]

        def sleep(seconds):
            now[0] += seconds

        def capture():
            if updated:
                frame[0, 0, 0] += 1  # Capture backend reuses the same buffer.
            return frame

        fish = cv_mod.FishShadow(900, 340, 400, 82, (880, 325, 40, 30), 180, False, "ai_fish")
        ring = cv_mod.CastReticle("miss", 500, 340, 0.9, 0.4, 8, 50)
        rt = SimpleNamespace(stopped=False, controller=object(), capture_vertical_scale=1.0,
                             capture=capture, sleep=sleep, log=lambda *a, **kw: None)
        with (
            patch("maapetit.agent.task_control.task_time.monotonic", side_effect=lambda: now[0]),
            patch("maapetit.agent.navigation.controller.relative_camera", return_value=True) as move,
            patch.object(fv_mod, "set_left_hold", return_value=True),
            patch.object(cv_mod, "_execute_cancel_pull", return_value=cv_mod._ReleaseCancelled(
                reason="timeout", on_red=True, target=None,
            )) as cancel,
        ):
            cv_mod.aim_and_cast_reticle(
                rt, SimpleNamespace(release=lambda: None, check=lambda: None),
                SimpleNamespace(detect_cast_reticle=lambda *a, **kw: ring), SimpleNamespace(tool_tab_ready=False, rod_action_ready=False),
                ocean_side="right", initial_target=fish, fish_detector=lambda _: [fish], direct_first_move=True,
            )
        self.assertEqual(sum(call.args[1] for call in move.call_args_list), 998)
        cancel.assert_called_once()
        self.assertEqual(cancel.call_args.args[0].reason, reason)

    def test_partial_split_stops_and_discards_motion(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(4, 4)
        servo = cv_mod._ReticleServo(tracker, vertical_scale=1.0)
        start = cv_mod.CastReticle("miss", 640, 540, 0.9, 0.4, 8, 50)
        end = cv_mod.CastReticle("miss", 640, 440, 0.9, 0.4, 8, 50)
        calls = []

        def send(_controller, dx, dy, **_kwargs):
            calls.append((dx, dy))
            return len(calls) != 2

        servo.send_split(object(), start, 0, -960, move_fn=send)
        self.assertEqual(calls, [(0, -240), (0, -240)])
        self.assertFalse(servo.has_motion_sample(end))
        self.assertIsNone(servo.predict_hint())
        servo.calibrate(end)
        self.assertEqual(tracker.reticle_gain, (4.0, 4.0))

    def test_direct_move_rejects_short_travel_but_learns_normal_gain(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        tracker.record_reticle_gain(4, 4)
        servo = cv_mod._ReticleServo(tracker, vertical_scale=1.0)
        start = cv_mod.CastReticle("miss", 640, 540, 0.9, 0.4, 8, 50)
        for y in (440, 540, 120, 340):
            servo.send_split(object(), start, 0, -960, move_fn=lambda *a, **kw: True)
            end = cv_mod.CastReticle("miss", 640, y, 0.9, 0.4, 8, 50)
            servo.calibrate(end, direct=True)
            if y == 340:
                self.assertAlmostEqual(servo.gain_y, 4.36)
            else:
                self.assertEqual(tracker.reticle_gain, (4.0, 4.0))
            self.assertEqual(servo.is_clamped(end), y == 540)

    def test_reticle_servo_calibration_clamp_and_rollback(self) -> None:
        tracker = cv_mod.CoastalAdaptiveTracker()
        servo = cv_mod._ReticleServo(tracker, vertical_scale=1.0)
        self.assertFalse(servo.calibrated)

        r0 = cv_mod.CastReticle("miss", 500, 300, 0.9, 0.4, 8, 50)
        moves: list[tuple[int, int]] = []
        servo.send_single(object(), r0, 200, 0, move_fn=lambda _c, dx, dy, **_kw: moves.append((dx, dy)))
        r1 = cv_mod.CastReticle("miss", 600, 300, 0.9, 0.4, 8, 50)
        servo.calibrate(r1)
        self.assertTrue(servo.calibrated)
        self.assertIsNotNone(tracker.reticle_gain)
        assert tracker.reticle_gain is not None
        self.assertAlmostEqual(tracker.reticle_gain[0], 0.55 * 3.2 + 0.45 * 2.0, places=3)

        # Clamped when a large delta barely moves the reticle.
        servo.send_single(object(), r1, 150, 0, move_fn=lambda _c, dx, dy, **_kw: moves.append((dx, dy)))
        self.assertTrue(servo.is_clamped(cv_mod.CastReticle("miss", 602, 300, 0.9, 0.4, 8, 50)))
        self.assertFalse(servo.is_clamped(cv_mod.CastReticle("miss", 630, 300, 0.9, 0.4, 8, 50)))

        # Nudge slips off solid -> rolls back to original solid lock cleanly.
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        rt = SimpleNamespace(controller=object(), sleep=lambda _s: None, capture=lambda: frame)
        seq = iter([
            cv_mod.CastReticle("miss", 620, 300, 0.9, 0.4, 8, 50),
            cv_mod.CastReticle("hit", 600, 300, 0.95, 0.96, 0, 180),
        ])
        nudge_moves: list[tuple[int, int]] = []
        outcome = servo.try_nudge_with_rollback(
            rt,  # type: ignore[arg-type]
            cv_mod.CastReticle("hit", 600, 300, 0.95, 0.96, 0, 180),
            40,
            -20,
            detect_reticle=lambda _f, _h: next(seq, None),
            move_fn=lambda _c, dx, dy, **_kw: nudge_moves.append((dx, dy)),
        )
        self.assertIsInstance(outcome, cv_mod._NudgeHit)
        assert isinstance(outcome, cv_mod._NudgeHit)
        self.assertTrue(outcome.rolled_back)
        self.assertEqual(nudge_moves, [(40, -20), (-40, 20)])

        # Nudge slips off both forward and rollback -> _NudgeSlipped.
        seq_fail = iter([
            cv_mod.CastReticle("miss", 620, 300, 0.9, 0.4, 8, 50),
            cv_mod.CastReticle("miss", 600, 300, 0.9, 0.4, 8, 50),
        ])
        outcome_fail = servo.try_nudge_with_rollback(
            rt,  # type: ignore[arg-type]
            cv_mod.CastReticle("hit", 600, 300, 0.95, 0.96, 0, 180),
            40,
            0,
            detect_reticle=lambda _f, _h: next(seq_fail, None),
            move_fn=lambda _c, dx, dy, **_kw: None,
        )
        self.assertIsInstance(outcome_fail, cv_mod._NudgeSlipped)
        self.assertFalse(servo.has_motion_sample(r1))

    def test_strict_mode_without_initial_target_cancels_cleanly_on_empty_scan(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        clock = [0.0]

        def _sleep(sec: float) -> None:
            clock[0] += sec

        rt = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture_vertical_scale=1.0,
            capture=lambda: frame,
            sleep=_sleep,
            find_text=lambda *a, **kw: None,
            log=lambda *a, **kw: None,
        )
        adapter = SimpleNamespace(release=lambda: None, check=lambda: None)
        fvision = SimpleNamespace(tool_tab_ready=False, rod_action_ready=False)
        rets = iter([
            cv_mod.CastReticle("miss", 500, 320, 0.9, 0.4, 8, 50),
            cv_mod.CastReticle("red", 900, 570, 0.2, 0.6, 0, 400),
        ])
        coastal = SimpleNamespace(detect_cast_reticle=lambda _f, **_kw: next(rets, None))

        with (
            patch("maapetit.agent.navigation.controller.relative_camera", return_value=True),
            patch("maapetit.agent.task_control.task_time.monotonic", side_effect=lambda: clock[0]),
            patch.object(fv_mod, "set_left_hold", return_value=True),
        ):
            res = cv_mod.aim_and_cast_reticle(
                rt,  # type: ignore[arg-type]
                adapter,  # type: ignore[arg-type]
                coastal,  # type: ignore[arg-type]
                fvision,  # type: ignore[arg-type]
                mode="strict",
                initial_target=None,
                ocean_side="left",
                fish_detector=lambda _f: [],
            )

        self.assertEqual(res.status, "cancelled")
        self.assertEqual(res.cancel_reason, "target_lost")

    def test_gold_only_first_frame_flicker_preserves_first_live_snap_for_camera_shift_reanchor(self) -> None:
        initial_gold = cv_mod.FishShadow(
            260.0, 220.0, 420, 80.0, (240, 200, 40, 40), 380.0, is_gold=True, source="ai_gold",
        )
        nearby_ordinary = cv_mod.FishShadow(
            290.0, 235.0, 320, 50.0, (270, 220, 40, 30), 360.0, is_gold=False, source="ai_fish",
        )
        shifted_gold = cv_mod.FishShadow(
            620.0, 260.0, 430, 82.0, (600, 240, 40, 40), 260.0, is_gold=True, source="ai_gold",
        )
        ret = cv_mod.CastReticle("miss", 500, 320, 0.9, 0.4, 8, 50)
        logs: list[str] = []
        rt = SimpleNamespace(log=lambda msg, **_kw: logs.append(str(msg)))

        # Frame 1: gold fish flickers out while an ordinary fish sits within 75px of the pre-aim
        # coordinates. `preserve_metadata=True` must keep `first_live_snap=True` and
        # `first_snap_miss_streak=1` (while `live_synced` stays False).
        phase0 = cv_mod._ApproachTarget(target=cv_mod._TrackedFish.from_initial(initial_gold, 0.0))
        phase1 = cv_mod._refresh_phase_from_scan(
            phase0,
            ret,
            [nearby_ordinary],
            0.12,
            track_coastal_target=True,
            quality_policy="gold_only",
            runtime=rt,  # type: ignore[arg-type]
        )
        self.assertIsInstance(phase1, cv_mod._ApproachTarget)
        assert isinstance(phase1, cv_mod._ApproachTarget)
        self.assertTrue(phase1.target.first_live_snap)
        self.assertEqual(phase1.target.first_snap_miss_streak, 1)
        self.assertFalse(phase1.target.live_synced)
        self.assertTrue(phase1.target.is_gold)

        # Frame 2: the real gold fish appears ~331px away (>210px snap radius, <=460px re-anchor
        # radius). Because `first_live_snap` and `first_snap_miss_streak=1` were preserved, frame 2
        # hits `next_miss >= 2` and re-anchors cleanly onto the shifted gold fish.
        phase2 = cv_mod._refresh_phase_from_scan(
            phase1,
            ret,
            [shifted_gold],
            0.24,
            track_coastal_target=True,
            quality_policy="gold_only",
            runtime=rt,  # type: ignore[arg-type]
        )
        self.assertIsInstance(phase2, cv_mod._ApproachTarget)
        assert isinstance(phase2, cv_mod._ApproachTarget)
        self.assertAlmostEqual(phase2.target.x, shifted_gold.cx)
        self.assertAlmostEqual(phase2.target.y, shifted_gold.cy)
        self.assertFalse(phase2.target.first_live_snap)
        self.assertEqual(phase2.target.first_snap_miss_streak, 0)
        self.assertTrue(phase2.target.live_synced)
        self.assertTrue(any("已重锚" in m for m in logs))

    def test_high_dpi_servo_nudge_split_clamp_and_response(self) -> None:
        fish, ret = _fish(640, 380, dist=180), _ret("hit", 640, 340)
        servo = cv_mod._ReticleServo(_tracker(20.0, 20.0, samples=1), 1.0, flick=True)
        moves, sleeps = [], []
        res = _run_confirm(
            ret, fish, servo, rt=_aim_rt(sleep=sleeps.append),
            move_fn=lambda _c, dx, dy, **_kw: (self.assertLessEqual(abs(dy), 300), moves.append((dx, dy)))[1] is None,
        )
        self.assertIsInstance(res, cv_mod._RecheckContinue)
        self.assertGreaterEqual(len(moves), 2)
        self.assertEqual((sum(dy for _, dy in moves), sleeps), (560, [cv_mod._CAST_CHUNK_GAP_S] * (len(moves) - 1)))
        servo.send_single(object(), ret, 0, 500, move_fn=lambda *_a, **_kw: False)
        self.assertFalse(servo.has_motion_sample(ret))

        before = _ret("miss", 500, 340)
        for dx, nx, clamped in ((100, 505, False), (440, 501, True)):
            servo.send_single(object(), before, dx, 0, move_fn=lambda *_a, **_kw: True)
            self.assertEqual(servo.is_clamped(_ret("miss", nx, 340)), clamped)

        tr_hi = _tracker(25.0, 25.0)
        self.assertEqual(tr_hi.reticle_gain, (25.0, 25.0))
        r500 = _ret("miss", 500, 500)
        self.assertEqual(cv_mod._ReticleServo(tr_hi, 1.0, flick=True).approach_move(r500, 560, 500, 60.0), (825, 0))
        self.assertLessEqual(cv_mod._ReticleServo(tr_hi, 1.0, flick=True).approach_move(r500, 500, 260, 240.0, direct=True)[1], -5800)
        self.assertLessEqual(abs(cv_mod._ReticleServo(cv_mod.CoastalAdaptiveTracker(), 1.0, flick=True).approach_move(r500, 800, 500, 300.0)[0]), 360)

        servo_r = cv_mod._ReticleServo(_tracker(6.0, 6.0, samples=1), 1.0, flick=True)
        servo_r.send_single(object(), _ret("miss", 500, 350), 600, 0, move_fn=lambda *_a, **_kw: True)
        self.assertFalse(servo_r.awaiting_response(_ret("miss", 505, 358), near=False))
        for bad in ((502, 358), (501, 362), (488, 350), (503, 352)):
            self.assertTrue(servo_r.awaiting_response(_ret("miss", *bad), near=False))
        self.assertFalse(servo_r.awaiting_response(_ret("miss", 503, 356), near=True))

    def test_detect_cast_reticle_red_fast_paths_and_odd_crop(self) -> None:
        def _red_frame(cx: int, cy: int) -> np.ndarray:
            img = np.full((720, 1280, 3), (60, 120, 60), dtype=np.uint8)
            cv_mod.cv2.ellipse(img, (cx, cy), (34, 24), 0, 0, 360, (15, 15, 245), 2)
            cv_mod.cv2.circle(img, (cx, cy), 4, (15, 15, 245), -1)
            return img

        vision, frame = cv_mod.CoastalVision(), _red_frame(640, 420)
        with (
            patch.object(cv_mod, "get_reticle_classifier", return_value=None),
            patch.object(vision, "_match_bobber_in_crop", wraps=vision._match_bobber_in_crop) as bobber,
        ):
            for kw, max_calls in (({"hint_xy": (650, 425)}, 1), ({"prefer_red": True}, 0)):
                bobber.reset_mock()
                ret = vision.detect_cast_reticle(frame, **kw)
                assert ret is not None
                self.assertEqual(ret.state, "red")
                self.assertAlmostEqual(ret.cx, 640, delta=6)
                self.assertAlmostEqual(ret.cy, 420, delta=6)
                self.assertLessEqual(bobber.call_count, max_calls)

        ai_coords, cc_shapes, orig_cc = [], [], cv_mod.cv2.connectedComponentsWithStats
        ai_stub = SimpleNamespace(classify=lambda _b, cx, cy, **_kw: ai_coords.append((cx, cy)) or SimpleNamespace(label="red", confidence=0.95))
        odd = _red_frame(641, 421)
        with (
            patch.object(cv_mod, "get_reticle_classifier", return_value=ai_stub),
            patch.object(cv_mod.cv2, "connectedComponentsWithStats", side_effect=lambda m, *a, **kw: (cc_shapes.append((int(m.shape[0]), int(m.shape[1]))), orig_cc(m, *a, **kw))[1]),
        ):
            r_full = vision.detect_cast_reticle(odd, prefer_red=True)
            r_crop = vision.detect_cast_reticle(odd, hint_xy=(641, 421))
        assert r_full is not None and r_crop is not None
        self.assertEqual(((r_crop.cx, r_crop.cy), ai_coords, cc_shapes), ((r_full.cx, r_full.cy), [(r_full.cx, r_full.cy)] * 2, [(720, 1280), (280, 360)]))

    def test_awaiting_target_steering_step_cancels_when_target_is_lost(self) -> None:
        servo = cv_mod._ReticleServo(cv_mod.CoastalAdaptiveTracker(), vertical_scale=1.0)
        ret = cv_mod.CastReticle("miss", 500, 320, 0.9, 0.4, 8, 50)
        evidence = cv_mod._AimEvidence(last_frame=np.zeros((720, 1280, 3), dtype=np.uint8))
        rt = SimpleNamespace(log=lambda *_a, **_kw: None)

        strict_res = cv_mod._compute_steering_step(
            cv_mod._AwaitingTarget(),
            ret,
            servo,
            predictive_lead=False,
            evidence=evidence,
            runtime=rt,  # type: ignore[arg-type]
        )
        self.assertEqual(
            strict_res,
            cv_mod._ExitNeedCancelPull(reason="target_lost", abort_triggered=False, target=None),
        )

    def test_cancel_pull_fast_red_scaling_waypoints_and_blind_fallback(self) -> None:
        servo = cv_mod._ReticleServo(_tracker(6.0, 7.2, samples=1), 1.0, flick=True)

        # Fast-red release short-circuits with zero drag; down pull scales & compensates partial send failure.
        plan, _, moves, _ = _run_cancel_pull(servo, _ret("red", 640, 300), [], cancel_direction="down", reason="out_of_range", fast_red_release=True, scaled_cancel_pull=False)
        self.assertEqual((plan, moves), (cv_mod._ReleaseCancelled("out_of_range", True, None), []))

        for reason, seq, check_y in (
            ("timeout", [_ret("miss", 520, 420)] * 3 + [_ret("miss", 380, 480), _ret("red", 660, 560)], True),
            ("no_reticle", [None] * 4 + [_ret("red", 660, 560)], False),
        ):
            plan, _, moves, _ = _run_cancel_pull(servo, _ret("miss", 520, 260), seq, ocean_side=None, cancel_direction="down", reason=reason)
            self.assertEqual(plan, cv_mod._ReleaseCancelled(reason, True, None))
            self.assertTrue(all(abs(dx) <= 460 and abs(dy) <= 260 for dx, dy in moves))
            self.assertGreater(sum(dx for dx, _ in moves), 700)
            if check_y:
                self.assertEqual(sum(dy for _, dy in moves), 936 * 5)

        part_ok, neg = [], [0]
        def _part(_c, dx: int, _dy: int, **_kw) -> bool:
            ok = True if dx >= 0 else (neg.__setitem__(0, neg[0] + 1), neg[0] <= 2)[1]
            part_ok.append((dx, ok))
            return ok
        plan, _, _, _ = _run_cancel_pull(servo, _ret("miss", 520, 260), [None] * 4 + [_ret("red", 660, 560)], ocean_side=None, cancel_direction="down", reason="no_reticle", move_fn=_part)
        self.assertEqual((plan, sum(dx for dx, ok in part_ok if ok)), (cv_mod._ReleaseCancelled("no_reticle", True, None), 840))

        # ocean_side="left" scaling (visible & blind), multi-pond near-bank reversal, and 7-step blind/visible waypoints.
        for start, reason, exp_sum in ((_ret("miss", 420, 260), "timeout", (1560, 1080)), (None, "no_reticle", (720, 648))):
            plan, _, moves, _ = _run_cancel_pull(servo, start, lambda *_a: _ret("red", 960, 560), reason=reason)
            self.assertEqual((plan, sum(dx for dx, _ in moves), sum(dy for _, dy in moves)), (cv_mod._ReleaseCancelled(reason, True, None), *exp_sum))
            self.assertTrue(all(abs(dx) <= 460 and abs(dy) <= 260 for dx, dy in moves))

        plan, sums, _, _ = _run_cancel_pull(servo, _ret("miss", 420, 260), [_ret("miss", 960, 560)] * 2 + [_ret("red", 750, 500)], reason="out_of_range")
        self.assertEqual((plan, len(sums)), (cv_mod._ReleaseCancelled("out_of_range", True, None), 3))
        self.assertTrue(sums[2][0] < -1000 and sums[2][1] < -300)

        plan, sums, _, _ = _run_cancel_pull(servo, None, [None] * 6 + [_ret("red", 640, 520)], reason="no_reticle")
        self.assertEqual((plan, len(sums), sums[3][0], sums[6][0]), (cv_mod._ReleaseCancelled("no_reticle", True, None), 7, 0, 0))
        self.assertTrue(sums[0][0] > 0 and sums[5][0] < 0 and sums[6][1] > 0)

        plan, sums, _, logs = _run_cancel_pull(
            servo, _ret("miss", 520, 420),
            [_ret("miss", 900, 550), _ret("miss", 940, 560), _ret("miss", 760, 505), _ret("miss", 720, 505), _ret("miss", 660, 515), _ret("miss", 660, 520), _ret("red", 640, 650)],
            reason="out_of_range", fast_red_release=True,
        )
        self.assertEqual(plan, cv_mod._ReleaseCancelled("out_of_range", True, None))
        self.assertTrue(sums[0][0] > 0 and sums[6][0] < 0 and sums[6][1] > 0)
        self.assertTrue(any("取消回拉命中红区" in m and "dir=left" in m and "alt=" not in m for m in logs))

        for side, start_x, stuck_x, bank_x in (("right", 720, 745, 530), ("left", 380, 535, 750)):
            plan, sums, _, _ = _run_cancel_pull(servo, _ret("miss", start_x, 500), [_ret("miss", stuck_x, 480)] * 5 + [_ret("miss", bank_x, 630), _ret("red", 640, 650)], ocean_side=side)
            s = 1 if side == "left" else -1
            self.assertEqual(plan, cv_mod._ReleaseCancelled("timeout", True, None))
            self.assertTrue(sums[4][0] * s > 0 and sums[4][1] < 0 and sums[5][0] * s > 0 and sums[5][1] > 0 and sums[6][0] * s < 0 and sums[6][1] > 0)

    def test_confirm_verified_hit_reuse_chained_confirm_and_center_nudge_guards(self) -> None:
        target, hit = _fish(640, 340, dist=180), _ret("hit", 640, 340)
        servo = cv_mod._ReticleServo(_tracker(4.0, 4.0, samples=1), 1.0, flick=True)

        # Non-chained unseen lock casts with zero sleep; reuse_frame skips capture/detect while enforcing drift & anchor.
        sleeps, logs = [], []
        res = _run_confirm(hit, target, servo, rt=_aim_rt(logs=logs, sleep=sleeps.append), scan_fish=lambda *_a: [])
        self.assertIsInstance(res, cv_mod._ExitHitLocked)
        self.assertEqual((sleeps, any("cov=0.97, tr=0" in m for m in logs)), ([], True))

        cnt = [0, 0, 0, 0]
        res = _run_confirm(
            hit, target, servo, center_nudges_done=1, reuse_frame=_F1, reuse_anchor_xy=(615, 340),
            rt=_aim_rt(lambda: (cnt.__setitem__(0, cnt[0] + 1), _F1)[1]),
            detect_reticle=lambda *_a: (cnt.__setitem__(1, cnt[1] + 1), hit)[1],
            scan_fish=lambda *_a: (cnt.__setitem__(2, cnt[2] + 1), [target])[1],
            abort_check=lambda *_a: (cnt.__setitem__(3, cnt[3] + 1), None)[1],
        )
        self.assertIsInstance(res, cv_mod._ExitHitLocked)
        self.assertEqual(cnt, [0, 0, 1, 1])

        gold = _fish(650, 340, is_gold=True)
        for r_chk, pol, anc, exp in (
            (_ret("hit", 780, 340), "gold_only", (610, 340), cv_mod._RecheckContinue),
            (_ret("hit", 635, 340), "gold_only", (610, 340), cv_mod._ExitHitLocked),
            (_ret("hit", 635, 340), "all", None, cv_mod._RecheckContinue),
        ):
            self.assertIsInstance(_run_confirm(r_chk, gold, servo, center_nudges_done=1, quality_policy=pol, scan_fish=lambda *_a: [], reuse_frame=_F1, reuse_anchor_xy=anc), exp)

        # End-to-end post-nudge capture counts (fresh=4, dup=5, slipped->re-hit=6), 37px skip nudge, and zero trial pollution.
        off = _fish(650, 340)
        for caps, seq, exp_caps in (
            ([_F0, _F0, _F0, _F1], [_ret("hit", 610, 340), _ret("hit", 610, 340), _ret("hit", 635, 340)], 4),
            ([_F0, _F0, _F0, _F0, _F1], [_ret("hit", 610, 340)] * 3 + [_ret("hit", 635, 340)], 5),
            ([_F0, _F0, _F0, _F1, _F2, _F3], [_ret("hit", 610, 340), _ret("hit", 610, 340), _ret("miss", 625, 340), _ret("hit", 648, 340), _ret("hit", 648, 340)], 6),
        ):
            c, it = [0], iter(caps)
            res, _, _ = _run_aim(seq, off, tracker=_tracker(5.0, 5.0), frames=lambda: (c.__setitem__(0, c[0] + 1), next(it, caps[-1]))[1])
            self.assertEqual((res.status, c[0]), ("hit_cast", exp_caps))

        res_37, moves_37, _ = _run_aim([_ret("hit", 613, 340)] * 2, off, tracker=_tracker(5.0, 5.0))
        self.assertEqual((res_37.status, moves_37), ("hit_cast", []))

        tr_cn = _tracker(5.0, 5.0)
        rt_cn = _aim_rt(viewport=SimpleNamespace(content_size=(1280, 720)))
        tr_cn.begin_flick(rt_cn, "pond")  # type: ignore[arg-type]
        res_cn, _, _ = _run_aim([_ret("hit", 610, 340)] * 2 + [_ret("hit", 625, 340)] * 2, off, tracker=tr_cn, rt=rt_cn)
        assert tr_cn._flick_trial is not None
        self.assertEqual((res_cn.status, tr_cn._flick_trial.corrections, tr_cn._flick_trial.values[0]), ("hit_cast", 0, None))

        # Chained confirm_unseen_hit=True: dropped lock / relocated fish / deadline overrun vs steady <=25px drift.
        for seq_r, seq_f, exp in (
            ([hit, _ret("miss", 640, 340)], [[], []], cv_mod._RecheckContinue),
            ([hit, hit], [[], [_fish(760, 340)]], cv_mod._RecheckContinue),
            ([hit, _ret("hit", 650, 340)], [[], []], cv_mod._ExitHitLocked),
        ):
            ir, isc = iter(seq_r), iter(seq_f)
            self.assertIsInstance(_run_confirm(hit, target, servo, rt=_aim_rt(_F1), detect_reticle=lambda *_a: next(ir), scan_fish=lambda *_a: next(isc), confirm_unseen_hit=True), exp)

        clock, seq_dl = [0.0], iter([hit, hit])
        res_dl = _run_confirm(
            hit, target, servo, aim_deadline=0.20, confirm_unseen_hit=True,
            rt=_aim_rt(_F1, sleep=lambda s: clock.__setitem__(0, clock[0] + s)),
            detect_reticle=lambda *_a: next(seq_dl), scan_fish=lambda *_a: (clock.__setitem__(0, clock[0] + 0.075), [])[1],
            monotonic_fn=lambda: clock[0],
        )
        self.assertEqual(res_dl, cv_mod._ExitNeedCancelPull("timeout", False, cv_mod._TrackedFish.from_live(target, 0.0)))

        # Unseen-fish fragmented ring (transitions >= 4) triggers 65ms recheck even when confirm_unseen_hit=False;
        # clean rings (transitions < 4) release without sleeping.
        for tr_n, seq_r, exp_t, exp_s in (
            (4, [replace(hit, transitions=4), _ret("miss", 640, 340)], cv_mod._RecheckContinue, 1),
            (4, [replace(hit, transitions=4), replace(hit, transitions=2)], cv_mod._ExitHitLocked, 1),
            (2, [replace(hit, transitions=2)], cv_mod._ExitHitLocked, 0),
        ):
            sl_f, it_r = [], iter(seq_r)
            res_f = _run_confirm(
                replace(hit, transitions=tr_n), target, servo,
                rt=_aim_rt(_F1, sleep=sl_f.append), detect_reticle=lambda *_a: next(it_r),
                scan_fish=lambda *_a: [], confirm_unseen_hit=False, confirm_fragmented_unseen_hit=True,
            )
            self.assertEqual((type(res_f), len(sl_f)), (exp_t, exp_s))

        # Tight deadline (<120ms headroom) refuses direct cast for both chained and fragmented unseen locks.
        for cu, cf, tr_n in ((True, False, 0), (False, True, 4)):
            res_tight = _run_confirm(
                replace(hit, transitions=tr_n), target, servo, aim_deadline=0.10,
                rt=_aim_rt(_F1), detect_reticle=lambda *_a, t=tr_n: replace(hit, transitions=t),
                scan_fish=lambda *_a: [], confirm_unseen_hit=cu, confirm_fragmented_unseen_hit=cf,
            )
            self.assertEqual(res_tight, cv_mod._ExitNeedCancelPull("timeout", False, cv_mod._TrackedFish.from_live(target, 0.0)))

    def test_settle_fast_exit_stale_red_protection_and_red_stuck_guards(self) -> None:
        # Fast settle exit on sample 2 (far + nearly stopped) and overshoot preservation.
        sleeps, logs = [], []
        res, _, _ = _run_aim(
            [_ret("miss", 640, 480), _ret("miss", 640, 360), _ret("miss", 640, 348), _ret("hit", 640, 180)],
            _fish(640, 180, dist=280), tracker=_tracker(3.5, 3.5, samples=1), frames=[_F1, _F1, _F2, _F3],
            logs=logs, sleep=sleeps.append, ocean_side="left", verify=False,
        )
        settle_logs = [m for m in logs if m.startswith("首段复测：")]
        self.assertEqual((res.status, len(settle_logs), settle_logs[1].endswith("结束观察。")), ("hit_cast", 2, True))
        self.assertAlmostEqual(sleeps[0], 0.16, places=3)

        # initial_frame skips pre-LMB runtime.capture().
        caps_init = [0]
        with (
            patch("maapetit.agent.navigation.controller.relative_camera", return_value=True),
            patch.object(fv_mod, "set_left_hold", return_value=True),
        ):
            r_init = cv_mod.aim_and_cast_reticle(
                SimpleNamespace(stopped=False, controller=object(), capture_vertical_scale=1.0,
                                capture=lambda: (caps_init.__setitem__(0, caps_init[0] + 1), _F1)[1],
                                sleep=lambda _s: None, log=lambda *_a, **_kw: None),  # type: ignore[arg-type]
                SimpleNamespace(release=lambda: None, check=lambda: None),  # type: ignore[arg-type]
                SimpleNamespace(detect_cast_reticle=lambda *_a, **_kw: _ret("hit", 640, 340)),  # type: ignore[arg-type]
                SimpleNamespace(tool_tab_ready=False),  # type: ignore[arg-type]
                mode="strict", ocean_side="left", initial_target=_fish(640, 340), direct_first_move=True,
                verify_fish_before_release=False, initial_frame=_F1,
            )
        self.assertEqual((r_init.status, caps_init[0]), ("hit_cast", 1))

        tr_os = _tracker(3.5, 3.5, samples=1)
        res, _, _ = _run_aim([_ret("miss", 400, 340), _ret("miss", 700, 340), _ret("miss", 712, 340), _ret("hit", 640, 340)], _fish(640, 340), tracker=tr_os, frames=[_F1, _F1, _F2, _F3], verify=False)
        self.assertEqual((res.status, tr_os.flick_overran), ("hit_cast", True))

        # Stale red after move disables fast_red_release (including timed-stop abort on flick, while non-flick keeps legacy).
        clock, cap_kw, cap_st = [0.0], [], []
        def _fake_cancel(*_a, **kw):
            cap_kw.append(dict(kw))
            lr = getattr(kw.get("evidence"), "last_ret", None)
            cap_st.append(None if lr is None else str(lr.state))
            return cv_mod._ReleaseCancelled("timeout", False, None)

        for caps, rfn, step_s, exp_fast, exp_st in (
            ([_F1, _F1], lambda *_a, **_kw: _ret("red", 500, 340), False, False, None),
            ([_F1, _F1, _F2], [_ret("red", 500, 340), _ret("miss", 620, 340)], False, None, "miss"),
            ([_F1, _F1, _F2], lambda *_a, **_kw: _ret("red", 500, 340), False, True, "red"),
            ([_F1], lambda *_a, **_kw: _ret("red", 500, 340), True, False, None),
        ):
            clock[0], cap_kw[:], cap_st[:], seen = 0.0, [], [], [0]
            it = iter(caps)
            with (
                patch("maapetit.agent.task_control.task_time.monotonic", side_effect=lambda: clock[0]),
                patch.object(cv_mod, "_execute_cancel_pull", side_effect=_fake_cancel),
                patch.object(cv_mod, "_settle_cancelled_release", return_value=cv_mod.AimResult("cancelled", _F1, cancel_reason="timeout")),
            ):
                _run_aim(
                    rfn, _fish(640, 340), tracker=cv_mod.CoastalAdaptiveTracker(), verify=False,
                    frames=lambda: (seen.__setitem__(0, seen[0] + 1), next(it, caps[-1]))[1],
                    sleep=lambda s: clock.__setitem__(0, clock[0] + s + (0.0 if step_s else 10.0)),
                )
            self.assertEqual((len(cap_kw), cap_kw[0]["scaled_cancel_pull"]), (1, True))
            if exp_fast is not None:
                self.assertEqual(cap_kw[0]["fast_red_release"], exp_fast)
            if exp_st is not None:
                self.assertEqual(cap_st[0], exp_st)
            if step_s:
                self.assertGreaterEqual(seen[0], 3)

        servo_ab = cv_mod._ReticleServo(cv_mod.CoastalAdaptiveTracker(), 1.0, flick=True)
        for scaled, exp_on_red in ((True, False), (False, True)):
            plan, _, moves, _ = _run_cancel_pull(servo_ab, _ret("red", 500, 340), lambda *_a: _ret("miss", 620, 340), ocean_side="right", reason="duration_reached", abort_triggered=True, scaled_cancel_pull=scaled, verify=False)
            self.assertEqual(plan, cv_mod._ReleaseCancelled("duration_reached", exp_on_red, None))
            self.assertEqual(len(moves) > 0, scaled)

        # Persistent stalled red (5 steps) cancels out_of_range; missing frame or >=18px progress resets; small stalled red exits timeout immediately.
        base = [_ret("miss", 500, 340), _ret("red", 620, 340), _ret("red", 620, 340)] + [_ret("red", x, 340) for x in (630, 640, 650, 660)]
        for extra, exp_st, exp_log in (
            ([_ret("red", 670, 340)], ("cancelled", "out_of_range"), True),
            ([None, _ret("red", 670, 340), _ret("hit", 900, 340)], ("hit_cast", None), False),
            ([_ret("red", 690, 340), _ret("red", 700, 340), _ret("hit", 900, 340)], ("hit_cast", None), False),
        ):
            idx, logs = [0], []
            with (
                patch.object(cv_mod, "_execute_cancel_pull", return_value=cv_mod._ReleaseCancelled("out_of_range", True, None)),
                patch.object(cv_mod, "_settle_cancelled_release", side_effect=lambda plan, **_kw: cv_mod.AimResult("cancelled", _F0, cancel_reason=plan.reason)),
            ):
                res, _, _ = _run_aim(
                    [*base, *extra], _fish(900, 340, dist=260), tracker=_tracker(3.5, 3.5, samples=1),
                    frames=lambda: (idx.__setitem__(0, idx[0] + 1), np.full((720, 1280, 3), idx[0] % 200, dtype=np.uint8))[1],
                    logs=logs, verify=False,
                )
            self.assertEqual((res.status, res.cancel_reason, any("不可抛红区" in m for m in logs)), (*exp_st, exp_log))

        t_val, fi, ri, logs_sr = [0.0], [0], [0], []
        with patch("maapetit.agent.task_control.task_time") as tt:
            tt.monotonic.side_effect = lambda: t_val[0]
            res_sr, _, _ = _run_aim(
                lambda *_a, **_kw: (ri.__setitem__(0, ri[0] + 1), _ret("miss", 520, 340) if ri[0] == 1 else _ret("red", 680, 340))[1],
                _fish(708, 340), tracker=_tracker(4.0, 4.0), logs=logs_sr,
                frames=lambda: (fi.__setitem__(0, fi[0] + 1), np.full((720, 1280, 3), min(250, fi[0] * 5), dtype=np.uint8))[1],
                sleep=lambda s: t_val.__setitem__(0, t_val[0] + max(0.05, s)),
            )
        self.assertEqual((res_sr.status, res_sr.cancel_reason), ("cancelled", "timeout"))
        self.assertTrue(any("落点未响应移动，取消本次瞄准（timeout）" in m for m in logs_sr) and not any("纠偏响应不足" in m for m in logs_sr) and any("落点已在不可抛红区，直接松手取消" in m for m in logs_sr))

    def test_lost_reticle_pullbacks_unhide_ramp_dup_frames_and_boundaries(self) -> None:
        # 1. Post-flick high-gain 2x pullback (priority over unhide), partial chunk failure, and pure horizontal + 30px skip-nudge.
        logs1: list[str] = []
        res1, moves1, _ = _run_aim([_ret("miss", 500, 420), None, None, None, None, _ret("hit", 855, 205), _ret("hit", 855, 205)], _fish(860, 200, dist=260), tracker=_tracker(6.5, 7.5), logs=logs1, unhide=True)
        self.assertEqual(res1.status, "hit_cast")
        self.assertTrue(any("第 1 次自适应限幅回拉" in m for m in logs1) and any("第 2 次自适应限幅回拉" in m for m in logs1) and not any("疑似被岸边草地遮挡" in m for m in logs1))
        self.assertTrue(all(abs(dx) <= 460 and abs(dy) <= 260 for dx, dy in moves1) and sum(dx for dx, _ in moves1 if dx < 0) < -1200 and sum(dy for _, dy in moves1 if dy > 0) > 900)

        logs_a: list[str] = []
        with (
            patch.object(cv_mod, "_execute_cancel_pull", return_value=cv_mod._ReleaseCancelled("no_reticle", False, None)),
            patch.object(cv_mod, "_settle_cancelled_release", return_value=cv_mod.AimResult("cancelled", _F0, cancel_reason="no_reticle")),
        ):
            _run_aim([_ret("miss", 500, 340)] + [None] * 6, _fish(860, 340, dist=260), tracker=_tracker(6.0, 6.0), logs=logs_a, verify=False, move_fn=lambda *_a, **_kw: False)
        self.assertFalse(any("限幅回拉" in m for m in logs_a))

        calls_b = [0]
        res_b, moves_b, _ = _run_aim([_ret("miss", 500, 340), None, None, None, None, _ret("hit", 855, 340)], _fish(860, 340, dist=260), tracker=_tracker(6.0, 6.0), verify=False, move_fn=lambda *_a, **_kw: (calls_b.__setitem__(0, calls_b[0] + 1), calls_b[0] != 2)[1])
        self.assertEqual(res_b.status, "hit_cast")
        self.assertTrue(-460 <= sum(dx for dx, _ in moves_b if dx < 0) < 0)

        logs_h: list[str] = []
        res_h, moves_h, _ = _run_aim([_ret("miss", 500, 325), None, None, _ret("hit", 750, 325), _ret("hit", 750, 325)], _fish(780, 325, dist=160), tracker=_tracker(3.3, 3.3), logs=logs_h, unhide=True)
        self.assertEqual((res_h.status, any(dx < 0 and dy == 0 for dx, dy in moves_h), any("限幅回拉" in m for m in logs_h), any("抛竿前收心" in m for m in logs_h)), ("hit_cast", True, True, False))

        # 2. Opening 3-tier unhide (-240 -> -375 -> -562) and non-flick legacy -240 mid-aim unhide.
        t_center = _fish(640, 340)
        for n_none, exp_dy, exp_msgs in ((2, -240, ("尝试上移落点显露（dy=-240）",)), (4, -(240 + 375 + 562), ("尝试上移落点显露（dy=-240）", "第 2 次, dy=-375", "第 3 次, dy=-562"))):
            logs_u: list[str] = []
            res_u, moves_u, _ = _run_aim([None] * n_none + [_ret("hit", 640, 340)] * 2, t_center, tracker=_tracker(4.7, 7.5), logs=logs_u, unhide=True)
            self.assertEqual((res_u.status, sum(dy for _, dy in moves_u)), ("hit_cast", exp_dy))
            self.assertTrue(all(abs(dy) <= 260 for _, dy in moves_u) and all(any(k in m for m in logs_u) for k in exp_msgs))

        logs_nf: list[str] = []
        res_nf, moves_nf, _ = _run_aim([_ret("miss", 540, 440), None, None, _ret("hit", 640, 340), _ret("hit", 640, 340)], t_center, tracker=cv_mod.CoastalAdaptiveTracker(), logs=logs_nf, direct=False, unhide=True)
        self.assertEqual((res_nf.status, (0, -240) in moves_nf, any("尝试上移落点显露（dy=-240）" in m for m in logs_nf)), ("hit_cast", True, True))

        # 3. Closed-loop loss after dup awaiting_response preserves last_move_delta and executes exact 50% opposite pullback.
        logs_m: list[str] = []
        res_m, _, steps_m = _run_aim(
            [_ret("miss", 520, 480), _ret("red", 702, 474), _ret("red", 702, 474), _ret("red", 702, 474), None, None, _ret("hit", 812, 166), _ret("hit", 812, 166)],
            _fish(812, 166, dist=280), tracker=_tracker(4.7, 7.5), frames=[_F0, _F0, _F1, _F0, _F0, _F1, _F0, _F1, _F0, _F1], logs=logs_m, unhide=True,
        )
        self.assertEqual((res_m.status, steps_m[5]), ("hit_cast", (int(round(-steps_m[2][0] * 0.5)), int(round(-steps_m[2][1] * 0.5)))))
        self.assertTrue(steps_m[2][0] > 0 and steps_m[2][1] < 0 and any("闭环纠偏后准星丢失，反向限幅回拉" in m for m in logs_m) and not any("疑似被岸边草地遮挡" in m for m in logs_m))

        # 4. Mid-aim grouped recovery tiers: downward (-240/-375/-562), dup-None no-stack & frozen exit, coastal unhide=False, dy=-161/-160 boundary.
        alt = [_F0, _F0, _F1, _F0, _F1, _F0, _F1, _F0, _F1, _F0, _F1, _F0, _F1]
        low_t, low_r = _fish(720, 560, dist=200), [_ret("miss", 520, 420), _ret("miss", 700, 480), _ret("miss", 700, 480), None, None, None, None, _ret("hit", 720, 560), _ret("hit", 720, 560)]
        logs_dn: list[str] = []
        res_dn, _, st_dn = _run_aim(low_r, low_t, tracker=_tracker(4.7, 7.5), frames=alt, logs=logs_dn, unhide=True)
        self.assertEqual((res_dn.status, st_dn[4][1], st_dn[5][1], st_dn[6][1]), ("hit_cast", -240, -375, -562))
        self.assertTrue(st_dn[2][1] > 0 and any("第 2 次, dy=-375" in m for m in logs_dn) and any("第 3 次, dy=-562" in m for m in logs_dn))

        logs_dup: list[str] = []
        res_dup, _, st_dup = _run_aim(low_r, low_t, tracker=_tracker(4.7, 7.5), frames=[_F0, _F0, _F1, _F0, _F1, _F0, _F0, _F0, _F1, _F0], logs=logs_dup, unhide=True)
        self.assertEqual((res_dup.status, st_dup[4][1], 5 in st_dup, 6 in st_dup, any("加大上移幅度" in m for m in logs_dup)), ("hit_cast", -240, False, False, False))

        with (
            patch.object(cv_mod, "_execute_cancel_pull", return_value=cv_mod._ReleaseCancelled("no_reticle", False, None)) as cancel_frz,
            patch.object(cv_mod, "_settle_cancelled_release", return_value=cv_mod.AimResult("cancelled", _F0, cancel_reason="no_reticle")),
        ):
            res_frz, _, _ = _run_aim(low_r[:3] + [None] * 16, low_t, tracker=_tracker(4.7, 7.5), frames=[_F0, _F0, _F1, _F0, _F1, _F0] + [_F0] * 16, unhide=True)
        self.assertEqual((res_frz.status, cancel_frz.call_args.args[0].reason), ("cancelled", "no_reticle"))

        coast_r = [_ret("miss", 520, 500), _ret("miss", 700, 460), _ret("miss", 700, 460), None, None, None, None, _ret("hit", 700, 500), _ret("hit", 700, 500)]
        res_co, _, st_co = _run_aim(coast_r, _fish(700, 500, dist=180), tracker=_tracker(4.7, 4.0), frames=alt, unhide=False)
        self.assertEqual((res_co.status, st_co[2][1], st_co[4][1], 5 in st_co, 6 in st_co), ("hit_cast", 88, -44, False, False))

        bnd_r = [_ret("miss", 520, 340), _ret("miss", 700, 398), _ret("miss", 700, 398), None, None, None, None, _ret("hit", 700, 340), _ret("hit", 700, 340)]
        for gy, exp_cl, exp_s5, exp_s6 in ((5.15, -161, 80, None), (5.12, -160, -256, -384)):
            res_b, _, st_b = _run_aim(bnd_r, _fish(700, 340, dist=180), tracker=_tracker(4.7, gy), frames=alt, unhide=True)
            self.assertEqual((res_b.status, st_b[2][1], st_b[4][1], st_b[5][1], st_b.get(6, (None, None))[1]), ("hit_cast", exp_cl, 80, exp_s5, exp_s6))

    def test_flick_calibration_y_learning_dual_governance_and_retarget_guard(self) -> None:
        from maapetit.agent.flick_calibration import GainHistory

        rt, hit_res = _aim_rt(), cv_mod.AimResult("hit_cast", np.zeros((1, 1, 3), dtype=np.uint8))

        # 1. Tiny direct Y pan ignored (never seeds candidate); large Y undershoot + consistent correction promotes gain_y.
        sv_y = cv_mod._ReticleServo(_tracker(3.4, 2.94, samples=1), 1.0, flick=True)
        _cal_step(sv_y, (370, 485), (300, -140), (460, 440), direct=True, split=True)
        self.assertAlmostEqual(sv_y.gain_y, 2.94, places=2)
        _cal_step(sv_y, (370, 485), (0, -150), (370, 465), direct=True, split=True)
        _cal_step(sv_y, (370, 465), (0, -210), (370, 435), split=True)
        self.assertAlmostEqual(sv_y.gain_y, 2.94, places=2)
        _cal_step(sv_y, (365, 487), (0, -894), (365, 353), direct=True, split=True)
        _cal_step(sv_y, (365, 353), (0, -210), (365, 323), split=True)
        self.assertGreater(sv_y.gain_y, 5.5)

        # 2. GainHistory cold-start escapes low poison (3.32); disk-seeded steady-state widens only on 2 consecutive shifts.
        cold = GainHistory((None, None))
        g = cold.accept(1, 3.3204, 3.2, confirmed_large=False)
        g = cold.accept(1, 6.2, g, confirmed_large=True)
        self.assertAlmostEqual(g, round(3.3204 * 1.35, 4), places=4)
        g = cold.accept(1, 7.2, g, confirmed_large=True)
        self.assertTrue(g > 6.0 and cold.accept(1, 7.5, g, confirmed_large=False) > 6.4)

        seeded = GainHistory((6.0, 7.5))
        for _ in range(3):
            seeded.accept(1, 7.5, 7.5, confirmed_large=False)
        self.assertAlmostEqual(seeded.accept(1, 4.5, 7.5, confirmed_large=True), 7.5, places=4)
        self.assertLess(seeded.accept(1, 4.5, 7.5, confirmed_large=True), 6.9)

        # 3. Cold-start 0.45 weight, overshoot blocks upward push, and X-only overshoots preserve Y candidates.
        tr = _tracker(4.0, 3.5)
        tr.begin_flick(rt, "pond")  # type: ignore[arg-type]
        sv = cv_mod._ReticleServo(tr, 1.0, flick=True)
        _cal_step(sv, (500, 400), (380, 0), (600, 400), direct=True)
        assert tr._flick_trial is not None
        self.assertAlmostEqual(tr._flick_trial.values[0] or 0.0, 3.96, places=4)
        _cal_step(sv, (600, 400), (144, 0), (630, 400))
        self.assertAlmostEqual(tr._flick_trial.values[0] or 0.0, 4.338, places=4)

        tr_os = _tracker(6.0, 3.5, samples=1)
        tr_os.begin_flick(rt, "pond")  # type: ignore[arg-type]
        assert tr_os._flick_trial is not None
        tr_os._flick_trial.overshot_axes[0] = True
        _cal_step(cv_mod._ReticleServo(tr_os, 1.0, flick=True), (500, 400), (210, 0), (530, 400))
        self.assertIsNone(tr_os._flick_trial.values[0])

        tr_c = cv_mod.CoastalAdaptiveTracker()
        tr_c.confirm_correction_gain(1, 7.4)
        tr_c.record_flick_result(overshot=True, axes=(True, False))
        tr_c.record_flick_result(overshot=True, axes=(True, False))
        self.assertEqual((tr_c.allow_flick(), tr_c._correction_gain.get(1)), (False, [7.4]))

        # 4. Partial commit on 多次纠偏: unestablished Y commits (preserving confirmed_large snapshot); established X skips.
        tr2 = _tracker(4.0, 3.3, samples=1)
        tr2.begin_flick(rt, "pond")  # type: ignore[arg-type]
        assert tr2._flick_trial is not None
        sv2 = cv_mod._ReticleServo(tr2, 1.0, flick=True)
        for i in range(4):
            tr2._flick_trial.motion(direct=False, probing=False, retry=False)
            if i < 2:
                _cal_step(sv2, (500, 400), (0, 105), (500, 415))
        self.assertEqual((tr2._flick_trial.rejected, tuple(tr2._flick_trial.confirmed_large)), ("多次纠偏", (False, True)))
        tr2.finish_flick(rt, hit_res)  # type: ignore[arg-type]
        assert tr2.reticle_gain is not None
        self.assertTrue(tr2.reticle_gain[1] > 3.3 * 1.2 and round(tr2.reticle_gain[0], 4) == 4.0)

        tr_sn = cv_mod.CoastalAdaptiveTracker()
        tr_sn.begin_flick(rt, "pond")  # type: ignore[arg-type]
        tr_sn.record_reticle_gain(4.0, 3.3, observed=(True, True))
        tr_sn.finish_flick(rt, hit_res)  # type: ignore[arg-type]
        tr_sn.begin_flick(rt, "pond")  # type: ignore[arg-type]
        assert tr_sn._flick_trial is not None
        tr_sn.record_reticle_gain(4.0, 6.0, observed=(False, True), confirmed_large=(False, True))
        tr_sn.record_reticle_gain(4.0, 3.8, observed=(False, True), confirmed_large=(False, False))
        self.assertEqual((tr_sn._flick_trial.values[1], tr_sn._flick_trial.confirmed_large_values[1]), (6.0, 6.0))
        for _ in range(4):
            tr_sn._flick_trial.motion(direct=False, probing=False, retry=False)
        tr_sn.finish_flick(rt, hit_res)  # type: ignore[arg-type]
        assert tr_sn.reticle_gain is not None
        self.assertAlmostEqual(tr_sn.reticle_gain[1], round(3.3 * 1.35, 4), places=4)

        for seed, obs, exp_y_up in (((4.6, None), (True, True), True), ((4.6, 7.5), (True, False), False)):
            tr_m = _tracker(4.6, 3.2 if exp_y_up else 7.5, samples=1, seeded=seed)
            tr_m.begin_flick(rt, "pond")  # type: ignore[arg-type]
            assert tr_m._flick_trial is not None
            tr_m.confirm_correction_gain(0, 6.9)
            tr_m.record_reticle_gain(6.9, 6.8 if exp_y_up else 7.5, observed=obs, confirmed_large=obs)
            for _ in range(5):
                tr_m._flick_trial.motion(direct=False, probing=False, retry=False)
            tr_m.finish_flick(rt, hit_res)  # type: ignore[arg-type]
            assert tr_m.reticle_gain is not None
            self.assertAlmostEqual(tr_m.reticle_gain[0], 4.6, places=4)
            self.assertNotIn(0, tr_m._correction_gain)
            if exp_y_up:
                self.assertGreater(tr_m.reticle_gain[1], 3.2 * 1.2)

        # 5. Established axis: symmetric direct tolerance [g/1.28, g*1.28], symmetric closed-loop skip
        # after clean direct (no downward ratchet), 0.65g lower bound & downward closed-loop only on overshoot.
        tr_st = _tracker(4.6, 7.5, seeded=(4.6, 7.5))
        tr_st.begin_flick(rt, "pond")  # type: ignore[arg-type]
        assert tr_st._flick_trial is not None
        sv_st = cv_mod._ReticleServo(tr_st, 1.0, flick=True)
        _cal_step(sv_st, (500, 400), (440, 0), (600, 400), direct=True)
        self.assertEqual((tr_st._flick_trial.direct_observed[0], round(tr_st._flick_trial.values[0] or 0.0, 4)), (True, 4.55))
        _cal_step(sv_st, (600, 400), (162, 0), (630, 400))  # upward closed-loop skipped
        _cal_step(sv_st, (630, 400), (150, 0), (650, 400))  # out-of-tol upward skipped
        _cal_step(sv_st, (650, 400), (166, 0), (690, 400))  # downward closed-loop ALSO skipped when no overshoot
        self.assertEqual((round(tr_st._flick_trial.values[0] or 0.0, 4), 0 not in tr_st._correction_gain), (4.55, True))
        tr_st._flick_trial.overshot_axes[0] = True
        _cal_step(sv_st, (690, 400), (166, 0), (730, 400))  # downward closed-loop allowed once overshot
        self.assertAlmostEqual(tr_st._flick_trial.values[0] or 0.0, 4.45, places=4)

        tr_inf = _tracker(6.2, 7.5, seeded=(6.2, 7.5))
        tr_inf.begin_flick(rt, "pond")  # type: ignore[arg-type]
        assert tr_inf._flick_trial is not None
        sv_inf = cv_mod._ReticleServo(tr_inf, 1.0, flick=True)
        _cal_step(sv_inf, (500, 400), (400, 0), (550, 400), direct=True)  # 1.29g > 1.28g rejected
        self.assertIsNone(tr_inf._flick_trial.values[0])
        sv_inf.clear_history()
        _cal_step(sv_inf, (500, 400), (450, 0), (600, 400), direct=True)  # 0.726g < g/1.28 rejected without overshoot
        self.assertIsNone(tr_inf._flick_trial.values[0])
        sv_inf.clear_history()
        tr_inf._flick_trial.overshot_axes[0] = True
        _cal_step(sv_inf, (500, 400), (450, 0), (600, 400), direct=True)  # 0.726g >= 0.65g accepted on overshoot
        self.assertAlmostEqual(tr_inf._flick_trial.values[0] or 0.0, 0.75 * 6.2 + 0.25 * 4.5, places=4)

        # 5b. Mid-aim lost-reticle recovery capped at 1 cycle (1-frame flicker tolerated; 2nd sustained loss exits early).
        frames_c = [np.full((720, 1280, 3), i * 11 % 250, dtype=np.uint8) for i in range(1, 20)]
        tr_cap = _tracker(4.0, 4.0, samples=1)
        tr_cap.record_flick_result(overshot=True, axes=(True, True))
        tr_cap.record_flick_result(overshot=True, axes=(True, True))
        exit_reasons_c: list[str] = []
        with patch.object(
            cv_mod,
            "_execute_cancel_pull",
            side_effect=lambda ex, **_kw: (exit_reasons_c.append(ex.reason), cv_mod._ReleaseCancelled(ex.reason, True, None))[1],
        ):
            res_c, moves_c, _ = _run_aim(
                [_ret("miss", 600, 420), None, None, _ret("miss", 600, 440), None, _ret("miss", 600, 455), None, None],
                _fish(600, 520), tracker=tr_cap, frames=frames_c, verify=False, unhide=True,
            )
        pb_moves = [m for m in moves_c if m == (0, -240)]
        self.assertEqual((res_c.status, exit_reasons_c, len(pb_moves)), ("cancelled", ["no_reticle"], 1))

        tr_dpi = _tracker(4.6, 7.5, seeded=(4.6, 7.5))
        for _ in range(2):
            tr_dpi._gain_history.accept(0, 4.6, 4.6)
        for ci in range(2):
            tr_dpi.begin_flick(rt, "pond")  # type: ignore[arg-type]
            assert tr_dpi._flick_trial is not None
            sv_d = cv_mod._ReticleServo(tr_dpi, 1.0, flick=True)
            _cal_step(sv_d, (500, 400), (480, 0), (560, 400), direct=True)
            _cal_step(sv_d, (560, 400), (240, 0), (590, 400))
            self.assertEqual((tr_dpi._flick_trial.direct_observed[0], tr_dpi._flick_trial.confirmed_large[0]), (False, True))
            tr_dpi.finish_flick(rt, hit_res)  # type: ignore[arg-type]
            assert tr_dpi.reticle_gain is not None
            self.assertTrue(round(tr_dpi.reticle_gain[0], 4) == 4.6 if ci == 0 else 5.2 < tr_dpi.reticle_gain[0] <= round(4.6 * 1.2, 4))

        # 6. Retarget (>40px) rejects trial; stationary same-fish flicker (<=40px) preserves valid trial.
        fish_orig, fish_reloc = _fish(640, 340), _fish(780, 340)
        for seq, det_fish, exp_rej in (
            ([_ret("hit", 640, 340), _ret("miss", 640, 340), _ret("hit", 780, 340), _ret("hit", 780, 340)], [fish_reloc], "目标重定位"),
            ([_ret("hit", 604, 340), _ret("miss", 604, 340), _ret("hit", 638, 340), _ret("hit", 638, 340)], [fish_orig], ""),
        ):
            tr_r = _tracker(3.2, 7.5, samples=1)
            tr_r.begin_flick(rt, "pond")  # type: ignore[arg-type]
            res_r, _, _ = _run_aim(seq, fish_orig, tracker=tr_r, rt=rt, fish_detector=lambda _f, d=det_fish: d)
            assert tr_r._flick_trial is not None
            self.assertEqual((res_r.status, tr_r._flick_trial.rejected), ("hit_cast", exp_rej))


if __name__ == "__main__":
    unittest.main()
