"""Six-pond integration checks. No live window or game input required."""

import json
import re
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock

import cv2
import numpy as np
import pytest

from maapetit.agent.action import pond_calibration as calibration
from maapetit.agent.action import pond_six as six
from maapetit.agent.action.pond_route import Lost
from maapetit.agent.diagnostics import diagnostic_image
from maapetit.agent.stamina import StaminaService
from maapetit.agent.task_control import TaskStopped

ROOT = Path(__file__).resolve().parents[1]


def test_six_tasks_are_opt_in_and_translated():
    manifest = json.loads((ROOT / "interface.json").read_bytes())
    assert manifest["import"].count("tasks/PondRoute.json") == 1
    raw = (ROOT / "tasks/PondRoute.json").read_text(encoding="utf8")
    ui = json.loads(raw)
    nodes = json.loads((ROOT / "resource/pipeline/pond_route.json").read_bytes())
    assert (
        {t["entry"] for t in ui["task"]}
        == set(nodes)
        == {"MaaPetit_SixFishing", "MaaPetit_SixCalibration"}
    )
    for task in ui["task"]:
        assert task["controller"] == ["petit_windows"]
        assert not task["default_check"]
        assert set(task["option"]) <= ui["option"].keys()
        assert nodes[task["entry"]]["custom_action"] == "maapetit.pond_route"
    for lang in ("zh_cn", "en_us"):
        strings = json.loads((ROOT / f"resource/i18n/{lang}.json").read_bytes())
        assert all(strings[k] for k in re.findall(r'"\$([\w.]+)"', raw))


def test_separate_cast_models_and_viewport_keys():
    models = [six.seed_model(calibration.SEED_KEY, n) for n in "123"]
    assert all(models) and len({id(m) for m in models}) == 3
    assert six.SIX_WATER_PATH.is_file()
    assert six.seed_model(("pond", 1920, 1200), "1") is None
    assert calibration.profile_key(
        NS(frame_viewport=NS(content_size=(1920, 1200)))
    ) == ("pond", 1920, 1200)


def test_invalid_calibration_preserves_previous_profile(tmp_path, monkeypatch):
    dest = tmp_path / "profile.json"
    monkeypatch.setattr(calibration, "profile_path", lambda key: dest)
    key = calibration.SEED_KEY
    data = {"version": 2, "size": [1280, 720], "ppd": 18.75, "pools": {}}
    calibration.save_profile(key, data)
    before = dest.read_bytes()
    with pytest.raises(Lost):
        calibration.save_profile(key, dict(data, ppd=float("nan")))
    assert dest.read_bytes() == before
    assert calibration.load_profile(key) == data
    assert calibration.load_profile(("pond", 1920, 1200)) == {}


def test_water_and_target_do_not_cross_the_divider():
    both, single = six.ROUTE[:2]
    mask = np.zeros((720, 1280), np.uint8)
    mask[150:415, 220:600] = 1
    assert six.valid_water(single, six.water_fractions(mask, single))
    assert not six.valid_water(both, six.water_fractions(mask, both))
    mask[218:415, 726:982] = 1
    assert six.valid_water(both, six.water_fractions(mask, both))
    assert not six.valid_water(single, six.water_fractions(mask, single))
    for x, left in [(599, True), (600, False)]:
        fish = NS(cx=x, cy=260)
        assert six.belongs("A3", fish) == left
        assert six.belongs("A2", fish) != left


def make_route(tmp_path):
    rt = Mock(stopped=False, frame_viewport=None)
    rt.capture.return_value = np.full((720, 1280, 3), 200, np.uint8)
    return six.SixPatrol(rt, tmp_path, {"laps": 0, "route_only": True})


@pytest.mark.parametrize("interrupted", [False, True])
def test_route_only_walks_one_lap_and_releases_controls(
    tmp_path, monkeypatch, interrupted
):
    route = make_route(tmp_path)
    monkeypatch.setattr(
        six,
        "six_water_segmenter",
        lambda: NS(ready=True, model_path=six.SIX_WATER_PATH),
    )
    monkeypatch.setattr(six, "ensure_walk_mode", Mock())
    for method in ("top", "stand", "start_running", "check_motion", "ready"):
        monkeypatch.setattr(route, method, Mock())
    visits = []

    def advance():
        visits.append((route.station.name, route.station.ponds))
        if interrupted:
            raise TaskStopped("stop")
        route.leg += 1

    monkeypatch.setattr(route, "advance", advance)
    if interrupted:
        with pytest.raises(TaskStopped):
            route.run()
    else:
        assert route.run()
        assert visits == [
            ("a1", ("A3", "A2")),
            ("a2", ("A1",)),
            ("b1", ("B3", "B2")),
            ("b2", ("B1",)),
        ]
        assert route.station.name == "a1"
    route.adapter.release.assert_called_once()
    route.rt.press_key.assert_not_called()
    expected, _ = diagnostic_image(route.last, full_frame=True)
    assert np.array_equal(
        cv2.imdecode(np.fromfile(tmp_path / "initial.png", np.uint8), 1), expected
    )
    assert np.any(expected != route.last)


def test_motion_stops_on_focus_or_generation_change(tmp_path):
    route = make_route(tmp_path)
    route.hold_generation = route.adapter.generation = 1
    route.adapter.foreground.return_value = False
    with pytest.raises(Lost):
        route.check_motion()
    route.adapter.foreground.return_value = True
    route.adapter.generation = 2
    with pytest.raises(Lost):
        route.check_motion()


def test_travel_food_respects_stamina_guards():
    rt = Mock(stopped=False)
    vision = Mock(ready=True, bag_backoff=None)
    vision.inspect.return_value = NS(hud_visible=True, food_configured=True)
    service = StaminaService(rt, vision, metrics=NS(grace_until=0))
    frame = np.zeros((720, 1280, 3), np.uint8)
    for attr in ("stopped", "grace", "disabled", "hidden"):
        rt.stopped = attr == "stopped"
        service.metrics.grace_until = float("inf") if attr == "grace" else 0
        service.auto_eat = attr != "disabled"
        vision.inspect.return_value.hud_visible = attr != "hidden"
        assert not service.try_portable_food(frame)
    rt.press_key.assert_not_called()
    vision.inspect.return_value.hud_visible = True
    assert service.try_portable_food(frame)
    rt.press_key.assert_called_once_with("food", post_delay=0.0)


def test_movement_reacquires_logical_keys_after_release(tmp_path):
    from contextlib import contextmanager

    route = make_route(tmp_path)
    adapter = route.adapter
    adapter.held = set()
    adapter.bindings = {
        "forward": NS(code=72, kind="key"),
        "toggle_run": NS(code=17, kind="key"),
    }
    entered = []

    @contextmanager
    def hold(names):
        entered.append(tuple(names))
        adapter.held.update(adapter.bindings[n].code for n in names)
        try:
            yield adapter
        finally:
            adapter.held.clear()

    route.rt.pressed_keys = hold
    route.start_running()
    route.keep_running()
    assert adapter.held == {72, 17}
    adapter.held.clear()
    route.keep_running()
    assert entered == [("forward", "toggle_run")] * 2
    route.movement_keys.close()
    assert not adapter.held


def test_patrol_fishes_six_ponds_and_stops_at_lap_limit(tmp_path, monkeypatch):
    route = make_route(tmp_path)
    route.params.update(laps=1, route_only=False)
    monkeypatch.setattr(six, "ensure_walk_mode", Mock())
    for method in (
        "top",
        "stand",
        "start_running",
        "check_motion",
        "ready",
        "resume_single",
    ):
        monkeypatch.setattr(route, method, Mock())
    visits = []

    def visit(pond):
        visits.append(pond)
        return False

    def advance():
        route.leg += 1
        assert route.leg <= 4

    monkeypatch.setattr(route, "advance", advance)
    fishing = NS(seg=NS(ready=True, model_path=six.SIX_WATER_PATH), visit=visit)
    assert route.run(fishing)
    assert visits == ["A3", "A2", "A1", "B3", "B2", "B1"]
    route.adapter.release.assert_called_once()


def test_travel_food_requires_distinct_frames_and_one_tap_per_leg(
    tmp_path, monkeypatch
):
    from maapetit.agent import fishing_vision
    from maapetit.agent.action import pond_food

    route = make_route(tmp_path)
    route.leg = 1
    route.hold_generation = route.adapter.generation = 1
    route.adapter.buttons = set()
    status = NS(food_configured=True, hunger_zero=False, hud_visible=True)
    food = Mock(ready=True, bag_backoff=None)
    food._inspect_with_key.return_value = (status, (200, 200))
    food.inspect.return_value = status
    count = NS(eats=0, eat_metrics=NS(grace_until=0))
    session = NS(
        route=route,
        rt=route.rt,
        adapter=route.adapter,
        auto_eat=True,
        food=food,
        count=count,
        dialog=NS(detect=lambda frame: None),
        stop=NS(timed_stop=lambda: False),
    )
    monkeypatch.setattr(
        fishing_vision, "has_fishing_blocking_popup_cue", lambda frame: False
    )
    watch = pond_food.SixTravelFood(session)
    watch.read_low = lambda *args: 6
    monkeypatch.setattr(
        pond_food, "time", NS(monotonic=iter([10.0, 10.1, 10.2, 10.3]).__next__)
    )
    frame = route.rt.capture()
    watch.observe(frame, moving=True, elapsed=0.1)
    watch.observe(frame, moving=True, elapsed=0.2)
    route.rt.press_key.assert_not_called()
    watch.observe(frame.copy(), moving=True, elapsed=0.3)
    watch.pending = None
    watch.observe(frame.copy(), moving=True, elapsed=0.4)
    watch.observe(frame.copy(), moving=True, elapsed=0.5)
    route.rt.press_key.assert_called_once_with("food", post_delay=0.0)
