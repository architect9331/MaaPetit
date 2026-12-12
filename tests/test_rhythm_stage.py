"""Offline tests for the Alai Stage auto-rhythm task (`maapetit.rhythm_stage`)."""
from __future__ import annotations

from dataclasses import dataclass
import importlib.util
import inspect
import json
from pathlib import Path
import struct
import sys
import types
import unittest
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]


def _install_missing_stubs() -> None:
    """Provide minimal module stubs only when `maa`, `cv2`, or `numpy` are absent."""
    if importlib.util.find_spec("numpy") is None and "numpy" not in sys.modules:
        np_mod = types.ModuleType("numpy")
        np_mod.uint8 = int
        np_mod.ndarray = object
        np_mod.fromfile = lambda *a, **kw: b""
        np_mod.ascontiguousarray = lambda x: x
        sys.modules["numpy"] = np_mod

    if importlib.util.find_spec("cv2") is None and "cv2" not in sys.modules:
        cv2_mod = types.ModuleType("cv2")
        cv2_mod.IMREAD_COLOR = 1
        cv2_mod.IMREAD_GRAYSCALE = 0
        cv2_mod.IMREAD_UNCHANGED = -1
        cv2_mod.TM_CCOEFF_NORMED = 5
        cv2_mod.INTER_AREA = 3
        cv2_mod.INTER_LINEAR = 1
        cv2_mod.imdecode = lambda *a, **kw: None
        sys.modules["cv2"] = cv2_mod

    if importlib.util.find_spec("maa") is None and "maa" not in sys.modules:
        maa_mod = types.ModuleType("maa")
        maa_agent = types.ModuleType("maa.agent")
        maa_agent_server = types.ModuleType("maa.agent.agent_server")

        class _FakeAgentServer:
            @staticmethod
            def custom_action(_name):
                return lambda cls: cls

            @staticmethod
            def custom_recognition(_name):
                return lambda cls: cls

        maa_agent_server.AgentServer = _FakeAgentServer

        maa_custom_action = types.ModuleType("maa.custom_action")

        class _FakeCustomAction:
            class RunArg:
                pass

            class RunResult:
                pass

        maa_custom_action.CustomAction = _FakeCustomAction

        maa_custom_rec = types.ModuleType("maa.custom_recognition")

        class _FakeCustomRecognition:
            class AnalyzeResult:
                def __init__(self, box=None, detail=None):
                    self.box = box
                    self.detail = detail

        maa_custom_rec.CustomRecognition = _FakeCustomRecognition

        maa_define = types.ModuleType("maa.define")
        maa_define.OCRResult = object
        maa_define.RecognitionDetail = object
        maa_define.Rect = tuple

        maa_context = types.ModuleType("maa.context")
        maa_context.Context = object

        maa_resource = types.ModuleType("maa.resource")
        maa_resource.Resource = object

        maa_tasker = types.ModuleType("maa.tasker")
        maa_tasker.Tasker = object

        sys.modules.update(
            {
                "maa": maa_mod,
                "maa.agent": maa_agent,
                "maa.agent.agent_server": maa_agent_server,
                "maa.custom_action": maa_custom_action,
                "maa.custom_recognition": maa_custom_rec,
                "maa.define": maa_define,
                "maa.context": maa_context,
                "maa.resource": maa_resource,
                "maa.tasker": maa_tasker,
            }
        )


_install_missing_stubs()

from maapetit.agent import rhythm_stage_vision as rev  # noqa: E402
from maapetit.agent.action.rhythm_stage import (  # noqa: E402
    SWEEP_LEFT_DX,
    _ContinuousWalker,
    run_rhythm_stage_loop,
)
from maapetit.agent.game_keys import Binding  # noqa: E402
from maapetit.agent.task_control import task_time  # noqa: E402


@dataclass(frozen=True)
class _FakeHit:
    text: str
    box: tuple[int, int, int, int]
    score: float = 0.99

    @property
    def center(self) -> tuple[int, int]:
        x, y, w, h = self.box
        return (x + w // 2, y + h // 2)


def _rect_intersects(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> bool:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    return ax < bx + bw and ax + aw > bx and ay < by + bh and ay + ah > by


class _FakeRuntime:
    """Deterministic scriptable runtime double for rhythm event loop unit tests."""

    def __init__(self, frames: list[dict], *, clock_step_on_click: dict[str, float] | None = None):
        self._frames = frames
        self._idx = 0
        self.now = 100.0
        self.stopped = False
        self.clicks: list[tuple[int, int, bool]] = []
        self.keys: list[str] = []
        self.holds: list[tuple[str, float]] = []
        self.scrolls: list[tuple[int, int, int]] = []
        self.logs: list[str] = []
        self.camera_turns: list[tuple[int, int]] = []
        self.ocr_calls: list[tuple[int, int, int, int]] = []
        self.down_calls: list[str] = []
        self.up_calls: list[str] = []
        self.release_calls = 0
        self._capture_on_frame = 0
        self._clock_step_on_click = clock_step_on_click or {}
        self._fg_adapter = _FakeForegroundAdapter(self)

    def _foreground_input(self):
        return self._fg_adapter

    def _current(self) -> dict:
        if self._idx >= len(self._frames):
            return self._frames[-1]
        return self._frames[self._idx]

    def _advance(self) -> None:
        if self._idx + 1 < len(self._frames):
            self._idx += 1
            self._capture_on_frame = 0

    def sleep(self, seconds: float) -> None:
        self.now += float(seconds)

    def capture(self):
        cur = self._current()
        self._capture_on_frame += 1
        after = cur.get("advance_after_captures")
        if after is not None and self._capture_on_frame > int(after):
            self._advance()
            cur = self._current()
            self._capture_on_frame = 1
        return cur

    def ocr(self, *, roi=(0, 0, 1280, 720), frame=None):
        self.ocr_calls.append(tuple(int(v) for v in roi))
        f = self._current() if frame is None else frame
        return [h for h in f.get("ocr", []) if _rect_intersects(tuple(roi), h.box)]

    def find_text(self, patterns, *, roi=(0, 0, 1280, 720), frame=None, exact=False, regex=False, ignore_case=False):
        del exact, regex, ignore_case
        pats = [patterns] if isinstance(patterns, str) else list(patterns)
        for hit in self.ocr(roi=roi, frame=frame):
            if any(p in hit.text for p in pats):
                return hit
        return None

    def click(self, x: int, y: int, *, post_delay: float = 0.45, hold_alt: bool = False) -> bool:
        self.clicks.append((int(x), int(y), bool(hold_alt)))
        self.now += post_delay
        cur = self._current()
        expect = cur.get("advance_on_click")
        if expect is None or expect in self._matching_labels_at(cur, x, y):
            self._advance()
        return True

    @staticmethod
    def _matching_labels_at(cur: dict, x: int, y: int) -> set[str]:
        matched: set[str] = set()
        for h in cur.get("ocr", []):
            bx, by, bw, bh = h.box
            if bx - 25 <= x <= bx + bw + 25 and by - 25 <= y <= by + bh + 25:
                matched.add(h.text)
        if abs(x - rev.OTHER_EARLY_START_ACCEPT_PT[0]) <= 30 and abs(y - rev.OTHER_EARLY_START_ACCEPT_PT[1]) <= 30:
            matched.add("__ACCEPT_CIRCLE__")
        if any(abs(x - sx) <= 80 and abs(y - sy) <= 40 for sx, sy in rev.SONG_SLOT_PTS):
            matched.add("__SONG_SLOT__")
        if abs(x - rev.SAFE_CONTINUE_PT[0]) <= 120 and abs(y - rev.SAFE_CONTINUE_PT[1]) <= 60:
            matched.add("__SAFE_CONTINUE__")
        return matched

    def scroll(self, x: int, y: int, *, dx: int = 0, dy: int = -120, steps: int = 1, step_interval: float = 0.025, post_delay: float = 0.25) -> bool:
        del dx, steps, step_interval
        self.scrolls.append((int(x), int(y), int(dy)))
        self.now += post_delay
        if self._current().get("advance_on_scroll"):
            self._advance()
        return True

    def press_key(self, target: str | int, *, post_delay: float = 0.4, allow_brief_focus: bool = False) -> bool:
        del allow_brief_focus
        self.keys.append(str(target))
        self.now += post_delay
        if self._current().get("advance_on_key") == str(target):
            self._advance()
        return True

    def hold_key(self, target: str, seconds: float) -> bool:
        self.holds.append((str(target), float(seconds)))
        self.now += float(seconds)
        return True

    def log(self, text: str, *, detail: bool = False, after_stop: bool = False) -> None:
        del detail, after_stop
        self.logs.append(text)


class _FakeForegroundAdapter:
    def __init__(self, runtime: _FakeRuntime):
        self._rt = runtime
        self.bindings = {"forward": "forward"}

    def _down(self, binding) -> None:
        self._rt.down_calls.append(str(binding))

    def _up(self, binding) -> None:
        self._rt.up_calls.append(str(binding))

    def release(self) -> None:
        self._rt.release_calls += 1


class _FakeEventVision:
    ready = True

    def detect_bunny_sign(self, frame, *, hint=None):
        del hint
        return frame.get("bunny_sign")

    def detect_interact_f_y(self, frame):
        return frame.get("interact_f_y")

    def has_yellow_accept_circle(self, frame):
        return bool(frame.get("yellow_accept", False))

    def accept_early_start_point(self) -> tuple[int, int]:
        return rev.OTHER_EARLY_START_ACCEPT_PT

    def compute_frame_motion(self, prev_frame, curr_frame):
        del prev_frame
        return float(curr_frame.get("motion", 10.0))


class _FakeRhythmVision:
    ready = True

    def detect_banner(self, frame):
        phase = frame.get("banner")
        return SimpleNamespace(phase=phase) if phase else None


def _hud_hits():
    return [
        _FakeHit("离开", (780, 30, 40, 30)),
        _FakeHit("背包", (1205, 30, 40, 30)),
    ]


class TestRhythmStageStateMachine(unittest.TestCase):
    def test_solo_initiator_full_loop_stops_at_max_rounds(self) -> None:
        frames = [
            # 0: At registration stand with [F] 报名 focused
            {
                "ocr": [*_hud_hits(), _FakeHit("报名", (890, 430, 60, 32))],
                "interact_f_y": 446,
                "advance_on_key": "interact",
            },
            # 1: Sign dialogue intro -> press skip
            {
                "ocr": [_FakeHit("阿莱代班站牌", (350, 500, 140, 30))],
                "advance_on_key": "skip",
            },
            # 2: Dialogue choice -> click 报名参赛
            {
                "ocr": [_FakeHit("报名参赛", (860, 300, 120, 34))],
                "advance_on_click": "报名参赛",
            },
            # 3: 2D song menu -> click first song, simple difficulty, 确认报名
            {
                "ocr": [
                    _FakeHit("选择街舞音乐", (40, 18, 160, 40)),
                    _FakeHit("简单节奏", (600, 652, 95, 30)),
                    _FakeHit("确认报名", (1050, 646, 120, 36)),
                ],
                "advance_on_click": "确认报名",
            },
            # 4: Queue left panel -> waits 3.5s then clicks 提前开始 (hold_alt=True)
            {
                "ocr": [
                    *_hud_hits(),
                    _FakeHit("匹配中 1/4...", (110, 20, 120, 32)),
                    _FakeHit("提前开始", (295, 582, 110, 34)),
                ],
                "advance_on_click": "提前开始",
            },
            # 5: Center modal 确定要提前开始吗？ -> click 是的 (hold_alt=False)
            {
                "ocr": [
                    _FakeHit("确定要提前开始吗？", (540, 290, 200, 34)),
                    _FakeHit("是的", (720, 436, 70, 34)),
                ],
                "advance_on_click": "是的",
            },
            # 6: Dance banner appears -> run_dance_fn takes over
            {
                "banner": "LISTEN",
            },
        ]
        rt = _FakeRuntime(frames)
        dance_calls: list[str] = []

        def fake_dance(_rt, _rv, *, initial_phase, initial_frame, initial_ts):
            del initial_frame, initial_ts
            dance_calls.append(initial_phase)
            return SimpleNamespace(rounds=4, notes_played=12, avg_bar_sec=2.0, outcome="completed")

        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=rt.sleep,
            turn_camera_fn=lambda r, dx, dy: rt.camera_turns.append((dx, dy)) or True,
            run_dance_fn=fake_dance,
        )

        self.assertTrue(res.succeeded)
        self.assertEqual(res.rounds, 1)
        self.assertEqual(res.stop_reason, "max_rounds_reached")
        self.assertEqual(dance_calls, ["LISTEN"])
        # Verify 提前开始 was clicked with hold_alt=True, and 是的 with hold_alt=False
        self.assertIn((350, 599, True), rt.clicks)
        self.assertIn((755, 453, False), rt.clicks)

    def test_join_existing_challenge_popup_flow(self) -> None:
        frames = [
            {
                "ocr": [
                    _FakeHit("选择街舞音乐", (40, 18, 160, 40)),
                    _FakeHit("简单节奏", (600, 652, 95, 30)),
                    _FakeHit("确认报名", (1050, 646, 120, 36)),
                ],
                "advance_on_click": "确认报名",
            },
            {
                "ocr": [
                    _FakeHit("当前已有人发起节奏挑战", (500, 275, 280, 32)),
                    _FakeHit("确认", (610, 434, 64, 34)),
                ],
                "advance_on_click": "确认",
            },
            {
                "banner": "PLAY",
            },
        ]
        rt = _FakeRuntime(frames)
        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=rt.sleep,
            turn_camera_fn=lambda r, dx, dy: True,
            run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                rounds=3, notes_played=8, avg_bar_sec=1.9, outcome="completed"
            ),
        )
        self.assertTrue(res.succeeded)
        self.assertEqual(res.rounds, 1)
        self.assertIn((642, 451, False), rt.clicks)

    def test_early_start_waits_20_seconds_initial_and_every_20_seconds_retry(self) -> None:
        early_btn_click_times: list[float] = []

        class _BusyRuntime(_FakeRuntime):
            def click(self, x: int, y: int, *, post_delay: float = 0.45, hold_alt: bool = False) -> bool:
                if abs(x - 350) <= 30 and abs(y - 599) <= 30:
                    early_btn_click_times.append(self.now)
                return super().click(x, y, post_delay=post_delay, hold_alt=hold_alt)

        frames = [
            # 0: Queue -> waits 20s before first 提前开始
            {
                "ocr": [
                    *_hud_hits(),
                    _FakeHit("匹配中 1/4...", (110, 20, 120, 32)),
                    _FakeHit("提前开始", (295, 582, 110, 34)),
                ],
                "advance_on_click": "提前开始",
            },
            # 1: Modal 是的
            {
                "ocr": [
                    _FakeHit("确定要提前开始吗？", (540, 290, 200, 34)),
                    _FakeHit("是的", (720, 436, 70, 34)),
                ],
                "advance_on_click": "是的",
            },
            # 2: Stage busy toast! Must wait 20s before second 提前开始 click.
            {
                "ocr": [
                    *_hud_hits(),
                    _FakeHit("匹配中 1/4...", (110, 20, 120, 32)),
                    _FakeHit("舞台活动中，请稍候再报名。", (500, 168, 280, 34)),
                    _FakeHit("提前开始", (295, 582, 110, 34)),
                ],
                "advance_on_click": "提前开始",
            },
            # 3: Modal 是的 on second attempt
            {
                "ocr": [
                    _FakeHit("确定要提前开始吗？", (540, 290, 200, 34)),
                    _FakeHit("是的", (720, 436, 70, 34)),
                ],
                "advance_on_click": "是的",
            },
            # 4: Dance starts!
            {
                "banner": "LISTEN",
            },
        ]
        rt = _BusyRuntime(frames)
        start_t = rt.now
        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=rt.sleep,
            turn_camera_fn=lambda r, dx, dy: True,
            run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                rounds=2, notes_played=6, avg_bar_sec=2.0, outcome="completed"
            ),
        )
        self.assertTrue(res.succeeded)
        self.assertEqual(len(early_btn_click_times), 2)
        self.assertGreaterEqual(early_btn_click_times[0] - start_t, 20.0)
        self.assertGreaterEqual(early_btn_click_times[1] - early_btn_click_times[0], 20.0)

    def test_teammate_early_start_prompt_clicks_accept_with_hold_alt(self) -> None:
        frames = [
            {
                "ocr": [
                    *_hud_hits(),
                    _FakeHit("匹配中 2/4...", (110, 20, 120, 32)),
                    _FakeHit("是否提前开始?", (920, 200, 140, 32)),
                    _FakeHit("提前开始", (295, 582, 110, 34)),
                ],
                "yellow_accept": True,
                "advance_on_click": "__ACCEPT_CIRCLE__",
            },
            {
                "banner": "LISTEN",
            },
        ]
        rt = _FakeRuntime(frames)
        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=rt.sleep,
            turn_camera_fn=lambda r, dx, dy: True,
            run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                rounds=1, notes_played=4, avg_bar_sec=2.0, outcome="completed"
            ),
        )
        self.assertTrue(res.succeeded)
        self.assertIn((1238, 201, True), rt.clicks)

    def test_stacked_interact_scrolls_to_focus_signup(self) -> None:
        frames = [
            # 0: [F] is focused on a player at y=446 while 报名 is at y=515 -> must scroll
            {
                "ocr": [
                    *_hud_hits(),
                    _FakeHit("禾卿", (890, 430, 60, 32)),
                    _FakeHit("报名", (890, 500, 60, 32)),
                ],
                "interact_f_y": 446,
                "advance_on_scroll": True,
            },
            # 1: After scroll, [F] aligns with 报名 at y=446 -> press interact
            {
                "ocr": [*_hud_hits(), _FakeHit("报名", (890, 430, 60, 32))],
                "interact_f_y": 446,
                "advance_on_key": "interact",
            },
            # 2: Dance banner directly stops after signup dialogue/menu shortcut
            {
                "banner": "LISTEN",
            },
        ]
        rt = _FakeRuntime(frames)
        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=rt.sleep,
            turn_camera_fn=lambda r, dx, dy: True,
            run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                rounds=1, notes_played=3, avg_bar_sec=2.0, outcome="completed"
            ),
        )
        self.assertTrue(res.succeeded)
        self.assertGreaterEqual(len(rt.scrolls), 1)
        self.assertIn("interact", rt.keys)

    def test_approach_sign_continuous_walk_zero_ocr_until_interact_f(self) -> None:
        # 4 frames walking toward bunny sign with no [F] yet -> 0 OCR calls during walk,
        # W held down once continuously, then released once [F] 报名 appears.
        walk_ocr_counts: list[int] = []

        class _WalkSpyVision(_FakeEventVision):
            def detect_bunny_sign(self, frame, *, hint=None):
                del hint
                if frame.get("interact_f_y") is None:
                    walk_ocr_counts.append(len(rt.ocr_calls))
                return frame.get("bunny_sign")

        frames = [
            {
                "ocr": [*_hud_hits()],
                "bunny_sign": rev.SignHit(x=660, y=180, score=0.75, scale=0.78),
                "interact_f_y": None,
                "advance_after_captures": 6,
            },
            {
                "ocr": [*_hud_hits(), _FakeHit("报名", (890, 430, 60, 32))],
                "bunny_sign": rev.SignHit(x=545, y=210, score=0.88, scale=1.05),
                "interact_f_y": 446,
                "advance_on_key": "interact",
            },
            {
                "banner": "LISTEN",
            },
        ]
        rt = _FakeRuntime(frames)
        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _WalkSpyVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=rt.sleep,
            turn_camera_fn=lambda r, dx, dy: rt.camera_turns.append((dx, dy)) or True,
            run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                rounds=1, notes_played=2, avg_bar_sec=2.0, outcome="completed"
            ),
        )
        self.assertTrue(res.succeeded)
        self.assertEqual(rt.down_calls, ["forward"])
        self.assertEqual(rt.up_calls, ["forward"])
        self.assertEqual(rt.holds, [])
        # Zero OCR calls occurred across all walking frames before [F] appeared.
        self.assertGreaterEqual(len(walk_ocr_counts), 3)
        self.assertEqual(len(set(walk_ocr_counts)), 1)
        self.assertIn(rev.INTERACT_LIST_ROI, rt.ocr_calls)
        self.assertGreaterEqual(len(rt.camera_turns), 1)

    def test_approach_sign_unidirectional_left_sweep_no_backtracking(self) -> None:
        # 9 frames with no sign (> 0.15s idle grace) -> sweeps strictly left (dx < 0), then sign appears.
        frames = [
            {
                "ocr": [*_hud_hits()],
                "bunny_sign": None,
                "interact_f_y": None,
                "advance_after_captures": 9,
            },
            {
                "ocr": [*_hud_hits(), _FakeHit("报名", (890, 430, 60, 32))],
                "bunny_sign": rev.SignHit(x=540, y=200, score=0.85, scale=0.98),
                "interact_f_y": 446,
                "advance_on_key": "interact",
            },
            {
                "banner": "LISTEN",
            },
        ]
        rt = _FakeRuntime(frames)
        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=rt.sleep,
            turn_camera_fn=lambda r, dx, dy: rt.camera_turns.append((dx, dy)) or True,
            run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                rounds=1, notes_played=2, avg_bar_sec=2.0, outcome="completed"
            ),
        )
        self.assertTrue(res.succeeded)
        self.assertGreaterEqual(len(rt.camera_turns), 2)
        self.assertTrue(all(dx < 0 for dx, _dy in rt.camera_turns))

    def test_approach_sign_ignores_other_player_f_while_walking(self) -> None:
        # Passing another player shows [F] 禾卿 (not 报名): walker keeps W held without stopping or pressing interact.
        frames = [
            {
                "ocr": [*_hud_hits(), _FakeHit("禾卿", (890, 430, 60, 32))],
                "bunny_sign": rev.SignHit(x=540, y=195, score=0.80, scale=0.90),
                "interact_f_y": 446,
                "advance_after_captures": 3,
            },
            {
                "ocr": [*_hud_hits(), _FakeHit("报名", (890, 430, 60, 32))],
                "bunny_sign": rev.SignHit(x=540, y=210, score=0.90, scale=1.05),
                "interact_f_y": 446,
                "advance_on_key": "interact",
            },
            {
                "banner": "LISTEN",
            },
        ]
        rt = _FakeRuntime(frames)
        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=rt.sleep,
            turn_camera_fn=lambda r, dx, dy: rt.camera_turns.append((dx, dy)) or True,
            run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                rounds=1, notes_played=2, avg_bar_sec=2.0, outcome="completed"
            ),
        )
        self.assertTrue(res.succeeded)
        self.assertEqual(rt.down_calls, ["forward"])
        self.assertEqual(rt.keys.count("interact"), 1)

    def test_approach_sign_rides_through_brief_occlusion_without_twitch(self) -> None:
        # Walk with sign visible -> lose sign for 4 captures (~0.16s < 0.65s walking grace) ->
        # regain sign -> reach [F] 报名 without stopping W or snapping left (-260).
        frames = [
            {
                "ocr": [*_hud_hits()],
                "bunny_sign": rev.SignHit(x=545, y=185, score=0.78, scale=0.78),
                "interact_f_y": None,
                "advance_after_captures": 4,
            },
            {
                "ocr": [*_hud_hits()],
                "bunny_sign": None,
                "interact_f_y": None,
                "advance_after_captures": 4,
            },
            {
                "ocr": [*_hud_hits(), _FakeHit("报名", (890, 430, 60, 32))],
                "bunny_sign": rev.SignHit(x=545, y=210, score=0.90, scale=1.05),
                "interact_f_y": 446,
                "advance_on_key": "interact",
            },
            {
                "banner": "LISTEN",
            },
        ]
        rt = _FakeRuntime(frames)
        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=rt.sleep,
            turn_camera_fn=lambda r, dx, dy: rt.camera_turns.append((dx, dy)) or True,
            run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                rounds=1, notes_played=2, avg_bar_sec=2.0, outcome="completed"
            ),
        )
        self.assertTrue(res.succeeded)
        self.assertEqual(rt.down_calls, ["forward"])
        self.assertEqual(rt.up_calls, ["forward"])
        self.assertFalse(any(dx == SWEEP_LEFT_DX for dx, _dy in rt.camera_turns))

    def test_approach_sign_recovers_unexpected_popup_and_circuit_breaks(self) -> None:
        frames = [
            {
                "ocr": [_FakeHit("某玩家个人名片", (500, 300, 140, 32))],
                "bunny_sign": None,
                "interact_f_y": None,
            },
        ]
        rt = _FakeRuntime(frames)
        start_t = rt.now

        def fast_sleep(sec: float) -> None:
            rt.now += max(sec, 2.0)

        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=fast_sleep,
            turn_camera_fn=lambda r, dx, dy: rt.camera_turns.append((dx, dy)) or True,
        )
        self.assertFalse(res.succeeded)
        self.assertEqual(res.stop_reason, "sign_not_found")
        self.assertIn("menu", rt.keys)
        self.assertGreaterEqual(rt.now - start_t, 30.0)
        self.assertLess(rt.now - start_t, 40.0)
        self.assertTrue(any("30 秒" in msg for msg in rt.logs))

    def test_approach_sign_levels_pitch_after_full_sweep(self) -> None:
        frames = [
            {
                "ocr": [*_hud_hits()],
                "bunny_sign": None,
                "interact_f_y": None,
            },
        ]
        rt = _FakeRuntime(frames)

        def step_sleep(sec: float) -> None:
            rt.now += max(sec, 0.25)

        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=step_sleep,
            turn_camera_fn=lambda r, dx, dy: rt.camera_turns.append((dx, dy)) or True,
        )
        self.assertFalse(res.succeeded)
        self.assertEqual(res.stop_reason, "sign_not_found")
        pitch_deltas = [dy for dx, dy in rt.camera_turns if dx == 0 and dy != 0]
        self.assertTrue(pitch_deltas)
        self.assertTrue(all(abs(dy) <= 240 for dy in pitch_deltas))
        down_deltas = [dy for dy in pitch_deltas if dy < 0]
        up_deltas = [dy for dy in pitch_deltas if dy > 0]
        self.assertEqual(sum(down_deltas), -1680)
        self.assertEqual(sum(up_deltas), 480)
        self.assertEqual(sum(pitch_deltas), -1200)
        self.assertEqual(pitch_deltas, down_deltas + up_deltas)

    def test_approach_sign_locked_target_continues_past_30s_and_succeeds(self) -> None:
        frames = [
            {
                "ocr": [*_hud_hits()],
                "bunny_sign": rev.SignHit(x=545, y=195, score=0.80, scale=0.78),
                "interact_f_y": None,
                "advance_after_captures": 18,
            },
            {
                "ocr": [*_hud_hits(), _FakeHit("报名", (890, 430, 60, 32))],
                "bunny_sign": rev.SignHit(x=545, y=210, score=0.90, scale=1.05),
                "interact_f_y": 446,
                "advance_on_key": "interact",
            },
            {
                "ocr": [*_hud_hits(), _FakeHit("匹配中 1/4...", (110, 20, 120, 32))],
                "banner": "LISTEN",
            },
        ]
        rt = _FakeRuntime(frames)
        start_t = rt.now
        interact_time: list[float] = []
        orig_press_key = rt.press_key

        def track_press_key(target: str | int, *, post_delay: float = 0.4, allow_brief_focus: bool = False) -> bool:
            if str(target) == "interact":
                interact_time.append(rt.now)
            return orig_press_key(target, post_delay=post_delay, allow_brief_focus=allow_brief_focus)

        rt.press_key = track_press_key  # type: ignore[method-assign]

        def step_sleep(sec: float) -> None:
            rt.now += max(sec, 2.0)

        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=step_sleep,
            turn_camera_fn=lambda r, dx, dy: rt.camera_turns.append((dx, dy)) or True,
            run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                rounds=1, notes_played=2, avg_bar_sec=2.0, outcome="completed"
            ),
        )
        self.assertTrue(res.succeeded)
        self.assertEqual(res.rounds, 1)
        self.assertEqual(len(interact_time), 1)
        self.assertGreater(interact_time[0] - start_t, 30.0)
        self.assertLess(interact_time[0] - start_t, 60.0)

    def test_approach_sign_global_60s_hard_cap_when_target_stays_locked(self) -> None:
        frames = [
            {
                "ocr": [*_hud_hits()],
                "bunny_sign": rev.SignHit(x=545, y=200, score=0.82, scale=0.98),
                "interact_f_y": None,
            },
        ]
        rt = _FakeRuntime(frames)
        start_t = rt.now

        def step_sleep(sec: float) -> None:
            rt.now += max(sec, 2.0)

        res = run_rhythm_stage_loop(
            rt,  # type: ignore[arg-type]
            _FakeEventVision(),  # type: ignore[arg-type]
            _FakeRhythmVision(),
            max_rounds=1,
            now_fn=lambda: rt.now,
            sleep_fn=step_sleep,
            turn_camera_fn=lambda r, dx, dy: rt.camera_turns.append((dx, dy)) or True,
        )
        self.assertFalse(res.succeeded)
        self.assertEqual(res.stop_reason, "approach_timeout")
        self.assertGreaterEqual(rt.now - start_t, 60.0)
        self.assertLess(rt.now - start_t, 66.0)
        self.assertTrue(any("60 秒" in msg for msg in rt.logs))

    def test_16x10_vertical_scale_accept_point(self) -> None:
        v_16_9 = rev.RhythmStageVision(vertical_scale_fn=lambda: 1.0)
        v_16_10 = rev.RhythmStageVision(vertical_scale_fn=lambda: 0.9)
        self.assertEqual(v_16_9.accept_early_start_point(), (1238, 201))
        self.assertEqual(v_16_10.accept_early_start_point(), (1238, 217))

        import cv2
        import numpy as np

        if hasattr(cv2, "circle") and hasattr(np, "zeros"):
            frame = np.zeros((720, 1280, 3), dtype=np.uint8)
            cv2.circle(frame, (1238, 215), 24, (90, 215, 245), -1)
            # Thin countdown bar below the circle must be ignored in favor of the circle centroid.
            cv2.rectangle(frame, (1185, 258), (1275, 263), (90, 215, 245), -1)
            pt = v_16_10.find_yellow_accept_point(frame)
            self.assertIsNotNone(pt)
            assert pt is not None
            self.assertLessEqual(abs(pt[0] - 1238), 2)
            self.assertLessEqual(abs(pt[1] - 215), 2)
            self.assertTrue(v_16_10.has_yellow_accept_circle(frame))

    def test_16x10_bunny_sign_template_compensates_horizontal_stretch(self) -> None:
        scale_box = [1.0]
        vision = rev.RhythmStageVision(vertical_scale_fn=lambda: scale_box[0])
        if vision._sign_front_tpl is None:
            return
        th, tw = vision._sign_front_tpl.shape[:2]
        scale_box[0] = 0.9
        rebuilt = vision._get_scaled_signs()
        expected_w = round(tw * rev.SIGN_SCALES[0] / 0.9)
        expected_h = round(th * rev.SIGN_SCALES[0])
        self.assertEqual(rebuilt[0][2].shape[:2], (expected_h, expected_w))
        self.assertGreater(expected_w, expected_h)
        if vision._sign_tpl is not None:
            ob_th, ob_tw = vision._sign_tpl.shape[:2]
            ob_expected_w = round(ob_tw * rev.SIGN_SCALES[0])
            ob_expected_h = round(ob_th * rev.SIGN_SCALES[0])
            self.assertEqual(rebuilt[len(rev.SIGN_SCALES)][2].shape[:2], (ob_expected_h, ob_expected_w))

        import cv2
        import numpy as np

        if hasattr(cv2, "resize") and hasattr(np, "zeros"):
            stretched_w = round(tw / 0.9)
            stretched = cv2.resize(vision._sign_front_tpl, (stretched_w, th), interpolation=cv2.INTER_LINEAR)
            frame = np.zeros((720, 1280, 3), dtype=np.uint8)
            frame[180 : 180 + th, 400 : 400 + stretched_w] = stretched
            hit = vision.detect_bunny_sign(frame)
            self.assertIsNotNone(hit)
            assert hit is not None
            self.assertGreaterEqual(hit.score, 0.90)

    def test_song_menu_random_5_songs_and_3_difficulties_without_scrolling(self) -> None:
        combos = [
            (0, 0, (650, 670)),
            (1, 1, (794, 670)),
            (2, 2, (936, 670)),
            (3, 1, (794, 670)),
            (4, 0, (650, 670)),
        ]
        for song_idx, diff_idx, diff_center in combos:
            frames = [
                {
                    "ocr": [
                        _FakeHit("选择街舞音乐", (40, 18, 160, 40)),
                        _FakeHit("简单节奏", (600, 654, 100, 32)),
                        _FakeHit("中等节奏", (744, 654, 100, 32)),
                        _FakeHit("困难节奏", (886, 654, 100, 32)),
                        _FakeHit("确认报名", (1050, 646, 120, 36)),
                    ],
                    "advance_on_click": "确认报名",
                },
                {
                    "banner": "LISTEN",
                },
            ]
            rt = _FakeRuntime(frames)

            def picker(seq, s_idx=song_idx, d_idx=diff_idx):
                items = list(seq)
                if len(items) == len(rev.SONG_SLOT_PTS):
                    return items[s_idx]
                return items[d_idx]

            res = run_rhythm_stage_loop(
                rt,  # type: ignore[arg-type]
                rev.RhythmStageVision(vertical_scale_fn=lambda: 1.0),
                _FakeRhythmVision(),
                max_rounds=1,
                now_fn=lambda: rt.now,
                sleep_fn=rt.sleep,
                turn_camera_fn=lambda r, dx, dy: True,
                run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                    rounds=2, notes_played=6, avg_bar_sec=2.0, outcome="completed"
                ),
                choose_fn=picker,
            )
            self.assertTrue(res.succeeded)
            self.assertEqual(rt.scrolls, [])
            sx, sy = rev.SONG_SLOT_PTS[song_idx]
            self.assertIn((sx, sy, False), rt.clicks)
            self.assertIn((diff_center[0], diff_center[1], False), rt.clicks)
            self.assertIn((1110, 664, False), rt.clicks)

    def test_16x10_song_slot_points_scale_around_center(self) -> None:
        v_16_9 = rev.RhythmStageVision(vertical_scale_fn=lambda: 1.0)
        v_16_10 = rev.RhythmStageVision(vertical_scale_fn=lambda: 0.9)
        for i in range(len(rev.SONG_SLOT_PTS)):
            self.assertEqual(v_16_9.song_slot_point(i), rev.SONG_SLOT_PTS[i])
        self.assertEqual(v_16_10.song_slot_point(2), (281, 360))
        self.assertEqual(v_16_10.song_slot_point(0), (315, 185))
        self.assertEqual(v_16_10.song_slot_point(4), (340, 524))

    def test_song_menu_ocr_first_picks_visible_song_titles_and_ignores_noise(self) -> None:
        titles = [
            ("新曲一号", (200, 134, 120, 28)),      # center (260, 148)
            ("新曲二号", (200, 234, 120, 28)),      # center (260, 248)
            ("新曲三号", (200, 334, 120, 28)),      # center (260, 348)
            ("新曲四号测试", (200, 434, 130, 28)),  # center (265, 448)
            ("新曲五号", (220, 518, 120, 28)),      # center (280, 532)
        ]
        for pick_idx, diff_idx, diff_kw, diff_center in (
            (0, 0, "简单节奏", (650, 670)),
            (3, 1, "中等节奏", (794, 670)),
            (4, 2, "困难节奏", (936, 670)),
        ):
            frames = [
                {
                    "ocr": [
                        _FakeHit("选择街舞音乐", (40, 18, 160, 40)),
                        _FakeHit("J", (165, 137, 18, 22)),        # icon noise (<2 chars) on row 0
                        _FakeHit("跳舞", (360, 436, 40, 26)),     # shorter fragment on row 3
                        *[_FakeHit(name, box) for name, box in titles],
                        _FakeHit("简单节奏", (600, 654, 100, 32)),
                        _FakeHit("中等节奏", (744, 654, 100, 32)),
                        _FakeHit("困难节奏", (886, 654, 100, 32)),
                        _FakeHit("确认报名", (1050, 646, 120, 36)),
                    ],
                    "advance_on_click": "确认报名",
                },
                {
                    "banner": "LISTEN",
                },
            ]
            rt = _FakeRuntime(frames)

            def picker(seq, p_idx=pick_idx, d_idx=diff_idx):
                items = list(seq)
                if len(items) == len(titles):
                    return items[p_idx]
                return items[d_idx]

            res = run_rhythm_stage_loop(
                rt,  # type: ignore[arg-type]
                rev.RhythmStageVision(vertical_scale_fn=lambda: 1.0),
                _FakeRhythmVision(),
                max_rounds=1,
                now_fn=lambda: rt.now,
                sleep_fn=rt.sleep,
                turn_camera_fn=lambda r, dx, dy: True,
                run_dance_fn=lambda *_a, **_kw: SimpleNamespace(
                    rounds=2, notes_played=6, avg_bar_sec=2.0, outcome="completed"
                ),
                choose_fn=picker,
            )
            self.assertTrue(res.succeeded)
            self.assertEqual(rt.scrolls, [])
            expected_box = titles[pick_idx][1]
            expected_center = (
                expected_box[0] + expected_box[2] // 2,
                expected_box[1] + expected_box[3] // 2,
            )
            self.assertIn((expected_center[0], expected_center[1], False), rt.clicks)
            self.assertIn((diff_center[0], diff_center[1], False), rt.clicks)
            self.assertIn((1110, 664, False), rt.clicks)
            expected_name = titles[pick_idx][0]
            self.assertTrue(any(f"「{expected_name}」 · {diff_kw}" in msg for msg in rt.logs))

    def test_task_config_pipeline_i18n_and_template_asset(self) -> None:
        self.assertEqual(rev.parse_max_rounds("unlimited"), 0)
        self.assertEqual(rev.parse_max_rounds("20"), 20)
        self.assertEqual(rev.parse_max_rounds(50), 50)
        self.assertEqual(rev.parse_max_rounds(100), 100)

        tpl_path = ROOT / "resource" / "image" / "rhythm" / "sign_bunny_head.png"
        self.assertTrue(tpl_path.is_file())
        header = tpl_path.read_bytes()[:24]
        self.assertEqual(header[:8], b"\x89PNG\r\n\x1a\n")
        width, height = struct.unpack(">II", header[16:24])
        self.assertEqual((width, height), (76, 76))

        front_tpl_path = ROOT / "resource" / "image" / "rhythm" / "sign_bunny_front.png"
        self.assertTrue(front_tpl_path.is_file())
        front_header = front_tpl_path.read_bytes()[:24]
        self.assertEqual(front_header[:8], b"\x89PNG\r\n\x1a\n")
        f_width, f_height = struct.unpack(">II", front_header[16:24])
        self.assertEqual((f_width, f_height), (80, 80))

        cfg = json.loads((ROOT / "tasks" / "Rhythm.json").read_text(encoding="utf-8-sig"))
        task_names = [t["name"] for t in cfg["task"]]
        self.assertIn("rhythm_stage", task_names)
        opt_cases = {c["name"]: c["pipeline_override"]["MaaPetit_RhythmStage"]["custom_action_param"]["max_rounds"]
                     for c in cfg["option"]["RhythmStage_MaxRounds"]["cases"]}
        self.assertEqual(opt_cases, {"unlimited": 0, "10": 10, "20": 20, "50": 50, "100": 100})

        common = json.loads((ROOT / "resource" / "pipeline" / "common.json").read_text(encoding="utf-8-sig"))
        self.assertEqual(common["MaaPetit_RhythmStage"]["custom_action"], "maapetit.rhythm_stage")

        main_src = (ROOT / "src" / "maapetit" / "agent" / "main.py").read_text(encoding="utf-8")
        self.assertIn("import maapetit.agent.action.rhythm_stage", main_src)

    def test_pause_aware_default_clock_and_walker_focus_recovery(self) -> None:
        self.assertEqual(inspect.signature(run_rhythm_stage_loop).parameters["now_fn"].default, task_time.monotonic)

        down_calls: list[int] = []
        up_calls: list[int] = []
        release_key_calls: list[int] = []

        class _FocusAdapter:
            def __init__(self) -> None:
                self.bindings = {"forward": Binding("key", 0x57)}
                self.held: set[int] = set()

            def _down(self, binding: Binding) -> None:
                down_calls.append(binding.code)
                self.held.add(binding.code)

            def _up(self, binding: Binding) -> None:
                up_calls.append(binding.code)
                self.held.discard(binding.code)

            def release_key(self, key: int) -> None:
                release_key_calls.append(key)
                self.held.discard(key)

            def release(self) -> None:
                self.held.clear()

        adapter = _FocusAdapter()
        rt = SimpleNamespace(_foreground_input=lambda: adapter, hold_key=lambda *a, **kw: True)
        walker = _ContinuousWalker(rt, lambda _sec: None)

        walker.start()
        self.assertEqual(down_calls, [0x57])
        self.assertEqual(adapter.held, {0x57})

        # Simulate ForegroundSession releasing keys on focus loss while walker.walking is True.
        adapter.release()
        self.assertEqual(adapter.held, set())
        self.assertTrue(walker.walking)

        # Returning from focus loss must re-press forward instead of assuming it is still held.
        walker.start()
        self.assertEqual(down_calls, [0x57, 0x57])
        self.assertEqual(adapter.held, {0x57})

        walker.stop()
        self.assertEqual(release_key_calls, [0x57])
        self.assertEqual(up_calls, [])
        self.assertEqual(adapter.held, set())
        self.assertFalse(walker.walking)


if __name__ == "__main__":
    unittest.main()
