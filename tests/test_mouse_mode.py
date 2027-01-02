"""Offline checks for the Moonlight mouse-mode switching helpers."""

from types import SimpleNamespace

import pytest

from maapetit.agent import mouse_mode
from maapetit.agent.mouse_mode import (
    ABSOLUTE,
    RELATIVE,
    ModeSwitch,
    action_mode,
    classify_clip,
    ensure_mode,
    leave_relative,
)


class _User32:
    def __init__(self, clip):
        self.clip = clip
        self.titles = {"PetitPlanet - Moonlight"}
        self.toggles = 0
        self.screen = (1920, 1080)

    def GetSystemMetrics(self, index):
        return self.screen[0] if index == 0 else self.screen[1] if index == 1 else 0

    def GetClipCursor(self, rect):
        left, top, right, bottom = self.clip
        rect._obj.left, rect._obj.top = left, top
        rect._obj.right, rect._obj.bottom = right, bottom
        return 1

    def GetWindowTextLengthW(self, hwnd):
        return 24

    def GetWindowTextW(self, hwnd, buf, size):
        buf.value = "PetitPlanet - Moonlight"
        return 1

    def GetClassNameW(self, hwnd, buf, size):
        buf.value = "SDL_app"
        return 1

    def keybd_event(self, *args):
        self.toggles += 1


class _Adapter:
    def __init__(self, clip):
        self.user32 = _User32(clip)
        self.hwnd = 7
        self.foreground_ok = True

    @property
    def clip(self):
        return self.user32.clip

    @clip.setter
    def clip(self, value):
        self.user32.clip = value

    def foreground(self):
        return self.foreground_ok

    def activate(self):
        return True


class _Runtime:
    def __init__(self, adapter):
        self._adapter = adapter
        self.stopped = False
        self.logs = []

    def _foreground_input(self):
        return self._adapter

    def log(self, text):
        self.logs.append(text)


def test_classify_clip_matches_verified_vplus_shapes():
    assert classify_clip((321, 160, 1601, 880)) == ABSOLUTE  # 1280x720 absolute clip
    assert classify_clip((961, 520, 962, 521)) == RELATIVE  # 1x1 relative lock
    assert classify_clip(None) is None
    assert classify_clip((10, 10, 50, 50)) is None  # unknown small clip


def test_whole_desktop_clip_is_not_guessed_as_absolute():
    # No capture active (another window in front, or the clip has not settled):
    # Windows reports the full desktop. That must not be read as absolute.
    assert classify_clip((0, 0, 1920, 1080), (1920, 1080)) is None
    assert classify_clip((321, 160, 1601, 880), (1920, 1080)) == ABSOLUTE
    adapter = _Adapter((0, 0, 1920, 1080))
    rt = _Runtime(adapter)
    adapter.foreground_ok = False
    result = ensure_mode(rt, RELATIVE, activate=False)
    assert result.ok is False and "不在前台" in result.detail


CAMERA_ACTIONS = {
    "maapetit.auto_recovery",
    "maapetit.bazaar_bridge_fishing",
    "maapetit.beachcombing",
    "maapetit.calibrate_motion",
    "maapetit.claim_bazaar_daily",
    "maapetit.coastal_fishing",
    "maapetit.coastal_route_test",
    "maapetit.inland_lake_fishing",
    "maapetit.island_map_init",
    "maapetit.island_map_update",
    "maapetit.minimap_goto",
    "maapetit.pond_route",
    "maapetit.tree_chopping",
    "maapetit.tree_chopping_pickup",
}

ABSOLUTE_ACTION_NAMES = {
    "DailyRoutineAction",
    "maapetit.auto_navigate",
    "maapetit.claim_encyclopedia",
    "maapetit.claim_events",
    "maapetit.claim_footprints",
    "maapetit.claim_mail",
    "maapetit.click_recognized",
    "maapetit.craft_queue",
    "maapetit.daily_module",
    "maapetit.exploration",
    "maapetit.flower_placement",
    "maapetit.footprint_scan",
    "maapetit.glen_auto_select_daily_fish",
    "maapetit.glenn_food",
    "maapetit.map_player_locate",
    "maapetit.neighbor_scan",
    "maapetit.npc_chat",
    "maapetit.npc_visit",
    "maapetit.next.album_scan",
    "maapetit.next.auto_cook",
    "maapetit.next.bag_scan",
    "maapetit.next.cooking_inventory_scan",
    "maapetit.next.cooking_recipe_scan",
    "maapetit.next.value_cook",
    "maapetit.open_meteors",
    "maapetit.recipe_explore",
    "maapetit.redeem_codes",
    "maapetit.shop_bulk_buy",
    "maapetit.shop_item_scan",
    "maapetit.star_visit",
    "maapetit.start_game",
}

SKIP_ACTION_NAMES = {
    "InspectUIAction",
    "LogMessageAction",
    "PressConfiguredKeyAction",
    "maapetit.close_game",
    "maapetit.custom_movement",
    "maapetit.feature_settings",
    "maapetit.game_key",
    "maapetit.music_play",
    "maapetit.recipe_hint",
}


def test_action_mode_classification_covers_every_registered_action():
    import re
    from pathlib import Path

    source_root = Path(__file__).resolve().parents[1] / "src"
    registered = {
        match.group(1)
        for path in source_root.rglob("*.py")
        for match in re.finditer(r'@agent_action\("([^"]+)"', path.read_text(encoding="utf-8"))
    }
    all_actions = CAMERA_ACTIONS | ABSOLUTE_ACTION_NAMES | SKIP_ACTION_NAMES
    assert registered == all_actions
    assert len(all_actions) == 54
    assert len(CAMERA_ACTIONS) == 14
    assert len(ABSOLUTE_ACTION_NAMES) == 31
    assert len(SKIP_ACTION_NAMES) == 9

    assert mouse_mode.ABSOLUTE_ACTIONS == ABSOLUTE_ACTION_NAMES
    assert mouse_mode._SKIP_ACTIONS == SKIP_ACTION_NAMES
    for name in CAMERA_ACTIONS:
        assert action_mode(name) == RELATIVE, name
    for name in ABSOLUTE_ACTION_NAMES:
        assert action_mode(name) == ABSOLUTE, name
        assert name not in mouse_mode._SKIP_ACTIONS, name
    for name in SKIP_ACTION_NAMES:
        assert name in mouse_mode._SKIP_ACTIONS, name
        assert name not in mouse_mode.ABSOLUTE_ACTIONS, name


def test_auto_navigate_uses_absolute_for_map_then_relative_before_3d_nav(monkeypatch):
    from maapetit.agent import telemetry
    from maapetit.agent.action import claim_tasks
    from maapetit.agent.navigation import beacon_nav

    events = []

    class StubRuntime:
        stopped = False

        def log(self, _text, **_kwargs):
            pass

    monkeypatch.setattr(claim_tasks, "Runtime", lambda *_a, **_k: StubRuntime())
    monkeypatch.setattr(claim_tasks, "parse_custom_param", lambda *_a, **_k: {"mode": "aisashani"})

    def fake_ensure(_runtime, want, **_kwargs):
        events.append(("mode", want))
        return mouse_mode.ModeSwitch(ok=True)

    def fake_leave(_runtime, **kwargs):
        events.append(("leave", kwargs.get("announce")))
        return mouse_mode.ModeSwitch(ok=True)

    monkeypatch.setattr(mouse_mode, "ensure_mode", fake_ensure)
    monkeypatch.setattr(mouse_mode, "leave_relative", fake_leave)

    def fake_track(_runtime, target_name, **_kwargs):
        with mouse_mode.absolute_for_map(_runtime):
            events.append(("map", target_name))
        return True

    monkeypatch.setattr(beacon_nav, "start_map_tracking", fake_track)

    class FakeNav:
        def __init__(self, _runtime):
            pass

        def navigate_to(self, target_name, **_kwargs):
            events.append(("navigate", target_name))
            return True

    monkeypatch.setattr(beacon_nav, "BeaconNavigator", FakeNav)
    monkeypatch.setattr(telemetry, "emit_event", lambda *_a, **_k: None)
    monkeypatch.setattr(telemetry, "record_task_metrics", lambda *_a, **_k: None)

    action = claim_tasks.AutoNavigateAction()
    result = action.run.__wrapped__(action, object(), SimpleNamespace(custom_action_param="{}"))

    assert result is True
    assert events == [
        ("mode", ABSOLUTE),
        ("map", "艾莎莎尼"),
        ("leave", True),
        ("navigate", "艾莎莎尼"),
    ]


def test_travel_to_bazaar_switches_relative_after_map_before_navigation(monkeypatch):
    from maapetit.agent.navigation import beacon_nav

    events = []

    class StubRuntime:
        stopped = False

        def capture(self):
            return None

        def log(self, _text, **_kwargs):
            pass

        def press_key(self, *_args, **_kwargs):
            pass

    def fake_ensure(_runtime, want, **_kwargs):
        events.append(("mode", want))
        return mouse_mode.ModeSwitch(ok=True)

    def fake_leave(_runtime, **kwargs):
        events.append(("leave", kwargs.get("announce")))
        return mouse_mode.ModeSwitch(ok=True)

    monkeypatch.setattr(mouse_mode, "ensure_mode", fake_ensure)
    monkeypatch.setattr(mouse_mode, "leave_relative", fake_leave)

    checks = []

    def fake_in_bazaar(_runtime, _frame):
        checks.append(1)
        return len(checks) >= 2

    monkeypatch.setattr(beacon_nav, "is_in_bazaar", fake_in_bazaar)
    def fake_track(_runtime, *_a, **_k):
        with mouse_mode.absolute_for_map(_runtime):
            events.append(("map",))
        return True

    monkeypatch.setattr(beacon_nav, "start_map_tracking", fake_track)

    class FakeNav:
        def __init__(self, _runtime):
            pass

        def navigate_to(self, target_name, **_kwargs):
            events.append(("navigate", target_name))
            return True

    monkeypatch.setattr(beacon_nav, "BeaconNavigator", FakeNav)

    assert beacon_nav.travel_to_bazaar(StubRuntime()) is True
    assert events[:4] == [
        ("mode", ABSOLUTE),
        ("map",),
        ("leave", True),
        ("navigate", "艾莎莎尼"),
    ]
    assert events[4] == ("mode", ABSOLUTE)


def test_chat_navigation_reasserts_absolute_for_post_nav_ui(monkeypatch):
    from maapetit.agent.action import npc_chat

    events = []

    class StubRuntime:
        stopped = False

    class FakeNav:
        def navigate_to(self, target_name, **_kwargs):
            events.append(("navigate", target_name))
            return True

    monkeypatch.setattr(
        npc_chat.mouse_mode, "ensure_mode",
        lambda _rt, want, **_kw: events.append(("mode", want)) or mouse_mode.ModeSwitch(ok=True),
    )
    cfg = SimpleNamespace(target_candidates=["云果"], nav_timeout_s=1.0)
    res = npc_chat._track_and_navigate_detail(
        StubRuntime(),
        FakeNav(),
        lambda _rt, _name, **_kw: events.append(("track",)) or True,
        cfg,
    )
    assert res.arrived is True
    assert events == [("track",), ("navigate", "云果"), ("mode", ABSOLUTE)]


def test_visit_click_reasserts_absolute(monkeypatch):
    from maapetit.agent.action import visit_controls

    events = []
    monkeypatch.setattr(visit_controls.visit_menu, "_stale_frame", lambda _rt: False)
    monkeypatch.setattr(
        visit_controls.mouse_mode, "ensure_mode",
        lambda _rt, want, **_kw: events.append(want) or mouse_mode.ModeSwitch(ok=True),
    )
    rt = SimpleNamespace(click_box=lambda _box, post_delay: events.append("click") or True)
    assert visit_controls.click_verified(rt, (1, 2, 3, 4), post_delay=0.1) is True
    assert events == [ABSOLUTE, "click"]


def test_confirmed_absolute_action_skips_redundant_desktop_clip_toggle(monkeypatch):
    desktop_clip = (-2560, 0, 3440, 1440)
    adapter = _Adapter(desktop_clip)
    adapter.user32.screen = (3440, 1440)
    rt = _Runtime(adapter)
    toggles = []

    def fake_toggle(user32):
        toggles.append(1)
        adapter.clip = (961, 520, 962, 521) if adapter.clip == desktop_clip else desktop_clip

    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    scope_token = mouse_mode._ACTION_SCOPE.set((True,))
    mode_token = mouse_mode._KNOWN_MODE.set(ABSOLUTE)
    try:
        result = ensure_mode(rt, ABSOLUTE)
        assert result.ok and not result.changed and result.after == ABSOLUTE
        assert toggles == []

        with mouse_mode.absolute_for_map(rt):
            assert toggles == []
        assert toggles == [1]
        assert adapter.clip == (961, 520, 962, 521)
    finally:
        mouse_mode._ACTION_SCOPE.reset(scope_token)
        mouse_mode._KNOWN_MODE.reset(mode_token)


def test_beacon_map_tracking_and_cancel_wrap_absolute_then_relative(monkeypatch):
    from maapetit.agent.navigation import beacon_nav

    events = []

    class StubRuntime:
        stopped = False

    monkeypatch.setattr(
        mouse_mode, "ensure_mode",
        lambda _rt, want, **_kw: events.append(("mode", want)) or mouse_mode.ModeSwitch(ok=True),
    )
    monkeypatch.setattr(
        mouse_mode, "leave_relative",
        lambda _rt, **kw: events.append(("leave", kw.get("announce"))) or mouse_mode.ModeSwitch(ok=True),
    )
    monkeypatch.setattr(
        beacon_nav, "_start_map_tracking_impl",
        lambda _rt, *_a, **_kw: events.append(("map",)) or True,
    )
    monkeypatch.setattr(
        beacon_nav, "_cancel_map_tracking_impl",
        lambda _rt, *_a, **_kw: events.append(("cancel",)) or True,
    )

    assert beacon_nav.start_map_tracking(StubRuntime(), "艾莎莎尼") is True
    assert events == [("mode", ABSOLUTE), ("map",), ("leave", True)]
    events.clear()
    assert beacon_nav.cancel_map_tracking(StubRuntime()) is True
    assert events == [("mode", ABSOLUTE), ("cancel",), ("leave", True)]


def test_neighbor_scan_tracking_and_visit_map_modes(monkeypatch):
    from maapetit.agent.action import npc_visit, visit_navigation

    events = []

    class StubRuntime:
        stopped = False

    monkeypatch.setattr(
        mouse_mode, "ensure_mode",
        lambda _rt, want, **_kw: events.append(("mode", want)) or mouse_mode.ModeSwitch(ok=True),
    )
    monkeypatch.setattr(
        mouse_mode, "leave_relative",
        lambda _rt, **kw: events.append(("leave", kw.get("announce"))) or mouse_mode.ModeSwitch(ok=True),
    )
    monkeypatch.setattr(
        visit_navigation, "_scan_neighbors_impl",
        lambda _rt, _ledger=None, **_kw: events.append(("scan",)) or ["云果"],
    )
    monkeypatch.setattr(
        npc_visit, "track_neighbor",
        lambda *_a, **_kw: events.append(("track",)) or True,
    )

    assert visit_navigation._scan_neighbors(StubRuntime()) == ["云果"]
    assert events == [("mode", ABSOLUTE), ("scan",), ("leave", True)]
    events.clear()
    assert npc_visit._track_neighbor(StubRuntime(), SimpleNamespace(), SimpleNamespace()) is True
    assert events == [("mode", ABSOLUTE), ("track",), ("leave", True)]


def test_relative_action_in_absolute_mode_toggles_to_relative():
    adapter = _Adapter((321, 160, 1601, 880))
    rt = _Runtime(adapter)

    original_send = mouse_mode._send_toggle

    def fake_toggle(user32):
        user32.toggles += 1
        adapter.clip = (961, 520, 962, 521)

    mouse_mode._send_toggle = fake_toggle
    try:
        result = ensure_mode(rt, RELATIVE)
    finally:
        mouse_mode._send_toggle = original_send
    assert result.ok and result.changed
    assert result.before == ABSOLUTE and result.after == RELATIVE
    assert adapter.user32.toggles == 1
    assert any("相对" in line for line in rt.logs)


def test_ensure_mode_is_noop_in_requested_mode():
    adapter = _Adapter((961, 520, 962, 521))
    rt = _Runtime(adapter)
    result = ensure_mode(rt, RELATIVE)
    assert result.ok and not result.changed and not result.skipped
    assert adapter.user32.toggles == 0
    assert rt.logs == []


def test_windowed_vplus_absolute_desktop_clip_is_confirmed_and_restored(monkeypatch):
    # Moonlight V+ 6.6.2 in windowed absolute mode leaves Windows' desktop-wide
    # clip when pointer region lock is off; GetClipCursor sees the full virtual desktop.
    desktop_clip = (-2560, 0, 3440, 1440)
    adapter = _Adapter((961, 520, 962, 521))
    adapter.user32.screen = (3440, 1440)
    rt = _Runtime(adapter)
    toggles = []

    def fake_toggle(user32):
        toggles.append(1)
        adapter.clip = desktop_clip if adapter.clip != desktop_clip else (961, 520, 962, 521)

    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    result = ensure_mode(rt, ABSOLUTE)
    assert result.ok and result.changed
    assert result.before == RELATIVE and result.after == ABSOLUTE
    assert adapter.clip == desktop_clip
    assert any("绝对" in line for line in rt.logs)

    restored = leave_relative(rt, announce=True)
    assert restored.ok and restored.changed and restored.after == RELATIVE
    assert adapter.clip == (961, 520, 962, 521)
    assert len(toggles) == 2


def test_windowed_absolute_starting_on_desktop_clip_recovers_after_toggles(monkeypatch):
    desktop_clip = (-2560, 0, 3440, 1440)
    adapter = _Adapter(desktop_clip)
    adapter.user32.screen = (3440, 1440)
    rt = _Runtime(adapter)
    toggles = []

    def fake_toggle(user32):
        toggles.append(1)
        adapter.clip = (961, 520, 962, 521) if adapter.clip == desktop_clip else desktop_clip

    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    monkeypatch.setattr(mouse_mode, "MODE_READ_TIMEOUT_SEC", 0.05)
    monkeypatch.setattr(mouse_mode, "MODE_CONFIRM_TIMEOUT_SEC", 0.05)
    result = ensure_mode(rt, ABSOLUTE)
    assert result.ok and result.changed
    assert result.before is None and result.after == ABSOLUTE
    assert adapter.clip == desktop_clip
    assert len(toggles) == 2


def test_desktop_clip_is_not_absolute_when_moonlight_lost_foreground_after_toggle(monkeypatch):
    desktop_clip = (-2560, 0, 3440, 1440)
    adapter = _Adapter((961, 520, 962, 521))
    adapter.user32.screen = (3440, 1440)
    rt = _Runtime(adapter)
    toggles = []

    def fake_toggle(user32):
        toggles.append(1)
        adapter.clip = desktop_clip
        adapter.foreground_ok = False

    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    monkeypatch.setattr(mouse_mode, "MODE_CONFIRM_TIMEOUT_SEC", 0.05)
    result = ensure_mode(rt, ABSOLUTE)
    assert not result.ok
    assert len(toggles) == 1
    assert rt.logs[-1].startswith("鼠标模式未能切换为绝对")


def test_stopped_cleanup_restores_relative_and_returns_previous_focus(monkeypatch):
    desktop_clip = (-2560, 0, 3440, 1440)
    adapter = _Adapter(desktop_clip)
    adapter.user32.screen = (3440, 1440)
    adapter.foreground_ok = False
    rt = _Runtime(adapter)
    rt.stopped = True
    events = []

    monkeypatch.setattr(mouse_mode, "_foreground_hwnd", lambda _adapter: 1234)

    def fake_brief_focus(hwnd, *, timeout):
        events.append(("focus", int(hwnd), round(timeout, 2)))
        if int(hwnd) == adapter.hwnd:
            adapter.foreground_ok = True
            adapter.clip = desktop_clip
        return True

    def fake_toggle(user32):
        events.append(("toggle",))
        adapter.clip = (961, 520, 962, 521)

    monkeypatch.setattr(mouse_mode, "_brief_focus", fake_brief_focus)
    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    scope_token = mouse_mode._ACTION_SCOPE.set((True,))
    mode_token = mouse_mode._KNOWN_MODE.set(ABSOLUTE)
    try:
        result = mouse_mode.leave_relative(rt, announce=True)
        assert result.ok and result.changed and result.after == RELATIVE
        assert adapter.clip == (961, 520, 962, 521)
        assert events == [
            ("focus", adapter.hwnd, round(mouse_mode.STOP_FOCUS_TIMEOUT_SEC, 2)),
            ("toggle",),
            ("focus", 1234, round(mouse_mode.STOP_RESTORE_TIMEOUT_SEC, 2)),
        ]
        assert any("相对" in line for line in rt.logs)
    finally:
        mouse_mode._ACTION_SCOPE.reset(scope_token)
        mouse_mode._KNOWN_MODE.reset(mode_token)


def test_stopped_cleanup_skips_when_last_known_mode_is_relative(monkeypatch):
    adapter = _Adapter((961, 520, 962, 521))
    adapter.foreground_ok = False
    rt = _Runtime(adapter)
    rt.stopped = True

    def fail(*_args, **_kwargs):
        raise AssertionError("known-relative cleanup must not focus or probe")

    monkeypatch.setattr(mouse_mode, "_brief_focus", fail)
    monkeypatch.setattr(mouse_mode, "_foreground_hwnd", fail)
    scope_token = mouse_mode._ACTION_SCOPE.set((True,))
    mode_token = mouse_mode._KNOWN_MODE.set(RELATIVE)
    try:
        result = mouse_mode.leave_relative(rt, announce=True)
        assert result.ok and not result.changed and result.after == RELATIVE
        assert adapter.user32.toggles == 0 and rt.logs == []
    finally:
        mouse_mode._ACTION_SCOPE.reset(scope_token)
        mouse_mode._KNOWN_MODE.reset(mode_token)


def test_stopped_cleanup_gives_up_quickly_when_brief_focus_fails(monkeypatch):
    adapter = _Adapter((-2560, 0, 3440, 1440))
    adapter.user32.screen = (3440, 1440)
    adapter.foreground_ok = False
    rt = _Runtime(adapter)
    rt.stopped = True

    monkeypatch.setattr(mouse_mode, "_foreground_hwnd", lambda _adapter: 1234)
    monkeypatch.setattr(mouse_mode, "_brief_focus", lambda _hwnd, *, timeout: False)
    scope_token = mouse_mode._ACTION_SCOPE.set((True,))
    mode_token = mouse_mode._KNOWN_MODE.set(ABSOLUTE)
    try:
        result = mouse_mode.leave_relative(rt, announce=True)
        assert result.ok is False and result.detail == "任务已停止"
        assert adapter.user32.toggles == 0 and rt.logs == []
    finally:
        mouse_mode._ACTION_SCOPE.reset(scope_token)
        mouse_mode._KNOWN_MODE.reset(mode_token)


def test_repeated_stop_cleanup_sends_only_one_toggle(monkeypatch):
    desktop_clip = (-2560, 0, 3440, 1440)
    adapter = _Adapter(desktop_clip)
    adapter.user32.screen = (3440, 1440)
    adapter.foreground_ok = False
    rt = _Runtime(adapter)
    rt.stopped = True
    focus_calls = []

    monkeypatch.setattr(mouse_mode, "_foreground_hwnd", lambda _adapter: 1234)

    def fake_brief_focus(hwnd, *, timeout):
        focus_calls.append(int(hwnd))
        if int(hwnd) == adapter.hwnd:
            adapter.foreground_ok = True
        return True

    def fake_toggle(user32):
        user32.toggles += 1
        adapter.clip = (961, 520, 962, 521)

    monkeypatch.setattr(mouse_mode, "_brief_focus", fake_brief_focus)
    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    scope_token = mouse_mode._ACTION_SCOPE.set((True,))
    mode_token = mouse_mode._KNOWN_MODE.set(ABSOLUTE)
    try:
        first = mouse_mode.leave_relative(rt, announce=True)
        second = mouse_mode.leave_relative(rt, announce=True)
        assert first.ok and first.changed
        assert second.ok and not second.changed
        assert adapter.user32.toggles == 1
        assert focus_calls == [adapter.hwnd, 1234]
    finally:
        mouse_mode._ACTION_SCOPE.reset(scope_token)
        mouse_mode._KNOWN_MODE.reset(mode_token)


def test_stop_during_wait_aborts_without_second_toggle_or_failure_log(monkeypatch):
    adapter = _Adapter((321, 160, 1601, 880))
    rt = _Runtime(adapter)

    def fake_toggle(user32):
        user32.toggles += 1
        rt.stopped = True

    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    result = mouse_mode.ensure_mode(rt, RELATIVE, announce=True)
    assert result.ok is False and result.detail == "任务已停止"
    assert adapter.user32.toggles == 1
    assert rt.logs == []


def test_non_moonlight_window_is_left_alone():
    adapter = _Adapter((961, 520, 962, 521))
    rt = _Runtime(adapter)

    def title(hwnd, buf, size):
        buf.value = "星布谷地"
        return 1

    def cls(hwnd, buf, size):
        buf.value = "UnityWndClass"
        return 1

    adapter.user32.GetWindowTextW = title
    adapter.user32.GetClassNameW = cls
    result = ensure_mode(rt, ABSOLUTE)
    assert result.skipped and rt.logs == []
    assert adapter.user32.toggles == 0


def test_unknown_clip_is_reported_not_raised():
    adapter = _Adapter((10, 10, 50, 50))
    rt = _Runtime(adapter)
    result = ensure_mode(rt, RELATIVE)
    assert not result.ok
    assert "无法读取" not in result.detail  # it tried a toggle instead of giving up
    assert "未确认" in result.detail


def test_leave_relative_never_raises_and_keeps_relative():
    adapter = _Adapter((961, 520, 962, 521))
    rt = _Runtime(adapter)
    result = leave_relative(rt, announce=True)
    assert result.ok and not result.changed


def test_leave_relative_swallows_errors():
    rt = _Runtime(_Adapter((961, 520, 962, 521)))
    original = mouse_mode.ensure_mode

    def boom(*args, **kwargs):
        raise RuntimeError("boom")

    mouse_mode.ensure_mode = boom
    try:
        result = leave_relative(rt)
    finally:
        mouse_mode.ensure_mode = original
    assert result.ok is False and "boom" in result.detail


def test_stopped_runtime_is_not_switched():
    adapter = _Adapter((321, 160, 1601, 880))
    rt = _Runtime(adapter)
    rt.stopped = True
    result = ensure_mode(rt, RELATIVE)
    assert result.skipped and adapter.user32.toggles == 0


def test_hold_mode_restores_relative():
    adapter = _Adapter((961, 520, 962, 521))
    rt = _Runtime(adapter)
    original_send = mouse_mode._send_toggle

    def fake_toggle(user32):
        adapter.clip = (321, 160, 1601, 880) if adapter.clip[2] - adapter.clip[0] <= 1 else (961, 520, 962, 521)

    mouse_mode._send_toggle = fake_toggle
    try:
        with mouse_mode.hold_mode(rt, ABSOLUTE):
            assert adapter.clip == (321, 160, 1601, 880)
    finally:
        mouse_mode._send_toggle = original_send
    assert adapter.clip == (961, 520, 962, 521)


def test_mode_switch_dataclass_defaults():
    s = ModeSwitch(ok=True)
    assert not s.changed and not s.skipped and s.detail == ""


def _patch_runtime_adapter(monkeypatch, adapter):
    rt = _Runtime(adapter)
    monkeypatch.setattr("maapetit.agent.mouse_mode._action_runtime", lambda context: rt)
    return rt


def test_begin_without_runtime_is_skipped_and_end_does_not_raise(monkeypatch):
    # A fake context cannot build a Runtime; the mode layer must swallow that.
    with_scope = mouse_mode.begin_action_mode(object(), "maapetit.pond_route")
    assert with_scope is None or with_scope.ok is False
    mouse_mode.end_action_mode(object())


def test_nested_action_scope_does_not_restore_early(monkeypatch):
    adapter = _Adapter((961, 520, 962, 521))
    rt = _patch_runtime_adapter(monkeypatch, adapter)
    toggles = []

    def fake_toggle(user32):
        toggles.append(1)
        adapter.clip = (321, 160, 1601, 880) if adapter.clip[2] - adapter.clip[0] <= 1 else (961, 520, 962, 521)

    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    try:
        mouse_mode.begin_action_mode(object(), "maapetit.next.auto_cook")
        assert adapter.clip == (321, 160, 1601, 880)
        # A nested guarded action (e.g. MaaPetit_Daily_Message) must not touch the mode.
        mouse_mode.begin_action_mode(object(), "maapetit.pond_route")
        mouse_mode.end_action_mode(object())
        assert adapter.clip == (321, 160, 1601, 880)
        mouse_mode.end_action_mode(object())
        assert adapter.clip == (961, 520, 962, 521)
        assert len(toggles) == 2
    finally:
        mouse_mode._ACTION_SCOPE.set(())


def test_skipped_helper_action_is_left_alone_even_when_nested(monkeypatch):
    adapter = _Adapter((321, 160, 1601, 880))
    rt = _patch_runtime_adapter(monkeypatch, adapter)
    monkeypatch.setattr(mouse_mode, "_send_toggle", lambda user32: None)
    try:
        assert mouse_mode.begin_action_mode(object(), "maapetit.close_game") is None
        mouse_mode.begin_action_mode(object(), "maapetit.shop_bulk_buy")
        mouse_mode.end_action_mode(object())
        assert adapter.clip == (321, 160, 1601, 880)
        mouse_mode.end_action_mode(object())
        assert adapter.clip == (321, 160, 1601, 880)
    finally:
        mouse_mode._ACTION_SCOPE.set(())


def test_absolute_action_starts_in_absolute_and_ends_relative(monkeypatch):
    adapter = _Adapter((961, 520, 962, 521))
    rt = _patch_runtime_adapter(monkeypatch, adapter)

    def fake_toggle(user32):
        adapter.clip = (321, 160, 1601, 880) if adapter.clip[2] - adapter.clip[0] <= 1 else (961, 520, 962, 521)

    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    try:
        mouse_mode.begin_action_mode(object(), "maapetit.shop_bulk_buy")
        assert adapter.clip == (321, 160, 1601, 880)
        mouse_mode.end_action_mode(object())
        assert adapter.clip == (961, 520, 962, 521)
        assert any("相对" in line for line in rt.logs)
    finally:
        mouse_mode._ACTION_SCOPE.set(())


def test_mode_is_read_after_the_window_is_foregrounded(monkeypatch):
    """A background window reports the desktop clip, which would look like absolute."""
    adapter = _Adapter((0, 0, 1920, 1080))
    adapter.foreground_ok = False
    rt = _patch_runtime_adapter(monkeypatch, adapter)
    order = []

    def fake_ensure_foreground(runtime, ad):
        order.append("foreground")
        ad.foreground_ok = True
        ad.clip = (961, 520, 962, 521)  # Moonlight was really relative all along
        return True

    def fake_toggle(user32):
        order.append("toggle")
        adapter.clip = (321, 160, 1601, 880)

    monkeypatch.setattr(mouse_mode, "_ensure_foreground", fake_ensure_foreground)
    monkeypatch.setattr(mouse_mode, "_send_toggle", fake_toggle)
    try:
        result = ensure_mode(rt, ABSOLUTE)
        assert result.ok and result.changed
        assert order == ["foreground", "toggle"]
        assert result.before == RELATIVE
    finally:
        mouse_mode._ACTION_SCOPE.set(())


def _flip_toggle(adapter):
    def fake_toggle(user32):
        adapter.clip = (321, 160, 1601, 880) if adapter.clip[2] - adapter.clip[0] <= 1 else (961, 520, 962, 521)

    return fake_toggle


def test_footprints_claim_holds_absolute_then_returns_to_relative(monkeypatch):
    """The HUD claim helper wraps its coordinate menu work in an absolute pointer."""
    from maapetit.agent import claim_assist

    adapter = _Adapter((961, 520, 962, 521))
    rt = _Runtime(adapter)
    monkeypatch.setattr(mouse_mode, "_send_toggle", _flip_toggle(adapter))
    with claim_assist._absolute_mouse_for_claim(rt):
        assert adapter.clip == (321, 160, 1601, 880)
    assert adapter.clip == (961, 520, 962, 521)


def test_footprints_claim_leaves_other_windows_alone(monkeypatch):
    from maapetit.agent import claim_assist

    adapter = _Adapter((321, 160, 1601, 880))
    rt = _Runtime(adapter)

    def title(hwnd, buf, size):
        buf.value = "星布谷地"
        return 1

    def cls(hwnd, buf, size):
        buf.value = "UnityWndClass"
        return 1

    adapter.user32.GetWindowTextW = title
    adapter.user32.GetClassNameW = cls
    monkeypatch.setattr(mouse_mode, "_send_toggle", _flip_toggle(adapter))
    with claim_assist._absolute_mouse_for_claim(rt):
        pass
    assert adapter.user32.toggles == 0


def test_footprints_claim_is_inert_without_a_foreground_adapter():
    from maapetit.agent import claim_assist

    class Stub:
        stopped = False

        def log(self, *_args, **_kwargs):
            pass

    with claim_assist._absolute_mouse_for_claim(Stub()):
        pass


def test_footprints_claim_never_breaks_the_claim(monkeypatch):
    from maapetit.agent import claim_assist

    adapter = _Adapter((961, 520, 962, 521))
    rt = _Runtime(adapter)

    def boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(mouse_mode, "ensure_mode", boom)
    entered = []
    with claim_assist._absolute_mouse_for_claim(rt):
        entered.append(1)
    assert entered == [1]


def test_footprints_claim_skips_mode_switch_for_no_badge_and_cooldown():
    """Pre-checks that return early must never touch the Moonlight mode."""
    from types import SimpleNamespace

    import numpy as np

    from maapetit.agent import claim_assist

    frame = np.full((720, 1280, 3), (95, 75, 45), dtype=np.uint8)
    vision = SimpleNamespace(ready=True, badge_template=None)
    calls = []
    saved = claim_assist._absolute_mouse_for_claim
    claim_assist._absolute_mouse_for_claim = lambda runtime: _record(calls, runtime)
    try:
        calls.clear()
        rt = SimpleNamespace(stopped=False, _use_background_input=lambda: False, log=lambda *a, **k: None)
        state = claim_assist.HudFootprintsClaimState()
        state.cooldown_until = 9999.0
        res = claim_assist.maybe_claim_hud_footprints(
            rt, frame, vision, state, now_fn=lambda: 100.0,
        )
        assert res.reason == "cooldown" and calls == []

        state = claim_assist.HudFootprintsClaimState()
        res = claim_assist.maybe_claim_hud_footprints(
            rt, frame, vision, state, now_fn=lambda: 100.0,
        )
        assert res.reason == "no_badge" and calls == []
    finally:
        claim_assist._absolute_mouse_for_claim = saved


class _record:
    def __init__(self, calls, runtime):
        self.calls = calls
        self.runtime = runtime

    def __enter__(self):
        self.calls.append(self.runtime)

    def __exit__(self, *exc):
        return False


def test_realtime_footprint_claim_switches_absolute_before_the_ui_and_back_after(monkeypatch):
    """The claim itself runs between the absolute switch and the relative restore."""
    from types import SimpleNamespace

    import numpy as np

    from maapetit.agent import claim_assist

    events = []
    runtime = SimpleNamespace(
        stopped=False,
        _use_background_input=lambda: False,
        press_key=lambda vk, post_delay=0.0: events.append("press"),
        wait_for_text=lambda *a, **k: SimpleNamespace(text="足迹手册"),
        click=lambda x, y, post_delay=0.0: events.append("click"),
        log=lambda *a, **k: None,
    )
    state = claim_assist.HudFootprintsClaimState()

    monkeypatch.setattr(claim_assist, "find_hud_footprints_badge", lambda *a, **k: (1108, 17))
    monkeypatch.setattr(claim_assist, "claim_footprints_current_page",
                        lambda *a, **k: (events.append("claim") or (1, 0)))
    monkeypatch.setattr(claim_assist, "_close_footprints_to_main_hud", lambda rt: True)

    def fake_ensure(rt, want, **kwargs):
        events.append("absolute")
        return mouse_mode.ModeSwitch(ok=True)

    def fake_leave(rt, **kwargs):
        events.append("relative")

    monkeypatch.setattr(mouse_mode, "ensure_mode", fake_ensure)
    monkeypatch.setattr(mouse_mode, "leave_relative", fake_leave)

    frame = np.full((720, 1280, 3), (95, 75, 45), dtype=np.uint8)
    res = claim_assist.maybe_claim_hud_footprints(
        runtime, frame, SimpleNamespace(ready=True, badge_template=None), state,
        now_fn=lambda: 100.0,
    )
    assert res.reason == "claimed"
    assert events[0] == "absolute" and events[-1] == "relative"
    assert "claim" in events and events.index("claim") > 0


def test_footprint_claim_switches_back_even_if_the_claim_raises(monkeypatch):
    from maapetit.agent import claim_assist

    adapter = _Adapter((961, 520, 962, 521))
    rt = _Runtime(adapter)
    monkeypatch.setattr(mouse_mode, "_send_toggle", _flip_toggle(adapter))
    entered = []
    with pytest.raises(RuntimeError):
        with claim_assist._absolute_mouse_for_claim(rt):
            entered.append(adapter.clip)
            raise RuntimeError("claim explosion")
    assert entered == [(321, 160, 1601, 880)]
    assert adapter.clip == (961, 520, 962, 521)
