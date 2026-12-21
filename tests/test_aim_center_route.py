from __future__ import annotations

import math
import unittest
from types import SimpleNamespace

from maapetit.agent.cast_aim_entry import _CastAimReticleServo
from maapetit.agent.cast_aim_reach import CastAimPathPlanner, CastAimReachMap

_NAMES = ("up", "up_right", "right", "down_right", "down", "down_left", "left", "up_left")


def _reach_map(*, inner_anchor_radius: float = 60.0, outer_radius: float = 180.0) -> CastAimReachMap:
    center = (640.0, 470.0)
    anchor = (640.0, center[1] - inner_anchor_radius)
    endpoints = []
    for index, name in enumerate(_NAMES):
        angle = -math.pi / 2.0 + index * math.pi / 4.0
        endpoints.append(
            (
                name,
                center[0] + outer_radius * math.cos(angle),
                center[1] + outer_radius * math.sin(angle),
            )
        )
    return CastAimReachMap(
        mode="pond",
        content_size=(1280, 720),
        player_center=center,
        anchor=anchor,
        endpoints=tuple(endpoints),
    )


def _segment_avoids_hole(reach: CastAimReachMap, start: tuple[float, float], goal: tuple[float, float]) -> bool:
    length = math.hypot(goal[0] - start[0], goal[1] - start[1])
    samples = max(2, int(length / 2.0) + 1)
    for index in range(samples + 1):
        t = index / samples
        x = start[0] + (goal[0] - start[0]) * t
        y = start[1] + (goal[1] - start[1]) * t
        if reach.is_inside_inner_hole(x, y):
            return False
    return True


class CenterRouteTests(unittest.TestCase):
    def test_route_detours_when_direct_line_crosses_center_hole(self) -> None:
        reach = _reach_map()
        planner = CastAimPathPlanner(reach)
        start = (700.0, 400.0)
        goal = (560.0, 500.0)
        self.assertFalse(_segment_avoids_hole(reach, start, goal))

        waypoint, detoured = planner.route(start, goal)

        self.assertTrue(detoured)
        self.assertNotEqual(waypoint, goal)
        self.assertFalse(reach.is_inside_inner_hole(waypoint[0], waypoint[1]))
        self.assertTrue(_segment_avoids_hole(reach, start, waypoint))
        self.assertTrue(_segment_avoids_hole(reach, waypoint, goal))

    def test_route_still_plans_when_goal_is_beyond_outer_boundary(self) -> None:
        reach = _reach_map()
        planner = CastAimPathPlanner(reach)
        start = (700.0, 400.0)
        # 194 px from the player centre: outside the 180 px measured fan.
        goal = (480.0, 580.0)
        self.assertGreater(math.hypot(goal[0] - 640.0, goal[1] - 470.0), 180.0)
        self.assertFalse(reach.is_reachable(goal[0], goal[1]))
        self.assertFalse(_segment_avoids_hole(reach, start, goal))

        waypoint, detoured = planner.route(start, goal)

        self.assertTrue(detoured)
        self.assertFalse(reach.is_inside_inner_hole(waypoint[0], waypoint[1]))
        self.assertTrue(_segment_avoids_hole(reach, start, waypoint))

    def test_route_is_straight_when_segment_is_safe(self) -> None:
        reach = _reach_map()
        planner = CastAimPathPlanner(reach)
        start = (700.0, 400.0)
        goal = (700.0, 300.0)
        self.assertTrue(_segment_avoids_hole(reach, start, goal))

        waypoint, detoured = planner.route(start, goal)

        self.assertEqual(waypoint, goal)
        self.assertFalse(detoured)

    def test_goal_inside_center_hole_keeps_legacy_direct_move(self) -> None:
        reach = _reach_map()
        planner = CastAimPathPlanner(reach)
        start = (700.0, 400.0)
        goal = (630.0, 460.0)
        self.assertTrue(reach.is_inside_inner_hole(goal[0], goal[1]))

        waypoint, detoured = planner.route(start, goal)

        self.assertEqual(waypoint, goal)
        self.assertFalse(detoured)

    def test_servo_approach_uses_waypoint_and_records_route(self) -> None:
        reach = _reach_map()
        planner = CastAimPathPlanner(reach)
        servo = _CastAimReticleServo(
            SimpleNamespace(reticle_gain=None),
            1.0,
            planner=planner,
        )
        ret = SimpleNamespace(cx=700.0, cy=400.0, state="normal")

        move = servo.approach_move(ret, 560.0, 500.0, 100.0, direct=True)

        self.assertTrue(servo._last_route_detoured)
        route = servo.last_route
        self.assertIsNotNone(route)
        start, goal, waypoint, detoured = route
        self.assertEqual(start, (700.0, 400.0))
        self.assertEqual(goal, (560.0, 500.0))
        self.assertTrue(detoured)
        self.assertIsNotNone(waypoint)
        self.assertNotEqual(waypoint, goal)
        self.assertFalse(reach.is_inside_inner_hole(waypoint[0], waypoint[1]))
        self.assertTrue(_segment_avoids_hole(reach, start, waypoint))
        # The command must point toward the safe waypoint, not toward the fish.
        toward_waypoint = (waypoint[0] - ret.cx, waypoint[1] - ret.cy)
        self.assertGreater(move[0] * toward_waypoint[0] + move[1] * toward_waypoint[1], 0.0)

    def test_servo_probe_uses_waypoint_and_records_route(self) -> None:
        reach = _reach_map()
        planner = CastAimPathPlanner(reach)
        servo = _CastAimReticleServo(
            SimpleNamespace(reticle_gain=None),
            1.0,
            planner=planner,
        )
        ret = SimpleNamespace(cx=700.0, cy=400.0, state="normal")
        phase = SimpleNamespace(step=1, anchor=(518.0, 500.0), scale=1.0)

        move = servo.probe_move(ret, phase)

        self.assertTrue(servo._last_route_detoured)
        route = servo.last_route
        self.assertIsNotNone(route)
        waypoint = route[2]
        self.assertNotEqual(waypoint, (560.0, 500.0))
        self.assertFalse(reach.is_inside_inner_hole(waypoint[0], waypoint[1]))
        self.assertNotEqual(move, (0, 0))


if __name__ == "__main__":
    unittest.main()
