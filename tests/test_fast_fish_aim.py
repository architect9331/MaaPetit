"""Strict aim regressions for fast targets, brief occlusion and cancellation."""
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from tests._support import ensure_runtime_stubs

ensure_runtime_stubs()
from coastal_vision import CastReticle, FishShadow, aim_and_cast_reticle
from navigation.controller import NavigationError


def fish(x, *, y=300, source="primary"):
    return FishShadow(x, y, 200, 35, (x - 10, y - 10, 20, 20), 200, source=source)


def ring(state, x):
    return CastReticle(state, x, 300, 0.95, 0.90, 0, 150)


class TestFastFishAim(unittest.TestCase):
    def run_aim(self, frames, *, vision=None, timeout_s=4.5, move_ok=True, capture_s=0.04):
        self.now = 10.0
        self.frame_index = -2
        self.events = []
        self.retract = Mock()
        scripted = list(frames)

        def capture():
            self.now += capture_s
            self.frame_index += 1
            return self.frame_index

        def sleep(duration):
            self.now += duration

        def detect_reticle(frame, **_kwargs):
            if 0 <= frame < len(scripted):
                return scripted[frame][0]
            return ring("red", 900)

        def detect_fish(frame):
            self.events.append(("detect", frame))
            return scripted[frame][1] if 0 <= frame < len(scripted) else []

        def move(_controller, dx, dy):
            self.events.append(("move", self.frame_index, dx, dy))
            return move_ok

        def hold(_adapter, held, **_kwargs):
            self.events.append(("hold", self.frame_index, held))
            return True

        runtime = SimpleNamespace(
            stopped=False,
            controller=object(),
            capture=capture,
            sleep=sleep,
            find_text=Mock(return_value=None),
            log=lambda *args, **kwargs: self.events.append(("log", self.frame_index)),
        )
        with (
            patch("task_control.task_time.monotonic", side_effect=lambda: self.now),
            patch("navigation.controller.relative_camera", side_effect=move),
            patch("fishing_vision.set_left_hold", side_effect=hold),
            patch("fishing_vision.retract_cast_and_wait", self.retract),
        ):
            return aim_and_cast_reticle(
                runtime,
                SimpleNamespace(release=Mock(), check=Mock()),
                SimpleNamespace(detect_cast_reticle=detect_reticle),
                vision or SimpleNamespace(tool_tab_ready=False),
                mode="strict",
                initial_target=fish(450),
                ocean_side="left",
                fish_detector=detect_fish,
                timeout_s=timeout_s,
            )

    def test_leads_fast_fish_and_reacquires_after_one_missing_frame(self):
        result = self.run_aim([
            (ring("miss", 360), [fish(450)]),
            (ring("miss", 462), [fish(545)]),
            (ring("miss", 548), []),
            (ring("miss", 571), [fish(550, y=355, source="day_neutral"), fish(700, source="ai_fish")]),
            (ring("hit", 740), []),
        ], capture_s=0.08)
        moves = [event for event in self.events if event[0] == "move"]
        self.assertEqual([move[1] for move in moves], [0, 1, 3])
        self.assertGreater(moves[1][2], 250)
        self.assertGreater(moves[2][2], 250)
        self.assertEqual(result.status, "hit_cast")
        self.assertEqual(result.target_source, "ai_fish")
        self.assertEqual(result.drop_xy, (740, 300))
        self.assertEqual(self.events[-2:], [("hold", 4, False), ("log", 4)])

    def test_first_solid_ai_edge_hit_releases_without_centering(self):
        result = self.run_aim([
            (ring("miss", 375), [fish(525, source="ai_fish")]),
            (ring("hit", 450), []),
        ])
        self.assertEqual(result.status, "hit_cast")
        self.assertEqual([event[1] for event in self.events if event[0] == "move"], [0])
        self.assertEqual(self.events[-2:], [("hold", 1, False), ("log", 1)])

    def test_persistent_loss_cancels_to_red_even_if_drag_crosses_solid_ring(self):
        frames = [(ring("miss", 380), [fish(450)])]
        frames.extend((ring("miss", 450), []) for _ in range(6))
        frames.extend([(ring("hit", 690), []), (ring("red", 900), [])])
        result = self.run_aim(frames)

        self.assertEqual(result.status, "cancelled")
        self.assertEqual(result.cancel_reason, "target_lost")
        self.assertEqual(result.red_xy, (900, 300))
        self.assertEqual([e[1] for e in self.events if e[0] == "move"], [0, 6, 7])
        self.assertEqual(self.events[-1], ("hold", 8, False))
        self.retract.assert_not_called()

    def test_failed_dry_land_cancel_retracts_only_with_active_rod_hud(self):
        frames = [(ring("miss", 380), [fish(450)])] * 25
        for active in (False, True):
            with self.subTest(active=active):
                vision = SimpleNamespace(
                    tool_tab_ready=True, rod_action_ready=True,
                    is_tool_visible=lambda _frame: False,
                    is_fishing_rod_equipped=lambda _frame: False,
                    is_fishing_rod_active=lambda _frame: active,
                )
                result = self.run_aim(frames, vision=vision, timeout_s=0.1)
                self.assertEqual(result.status, "cancelled")
                self.assertIsNone(result.red_xy)
                self.assertEqual(self.retract.call_count, int(active))

    def test_failed_track_movement_releases_input_and_surfaces_error(self):
        with self.assertRaisesRegex(NavigationError, "鼠标移动失败"):
            self.run_aim([(ring("miss", 380), [fish(450)])], move_ok=False)
        self.assertEqual(self.events[-1], ("hold", 0, False))
