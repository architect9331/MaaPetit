from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from maapetit.agent.cast_aim_forward_learning import (
    LEARNING_INITIAL_TOLERANCE_PX,
    LEARNING_MIN_TOLERANCE_PX,
    ReachLearningStore,
    describe_learning_update,
    learn_from_verified_catch,
    learning_path_for_store,
    sync_learning_export,
)
from maapetit.agent.cast_aim_forward_reach import ForwardReachStore

CENTER = (640.0, 470.0)


def _make_store(directory: Path) -> ForwardReachStore:
    store = ForwardReachStore(
        "pond",
        (1280, 720),
        path=directory / "forward-reach-pond-1280x720.json",
    )
    store.load()
    return store


def _measure(store: ForwardReachStore, direction: str, endpoint: tuple[float, float]) -> None:
    anchor = {
        "up": (640.0, 430.0),
        "down": (640.0, 510.0),
        "left": (600.0, 470.0),
        "right": (680.0, 470.0),
    }[direction]
    store.mark_measured(
        direction,
        anchor=anchor,
        endpoint=endpoint,
        player_center=CENTER,
    )


class FakeAudit:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, object]]] = []

    def emit(self, event: str, **fields: object) -> None:
        self.events.append((event, fields))


class ReachLearningTests(unittest.TestCase):
    def test_first_update_expands_one_direction_and_exports_website_json(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            _measure(store, "up", (640.0, 200.0))  # outer = 270
            audit = FakeAudit()

            update = learn_from_verified_catch(
                store,
                "up",
                (640.0, 185.0),  # radius 285, beyond 270 + 10
                audit=audit,
            )

            self.assertTrue(update.changed)
            self.assertEqual(update.reason, "updated")
            self.assertAlmostEqual(update.before_outer_px, 270.0)
            self.assertAlmostEqual(update.after_outer_px, 285.0)
            self.assertAlmostEqual(update.delta_px, 15.0)
            self.assertAlmostEqual(update.tolerance_before_px, 10.0)
            self.assertAlmostEqual(update.tolerance_after_px, 8.0)
            self.assertEqual(update.attempts, 1)
            self.assertTrue(describe_learning_update(update))
            measurement = store.measurement("up")
            assert measurement is not None
            self.assertAlmostEqual(measurement.outer_radius, 285.0)
            self.assertEqual(measurement.anchor, (640.0, 430.0))
            self.assertAlmostEqual(measurement.endpoint[0], 640.0)
            self.assertAlmostEqual(measurement.endpoint[1], 185.0)
            self.assertIsNone(store.measurement("down"))
            self.assertTrue(
                any(event == "forward_reach_learn" and fields.get("accepted") is True for event, fields in audit.events)
            )

            export_path = learning_path_for_store(store)
            self.assertEqual(export_path.name, "reach-max-learning-pond-1280x720.json")
            payload = json.loads(export_path.read_text(encoding="utf-8"))
            self.assertEqual(payload["version"], 1)
            self.assertEqual(payload["mode"], "pond")
            self.assertEqual(payload["content_size"], [1280, 720])
            up = payload["directions"]["up"]
            self.assertTrue(up["measured"])
            self.assertAlmostEqual(up["original_outer_px"], 270.0)
            self.assertAlmostEqual(up["current_outer_px"], 285.0)
            self.assertAlmostEqual(up["delta_px"], 15.0)
            self.assertAlmostEqual(up["tolerance_px"], 8.0)
            self.assertEqual(up["updates"], 1)
            self.assertEqual(up["source"], "verified_catch")
            self.assertEqual(len(up["history"]), 1)
            down = payload["directions"]["down"]
            self.assertFalse(down["measured"])
            self.assertIsNone(down["current_outer_px"])
            self.assertAlmostEqual(down["tolerance_px"], LEARNING_INITIAL_TOLERANCE_PX)
            # Original values survive a reload; nothing is reset.
            reloaded = ReachLearningStore("pond", (1280, 720), path=export_path)
            self.assertEqual(reloaded.states["up"].updates, 1)
            self.assertAlmostEqual(reloaded.states["up"].tolerance_px, 8.0)
            self.assertAlmostEqual(reloaded.states["up"].original_outer_px, 270.0)
            reopened_store = _make_store(directory)
            reopened_store.load()
            reopened = reopened_store.measurement("up")
            assert reopened is not None
            self.assertAlmostEqual(reopened.outer_radius, 285.0)

    def test_tolerance_shrinks_to_three_and_stays_there(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            _measure(store, "right", (820.0, 470.0))  # outer = 180
            learning = ReachLearningStore(
                "pond", (1280, 720), path=learning_path_for_store(store)
            )
            radii = [191.0, 200.0, 207.0, 212.0, 216.0]
            expected_tolerances = [8.0, 6.0, 4.0, 3.0, 3.0]
            for radius, expected_tolerance in zip(radii, expected_tolerances):
                update = learning.learn(store, "right", (640.0 + radius, 470.0))
                self.assertTrue(update.changed, update.reason)
                self.assertAlmostEqual(update.tolerance_after_px, expected_tolerance)
            self.assertAlmostEqual(learning.states["right"].tolerance_px, LEARNING_MIN_TOLERANCE_PX)
            self.assertEqual(learning.states["right"].updates, 5)

            accepted = learning.learn(store, "right", (640.0 + 220.0, 470.0))
            self.assertTrue(accepted.changed)
            self.assertAlmostEqual(accepted.after_outer_px, 220.0)
            self.assertAlmostEqual(learning.states["right"].tolerance_px, 3.0)

            rejected = learning.learn(store, "right", (640.0 + 223.0, 470.0))
            self.assertFalse(rejected.changed)
            self.assertEqual(rejected.reason, "within-tolerance")
            self.assertAlmostEqual(store.measurement("right").outer_radius, 220.0)
            self.assertEqual(learning.states["right"].attempts, 7)
            self.assertAlmostEqual(learning.states["right"].tolerance_px, 3.0)

    def test_evidence_within_tolerance_does_not_expand_and_beyond_does(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            _measure(store, "up", (640.0, 200.0))  # outer = 270
            learning = ReachLearningStore(
                "pond", (1280, 720), path=learning_path_for_store(store)
            )

            rejected = learning.learn(store, "up", (640.0, 193.0))  # radius 277 <= 280

            self.assertFalse(rejected.changed)
            self.assertEqual(rejected.reason, "within-tolerance")
            self.assertAlmostEqual(store.measurement("up").outer_radius, 270.0)
            self.assertEqual(learning.states["up"].attempts, 1)
            self.assertEqual(learning.states["up"].updates, 0)
            self.assertAlmostEqual(learning.states["up"].tolerance_px, 10.0)
            payload = json.loads(learning.path.read_text(encoding="utf-8"))
            self.assertEqual(payload["directions"]["up"]["attempts"], 1)
            self.assertAlmostEqual(payload["directions"]["up"]["current_outer_px"], 270.0)

            accepted = learning.learn(store, "up", (640.0, 140.0))  # radius 330 > 280
            self.assertTrue(accepted.changed)
            self.assertAlmostEqual(store.measurement("up").outer_radius, 330.0)
            self.assertAlmostEqual(learning.states["up"].tolerance_px, 8.0)

    def test_catch_inside_current_boundary_is_a_noop(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            _measure(store, "left", (460.0, 470.0))  # outer = 180
            learning = ReachLearningStore(
                "pond", (1280, 720), path=learning_path_for_store(store)
            )

            update = learning.learn(store, "left", (500.0, 470.0))  # radius 140

            self.assertFalse(update.changed)
            self.assertEqual(update.reason, "inside")
            self.assertFalse(learning.path.exists())
            self.assertEqual(learning.states["left"].attempts, 0)

    def test_only_one_direction_changes_per_verified_catch(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            _measure(store, "up", (640.0, 200.0))  # outer = 270
            _measure(store, "right", (820.0, 470.0))  # outer = 180
            learning = ReachLearningStore(
                "pond", (1280, 720), path=learning_path_for_store(store)
            )

            update = learning.learn(store, "right", (835.0, 470.0))  # radius 195

            self.assertTrue(update.changed)
            self.assertAlmostEqual(store.measurement("right").outer_radius, 195.0)
            self.assertAlmostEqual(store.measurement("up").outer_radius, 270.0)
            payload = json.loads(learning.path.read_text(encoding="utf-8"))
            self.assertAlmostEqual(payload["directions"]["right"]["delta_px"], 15.0)
            self.assertAlmostEqual(payload["directions"]["up"]["delta_px"], 0.0)
            self.assertEqual(payload["directions"]["up"]["updates"], 0)

    def test_unmeasured_direction_is_never_synthesised(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            _measure(store, "up", (640.0, 200.0))
            learning = ReachLearningStore(
                "pond", (1280, 720), path=learning_path_for_store(store)
            )

            update = learning.learn(store, "down", (640.0, 700.0))

            self.assertFalse(update.changed)
            self.assertEqual(update.reason, "unmeasured")
            self.assertIsNone(store.measurement("down"))
            self.assertFalse(learning.path.exists())

    def test_learning_file_that_is_a_directory_fails_without_memory_mutation(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            _measure(store, "up", (640.0, 200.0))
            blocked = directory / "reach-max-learning-pond-1280x720.json"
            blocked.mkdir()
            learning = ReachLearningStore("pond", (1280, 720), path=blocked)

            update = learning.learn(store, "up", (640.0, 150.0))

            self.assertFalse(update.changed)
            self.assertEqual(update.reason, "save-failed")
            self.assertAlmostEqual(store.measurement("up").outer_radius, 270.0)
            self.assertEqual(learning.states["up"].updates, 0)
            self.assertEqual(learning.states["up"].attempts, 0)
            self.assertAlmostEqual(learning.states["up"].tolerance_px, 10.0)

    def test_forward_cache_failure_rolls_back_export(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            _measure(store, "up", (640.0, 200.0))
            learning = ReachLearningStore(
                "pond", (1280, 720), path=learning_path_for_store(store)
            )

            original_save = store.save
            store.save = lambda: False  # type: ignore[method-assign]
            try:
                update = learning.learn(store, "up", (640.0, 185.0))
            finally:
                store.save = original_save

            self.assertFalse(update.changed)
            self.assertEqual(update.reason, "save-failed")
            self.assertAlmostEqual(store.measurement("up").outer_radius, 270.0)
            self.assertEqual(learning.states["up"].updates, 0)
            payload = json.loads(learning.path.read_text(encoding="utf-8"))
            self.assertAlmostEqual(payload["directions"]["up"]["current_outer_px"], 270.0)
            self.assertEqual(payload["directions"]["up"]["updates"], 0)

    def test_sync_export_creates_snapshot_for_existing_cache(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            _measure(store, "down", (640.0, 740.0))  # outer = 270
            self.assertFalse(learning_path_for_store(store).exists())

            self.assertTrue(sync_learning_export(store))

            payload = json.loads(learning_path_for_store(store).read_text(encoding="utf-8"))
            down = payload["directions"]["down"]
            self.assertAlmostEqual(down["original_outer_px"], 270.0)
            self.assertAlmostEqual(down["current_outer_px"], 270.0)
            self.assertAlmostEqual(down["delta_px"], 0.0)
            self.assertAlmostEqual(down["tolerance_px"], 10.0)
            self.assertEqual(down["updates"], 0)

    def test_replace_measured_requires_existing_direction(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            store = _make_store(directory)
            with self.assertRaises(ValueError):
                store.replace_measured(
                    "up",
                    anchor=(640.0, 430.0),
                    endpoint=(640.0, 150.0),
                    player_center=CENTER,
                )


if __name__ == "__main__":
    unittest.main()
