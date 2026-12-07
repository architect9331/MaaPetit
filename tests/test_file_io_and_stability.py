"""Offline unit tests for atomic/retry-safe JSON I/O, non-throwing stop cleanup,
cached template loaders, concurrency locks, mouse guard respawn, telemetry, and MCP server.
"""
from __future__ import annotations

from contextlib import contextmanager
import ctypes
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import cv2
import numpy as np

try:
    from tests._support import ROOT, ensure_runtime_stubs
except ImportError:
    from _support import ROOT, ensure_runtime_stubs

ensure_runtime_stubs()

import account_state as acc_mod  # noqa: E402
import file_io  # noqa: E402
import fishing_stats as fs_mod  # noqa: E402
from game_keys import Binding, GameKeys  # noqa: E402
import mouse_guard as mg_mod  # noqa: E402
from navigation import beacon_nav as bn_mod  # noqa: E402
from navigation import controller as ctrl_mod  # noqa: E402
from navigation.models import NavigationError  # noqa: E402
import task_control as tc_mod  # noqa: E402
import telemetry as tm_mod  # noqa: E402
import vision as vis_mod  # noqa: E402


def _load_mcp_server():
    spec = importlib.util.spec_from_file_location("maapetit_mcp_server", ROOT / "ai" / "mcp_server.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _win_perm_error(winerror: int = 32) -> PermissionError:
    err = PermissionError(13, "sharing violation")
    err.winerror = winerror
    return err


class TestFileIoAndPersistence(unittest.TestCase):
    def test_read_json_retries_transient_windows_permission_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "sample.json"
            path.write_text('{"ok": true, "n": 42}', encoding="utf-8")
            real_read_text = Path.read_text
            calls = [0]

            def flaky_read_text(self_path: Path, *args, **kwargs):
                if self_path == path:
                    calls[0] += 1
                    if calls[0] <= 2:
                        raise _win_perm_error(32)
                return real_read_text(self_path, *args, **kwargs)

            with (
                patch.object(file_io.os, "name", "nt"),
                patch.object(file_io.time, "sleep") as sleep_mock,
                patch.object(Path, "read_text", flaky_read_text),
            ):
                data = file_io.read_json(path, default={})
            self.assertEqual(data, {"ok": True, "n": 42})
            self.assertEqual(calls[0], 3)
            self.assertEqual(sleep_mock.call_count, 2)

    def test_read_json_strict_returns_default_only_when_absent_and_raises_on_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing.json"
            self.assertEqual(file_io.read_json_strict(missing, default={"fresh": 1}), {"fresh": 1})
            self.assertEqual(
                file_io.read_json(missing, default={"fresh": 2}, raise_on_error=True),
                {"fresh": 2},
            )

            corrupt = Path(tmp) / "corrupt.json"
            corrupt.write_text("{not valid json", encoding="utf-8")
            self.assertEqual(file_io.read_json(corrupt, default={"fallback": True}), {"fallback": True})
            with self.assertRaises(ValueError):
                file_io.read_json_strict(corrupt, default={})

            locked = Path(tmp) / "locked.json"
            locked.write_text('{"keep": 1}', encoding="utf-8")
            real_read_text = Path.read_text

            def always_locked(self_path: Path, *args, **kwargs):
                if self_path == locked:
                    raise _win_perm_error(5)
                return real_read_text(self_path, *args, **kwargs)

            with (
                patch.object(file_io.os, "name", "nt"),
                patch.object(file_io.time, "sleep"),
                patch.object(Path, "read_text", always_locked),
            ):
                self.assertEqual(file_io.read_json(locked, default={"fallback": 1}), {"fallback": 1})
                with self.assertRaises(PermissionError):
                    file_io.read_json_strict(locked, default=None)

    def test_fishing_stats_never_overwrites_ledger_on_persistent_lock_and_retries_transient_lock(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertTrue(
                fs_mod.upsert_fishing_session(
                    session_id="hist-1",
                    mode="coastal",
                    started_at="2026-12-01T10:00:00+08:00",
                    day_key="2026-12-01",
                    casts=10,
                    catches=8,
                    fish={"青衣鱼": 2, "沙丁鱼": 6},
                    status="completed",
                    root=root,
                )
            )
            ledger_path = fs_mod.stats_path(root)
            original_raw = ledger_path.read_text(encoding="utf-8")

            # Persistent lock must NOT reset ledger to _blank_ledger().
            with patch.object(fs_mod, "read_json_strict", side_effect=_win_perm_error(32)):
                with self.assertRaises(PermissionError):
                    fs_mod.upsert_fishing_session(
                        session_id="new-1",
                        mode="coastal",
                        started_at="2026-12-07T10:00:00+08:00",
                        day_key="2026-12-07",
                        casts=1,
                        catches=1,
                        root=root,
                    )
                self.assertFalse(
                    fs_mod.try_upsert_fishing_session(
                        session_id="new-2",
                        mode="coastal",
                        started_at="2026-12-07T10:05:00+08:00",
                        day_key="2026-12-07",
                        casts=1,
                        catches=1,
                        root=root,
                    )
                )
            self.assertEqual(ledger_path.read_text(encoding="utf-8"), original_raw)

            # Transient lock succeeds via retry and preserves history.
            real_read_text = Path.read_text
            attempts = [0]

            def flaky_read(self_path: Path, *args, **kwargs):
                if self_path == ledger_path:
                    attempts[0] += 1
                    if attempts[0] == 1:
                        raise _win_perm_error(32)
                return real_read_text(self_path, *args, **kwargs)

            with (
                patch.object(file_io.os, "name", "nt"),
                patch.object(file_io.time, "sleep"),
                patch.object(Path, "read_text", flaky_read),
            ):
                ok = fs_mod.upsert_fishing_session(
                    session_id="new-3",
                    mode="spot",
                    started_at="2026-12-07T11:00:00+08:00",
                    day_key="2026-12-07",
                    casts=2,
                    catches=2,
                    fish={"红衫鱼": 2},
                    status="completed",
                    root=root,
                )
            self.assertTrue(ok)
            updated = json.loads(ledger_path.read_text(encoding="utf-8"))
            self.assertIn("2026-12-01", updated["days"])
            self.assertIn("2026-12-07", updated["days"])
            self.assertEqual(updated["totals"]["total_catches"], 10)

    def test_fishing_stats_in_process_thread_lock_serializes_concurrent_upserts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            errors: list[Exception] = []

            def worker(idx: int) -> None:
                try:
                    fs_mod.upsert_fishing_session(
                        session_id=f"thr-{idx}",
                        mode="coastal",
                        started_at=f"2026-12-07T10:00:{idx:02d}+08:00",
                        day_key="2026-12-07",
                        casts=1,
                        catches=1,
                        status="completed",
                        root=root,
                    )
                except Exception as exc:  # pragma: no cover - asserted empty below
                    errors.append(exc)

            threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=10.0)

            self.assertEqual(errors, [])
            doc = json.loads(fs_mod.stats_path(root).read_text(encoding="utf-8"))
            self.assertEqual(doc["totals"]["total_sessions"], 6)
            self.assertEqual(doc["totals"]["total_catches"], 6)

    def test_account_state_retries_transient_lock_and_refuses_silent_wipe(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            state_path = Path(tmp) / "account_state.json"
            saved = {"current_uid": "1001", "accounts": {"1001": {"redeemed_codes": ["ABC"]}}}
            state_path.write_text(json.dumps(saved), encoding="utf-8")

            real_read_text = Path.read_text
            calls = [0]

            def transient_lock(self_path: Path, *args, **kwargs):
                if self_path == state_path:
                    calls[0] += 1
                    if calls[0] == 1:
                        raise _win_perm_error(32)
                return real_read_text(self_path, *args, **kwargs)

            with (
                patch.object(acc_mod, "STATE_PATH", state_path),
                patch.object(file_io.os, "name", "nt"),
                patch.object(file_io.time, "sleep"),
                patch.object(Path, "read_text", transient_lock),
            ):
                loaded = acc_mod.load_account_state()
            self.assertEqual(loaded, saved)
            self.assertEqual(calls[0], 2)

            with (
                patch.object(acc_mod, "STATE_PATH", state_path),
                patch.object(acc_mod, "read_json_strict", side_effect=_win_perm_error(5)),
            ):
                with self.assertRaises(PermissionError):
                    acc_mod.load_account_state()


class TestNavigationCleanupAndReuse(unittest.TestCase):
    def _make_fake_input(self, *, stopped: bool = False) -> ctrl_mod.ForegroundInput:
        fi = ctrl_mod.ForegroundInput.__new__(ctrl_mod.ForegroundInput)
        fi.held = set()
        fi.buttons = set()
        fi._bg_left_held = False
        fi._bg_left_lparam = 0
        fi._bounds_cache = None
        fi.bindings = GameKeys()
        fi.hwnd = 12345
        fi.stopped = lambda: stopped
        fi.ready = lambda: True
        fi.released_keys = []
        fi.released_buttons = []
        fi.check_calls = 0

        def _check():
            fi.check_calls += 1
            if fi.stopped():
                raise NavigationError("已停止导航。")

        def _release_key(code):
            fi.released_keys.append(code)
            fi.held.discard(code)

        def _release_mouse(code):
            fi.released_buttons.append(code)
            fi.buttons.discard(code)

        fi.check = _check
        fi.release_key = _release_key
        fi.release_mouse = _release_mouse
        return fi

    def test_release_binding_works_when_stopped_without_calling_check(self) -> None:
        fi = self._make_fake_input(stopped=True)
        fi.held = {ord("W"), ord("S")}
        fi.buttons = {0, 1}

        fi.release_binding(Binding("key", ord("W")))
        fi.release_binding("backward")
        fi.release_binding(Binding("mouse", 0))
        fi.release_binding("MouseRight")
        fi.release_binding("INVALID_BINDING_XYZ")

        self.assertEqual(fi.check_calls, 0)
        self.assertEqual(fi.released_keys, [ord("W"), ord("S")])
        self.assertEqual(fi.released_buttons, [0, 1])
        self.assertEqual(fi.held, set())
        self.assertEqual(fi.buttons, set())

    def test_hold_cleanup_does_not_mask_stop_error(self) -> None:
        stop_flag = [False]
        fi = self._make_fake_input(stopped=False)
        fi.stopped = lambda: stop_flag[0]
        fi.controller = SimpleNamespace(
            post_key_down=lambda _k: SimpleNamespace(wait=lambda: SimpleNamespace(succeeded=True)),
        )

        def _down(binding):
            fi.held.add(binding.code)

        def _wait(_seconds):
            stop_flag[0] = True
            raise tc_mod.TaskStopped("任务已停止。")

        fi._down = _down
        fi.wait = _wait

        with self.assertRaises(tc_mod.TaskStopped):
            fi.hold("forward", 1.0)
        self.assertEqual(fi.released_keys, [ord("W")])
        self.assertEqual(fi.held, set())

    def test_runtime_hold_key_uses_release_binding_on_stop(self) -> None:
        from daily.runtime import Runtime

        rt = Runtime.__new__(Runtime)
        rt._sync_session_background = lambda: None
        stop_flag = [False]
        fi = self._make_fake_input(stopped=False)
        fi.stopped = lambda: stop_flag[0]

        def _down(binding):
            fi.held.add(binding.code)

        def _wait(_seconds):
            stop_flag[0] = True
            raise tc_mod.TaskStopped("任务已停止。")

        fi._down = _down
        fi.wait = _wait
        rt._foreground_input = lambda: fi

        with self.assertRaises(tc_mod.TaskStopped):
            rt.hold_key("U", 0.5)
        self.assertEqual(fi.check_calls, 0)
        self.assertEqual(fi.released_keys, [ord("U")])
        self.assertEqual(fi.held, set())

    def test_relative_camera_reuses_passed_adapter(self) -> None:
        moves: list[tuple[int, int]] = []
        controller = SimpleNamespace(
            post_relative_move=lambda dx, dy: (
                moves.append((dx, dy)),
                SimpleNamespace(wait=lambda: SimpleNamespace(succeeded=True)),
            )[1]
        )
        adapter = SimpleNamespace(
            foreground=lambda: True,
            check=lambda: None,
            user32=SimpleNamespace(),
        )
        with patch.object(ctrl_mod, "ForegroundInput", side_effect=AssertionError("must reuse adapter")):
            ok = ctrl_mod.relative_camera(controller, 45, -20, adapter=adapter)
        self.assertTrue(ok)
        self.assertEqual(moves, [(45, -20)])

    def test_clickable_screen_bounds_cached_within_operation(self) -> None:
        fi = ctrl_mod.ForegroundInput.__new__(ctrl_mod.ForegroundInput)
        fi._bounds_cache = None
        compute_calls = [0]

        def fake_compute(*, margin_px=2, check_work_area=True):
            compute_calls[0] += 1
            return (100, 100, 1380, 820)

        fi._compute_clickable_screen_bounds = fake_compute
        with fi._cached_clickable_bounds():
            b1 = fi._clickable_screen_bounds(margin_px=2, check_work_area=True)
            b2 = fi._clickable_screen_bounds(margin_px=2, check_work_area=True)
            self.assertTrue(fi._screen_point_clickable(200, 200, margin_px=2, check_work_area=True))
            self.assertEqual(b1, b2)
            self.assertEqual(compute_calls[0], 1)

        # Outside the context manager, cache is cleared so fresh bounds are queried.
        fi._clickable_screen_bounds(margin_px=2, check_work_area=True)
        self.assertEqual(compute_calls[0], 2)

    def test_beacon_nav_deduplicates_hud_ocr_and_shoreline_metrics(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        ocr_calls: list[tuple[int, int, int, int]] = []

        class _FakeRuntime:
            def ocr(self, *, roi, frame=None):
                del frame
                ocr_calls.append(tuple(roi))
                if tuple(roi) == (15, 130, 280, 130):
                    return [
                        SimpleNamespace(text="正在寻找", box=(20, 140, 80, 24)),
                        SimpleNamespace(text="艾莎莎尼", box=(100, 140, 80, 24)),
                    ]
                return []

            def find_text(self, *_a, **_kw):
                return None

        self.assertTrue(bn_mod._is_already_tracking_on_hud(_FakeRuntime(), frame, "艾莎莎尼"))
        self.assertEqual(ocr_calls, [(15, 130, 280, 130)])

        with patch.object(bn_mod, "_shoreline_water_metrics", side_effect=AssertionError("must reuse shoreline")):
            bias = bn_mod._water_side_bias(frame, shoreline=(0.25, 0.02, 0.14))
        self.assertEqual(bias, 1)

        with patch.object(bn_mod, "_sky_band_ratios", side_effect=AssertionError("must reuse sky_ratios")):
            dy = bn_mod._compute_pitch_dy(frame, 250, 0.0, 1, sky_ratios=(0.6, 0.55))
        self.assertGreater(dy, 0)


class TestVisionTemplateCacheAndExplorationFixes(unittest.TestCase):
    def test_load_template_bgr_and_gray_cache_readonly_and_missing(self) -> None:
        vis_mod.clear_template_cache()
        with tempfile.TemporaryDirectory() as tmp:
            img_path = Path(tmp) / "tpl.png"
            sample = np.full((16, 20, 3), (12, 34, 56), dtype=np.uint8)
            ok, encoded = cv2.imencode(".png", sample)
            self.assertTrue(ok)
            img_path.write_bytes(encoded.tobytes())

            missing = Path(tmp) / "nope.png"
            self.assertIsNone(vis_mod.load_template_bgr(missing))
            self.assertIsNone(vis_mod.load_template_gray(missing))

            bgr1 = vis_mod.load_template_bgr(img_path)
            bgr2 = vis_mod.load_template_bgr(str(img_path.parent / "." / img_path.name))
            self.assertIsNotNone(bgr1)
            self.assertIs(bgr1, bgr2)
            assert bgr1 is not None
            self.assertFalse(bgr1.flags.writeable)
            self.assertTrue(bgr1.flags.c_contiguous)
            self.assertEqual(bgr1.shape, (16, 20, 3))

            gray1 = vis_mod.load_template_gray(img_path)
            gray2 = vis_mod.load_template_gray(str(img_path))
            self.assertIsNotNone(gray1)
            self.assertIs(gray1, gray2)
            assert gray1 is not None
            self.assertFalse(gray1.flags.writeable)
            self.assertEqual(gray1.shape, (16, 20))

            # Read-only cached templates must work directly with cv2.matchTemplate.
            haystack = np.full((32, 32, 3), (12, 34, 56), dtype=np.uint8)
            res = cv2.matchTemplate(haystack, bgr1, cv2.TM_CCOEFF_NORMED)
            self.assertEqual(res.shape, (17, 13))

            vis_mod.clear_template_cache()
            bgr3 = vis_mod.load_template_bgr(img_path)
            self.assertIsNot(bgr1, bgr3)

    def test_exploration_click_restore_cursor_binds_getcursorpos_and_enters_dpi_ctx(self) -> None:
        from daily.exploration import Exploration
        from game_view import REFERENCE_VIEWPORT

        exp = Exploration.__new__(Exploration)
        exp._input_viewport = lambda: REFERENCE_VIEWPORT
        clicks: list[tuple[int, int]] = []
        exp.controller = SimpleNamespace(
            post_click=lambda x, y: (
                clicks.append((x, y)),
                SimpleNamespace(wait=lambda: SimpleNamespace(succeeded=True)),
            )[1]
        )

        dpi_entries = [0]
        restored: list[tuple[int, int]] = []

        class _FakeFn:
            def __init__(self, fn):
                self._fn = fn
                self.argtypes = None
                self.restype = None

            def __call__(self, *args):
                return self._fn(*args)

        def _get_cursor(pt_ptr):
            pt = pt_ptr._obj
            pt.x = 777
            pt.y = 333
            return 1

        def _set_cursor(x, y):
            restored.append((x, y))
            return 1

        fake_get = _FakeFn(_get_cursor)
        fake_set = _FakeFn(_set_cursor)

        @contextmanager
        def _dpi_ctx():
            dpi_entries[0] += 1
            yield

        adapter = SimpleNamespace(
            user32=SimpleNamespace(GetCursorPos=fake_get, SetCursorPos=fake_set),
            _per_monitor_dpi=_dpi_ctx,
        )

        ok = exp._click_point_restore_cursor(adapter, (590, 660), True)
        self.assertTrue(ok)
        self.assertEqual(clicks, [(590, 660)])
        self.assertEqual(restored, [(777, 333)])
        self.assertEqual(dpi_entries[0], 2)
        self.assertIsNotNone(fake_get.argtypes)
        self.assertIs(fake_get.restype, ctypes.wintypes.BOOL)

    def test_claim_tasks_deduplication_and_single_header_ocr(self) -> None:
        import action.claim_tasks as ct_mod
        import claim_assist as ca_mod

        # Dead helpers & unused ROI constants removed; shared helpers delegated to claim_assist.
        self.assertFalse(hasattr(ct_mod, "_is_encyclopedia_top_tab_selected"))
        self.assertFalse(hasattr(ct_mod, "_find_gift_badges_roi"))
        self.assertFalse(hasattr(ct_mod, "HUD_PHONE_BTN_PT"))
        self.assertFalse(hasattr(ct_mod, "BAZAAR_HEADER_ROI"))
        self.assertIs(ct_mod._has_reward_popup, ca_mod.has_reward_popup)
        self.assertIs(ct_mod._has_orange_jump_btn, ca_mod.has_orange_jump_btn)
        self.assertIs(ct_mod._frame_changed, ca_mod.frame_changed)
        self.assertIs(ct_mod._encyclopedia_main_target, ca_mod.encyclopedia_main_target)
        self.assertIs(ct_mod._is_encyclopedia_bar_expanded, ca_mod.is_encyclopedia_bar_expanded)
        self.assertIs(ct_mod._dismiss_encyclopedia_reward, ca_mod.dismiss_encyclopedia_reward)
        self.assertIs(ct_mod._is_encyclopedia_main_header, ca_mod.is_encyclopedia_main_header)

        # Single-pass ENCYCLOPEDIA_HEADER_ROI OCR distinguishes 万象收藏值 without double OCR.
        header_ocr_calls: list[tuple[int, int, int, int]] = []
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        stage = ["value"]

        class _FakeRuntime:
            stopped = False

            def log(self, *_a, **_kw):
                pass

            def capture(self):
                return frame

            def find_text(self, patterns, *, roi=None, frame=None, exact=False):
                del frame, exact
                if tuple(roi) == ct_mod.ENCYCLOPEDIA_HEADER_ROI:
                    header_ocr_calls.append(tuple(roi))
                    text = "万象收藏值" if stage[0] == "value" else "万象收藏"
                    pats = (patterns,) if isinstance(patterns, str) else patterns
                    if any(p in text for p in pats):
                        return SimpleNamespace(text=text, box=(40, 20, 120, 30))
                return None

        fake_rt = _FakeRuntime()

        def _fake_claim_value(_rt, _tpl):
            stage[0] = "main"
            return 1

        action = ct_mod.ClaimEncyclopediaAction()
        with (
            patch.object(ct_mod, "Runtime", return_value=fake_rt),
            patch.object(ct_mod, "_load_bgr", return_value=None),
            patch.object(action, "_claim_collection_value_page", side_effect=_fake_claim_value),
            patch.object(ct_mod, "claim_encyclopedia_main_page", return_value=0),
            patch.object(ct_mod, "_finish_phone_subpage", return_value=True),
        ):
            self.assertTrue(
                action.run(
                    context=SimpleNamespace(tasker=None),
                    argv=SimpleNamespace(
                        node_name="TestEncyclopedia",
                        custom_action_param="{}",
                        task_detail=SimpleNamespace(task_id=1),
                    ),
                )
            )
        # First call detects 万象收藏值 in 1 OCR (not 2); second call re-checks header after returning to main.
        self.assertEqual(len(header_ocr_calls), 2)


class TestConcurrencyLifecycleAndMcp(unittest.TestCase):
    def test_task_control_sessions_lock_handles_concurrent_sessions(self) -> None:
        errors: list[Exception] = []

        def worker(idx: int) -> None:
            try:
                tasker = SimpleNamespace(_handle=idx + 1000, stopping=False, controller=object())
                ctx = SimpleNamespace(tasker=tasker)
                with tc_mod.task_session(ctx, idx) as session:
                    self.assertIsNotNone(session)
                    with tc_mod.task_session(ctx, idx) as nested:
                        self.assertIs(nested, session)
            except Exception as exc:  # pragma: no cover
                errors.append(exc)

        with tc_mod._SESSIONS_LOCK:
            tc_mod._SESSIONS.clear()
            tc_mod._RUNNING.clear()

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(20)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10.0)

        self.assertEqual(errors, [])
        with tc_mod._SESSIONS_LOCK:
            self.assertEqual(len(tc_mod._RUNNING), 0)
            self.assertLessEqual(len(tc_mod._SESSIONS), 16)

    def test_mouse_guard_close_resets_initialized_and_waits_after_terminate(self) -> None:
        guard = mg_mod._NativeMouseGuard()

        # Case 1: Exited helper cleaned up in _ensure_connected -> close resets _initialized -> respawn runs.
        exited_proc = SimpleNamespace(poll=lambda: 1, wait=lambda timeout=None: 1, terminate=lambda: None)
        guard._connected = True
        guard._initialized = True
        guard._proc = exited_proc
        spawn_calls = [0]

        def fake_spawn(_k32):
            spawn_calls[0] += 1
            return False

        with (
            patch.object(mg_mod, "_apis", return_value=(None, None)),
            patch.dict(os.environ, {"MAAPETIT_MOUSE_GUARD_CHANNEL": ""}, clear=False),
            patch.object(guard, "_spawn_standalone", side_effect=fake_spawn),
        ):
            self.assertFalse(guard._ensure_connected())
        self.assertEqual(spawn_calls[0], 1)

        # Case 2: Stuck helper in close() gets terminate() followed by wait(timeout=2.0).
        events: list[tuple] = []

        class _StuckProc:
            def poll(self):
                return None

            def wait(self, timeout=None):
                events.append(("wait", timeout))
                if timeout == 0.3:
                    raise subprocess.TimeoutExpired("MaaPetit.exe", timeout)
                return 0

            def terminate(self):
                events.append(("terminate",))

        guard._connected = True
        guard._initialized = True
        guard._owns_channel = False
        guard._proc = _StuckProc()
        with patch.object(mg_mod, "_apis", return_value=(None, None)):
            guard.close()
        self.assertFalse(guard._initialized)
        self.assertFalse(guard._connected)
        self.assertIsNone(guard._proc)
        self.assertEqual(events, [("wait", 0.3), ("terminate",), ("wait", 2.0)])

    def test_telemetry_env_profile_only_marks_sent_on_success_and_uses_atomic_write(self) -> None:
        env = {
            "PI_MAAPETIT_COASTAL_SAMPLES": "1",
            "PI_MAAPETIT_DEV_MODE": "0",
            "PI_MAAPETIT_COASTAL_UPLOAD_URL": "https://diagnostics.maanikki.cn/maapetit-diagnostics/coastal-samples/upload",
            "PI_MAAPETIT_APP_VERSION": "0.1.99",
        }
        with tempfile.TemporaryDirectory() as td:
            qpath = Path(td) / "telemetry_quota.json"
            with (
                patch.dict(os.environ, env, clear=False),
                patch.object(tm_mod, "_ENV_SENT_DAY", None),
                patch.object(tm_mod, "_ENV_SENT_VERSION", None),
                patch.object(tm_mod, "collect_environment_metadata", return_value={"hdr": False}),
                patch.object(tm_mod, "emit_event", return_value=False) as emit_mock,
            ):
                self.assertFalse(tm_mod.emit_env_profile_once(quota_path=qpath))
                self.assertIsNone(tm_mod._ENV_SENT_DAY)
                self.assertIsNone(tm_mod._ENV_SENT_VERSION)
                # Retry must still attempt emit_event since the first attempt failed.
                self.assertFalse(tm_mod.emit_env_profile_once(quota_path=qpath))
                self.assertEqual(emit_mock.call_count, 2)

            with patch.object(tm_mod, "write_json", wraps=file_io.write_json) as wj_mock:
                cid = tm_mod._reserve_telemetry_slot(path=qpath, version="0.1.99")
                self.assertIsNotNone(cid)
                self.assertEqual(wj_mock.call_count, 1)

    def test_mcp_server_fixes(self) -> None:
        mcp = _load_mcp_server()
        # 1. Stale Nikki groups removed.
        self.assertEqual(mcp.HIDDEN_GROUPS, {"developer"})

        # 2. get_setup_status calls running() exactly once.
        running_calls = [0]

        def fake_running():
            running_calls[0] += 1
            return False

        with (
            patch.object(mcp, "running", side_effect=fake_running),
            patch.object(mcp, "load_config", return_value={"instances": []}),
            patch.object(mcp, "ALLOW_WRITE", True),
        ):
            status = mcp.get_setup_status({})
        self.assertEqual(running_calls[0], 1)
        self.assertFalse(status["app_running"])
        self.assertTrue(status["can_write"])

        # 3. set_task_option enforces visible(definition).
        fake_cfg = {"instances": [{"name": "默认", "tasks": [{"taskName": "secret_dev", "optionValues": {}}]}]}
        fake_iface = {
            "tasks": [{"name": "secret_dev", "group": ["developer"], "option": ["OptA"]}],
            "pretasks": [],
            "options": {"OptA": {"type": "switch"}},
            "global_options": ["GameKey_Skip"],
        }
        with (
            patch.object(mcp, "writable_config", return_value=fake_cfg),
            patch.object(mcp, "load_interface", return_value=fake_iface),
        ):
            with self.assertRaises(mcp.ToolError):
                mcp.set_task_option({"page": "默认", "task": "secret_dev", "option": "OptA", "value": True})

        # 4. set_game_keys raises ToolError (not KeyError) if neither value nor values is provided.
        with (
            patch.object(mcp, "writable_config", return_value=fake_cfg),
            patch.object(mcp, "load_interface", return_value=fake_iface),
        ):
            with self.assertRaises(mcp.ToolError):
                mcp.set_game_keys({"option": "GameKey_Skip"})


if __name__ == "__main__":
    unittest.main()
