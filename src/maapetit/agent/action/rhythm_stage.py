"""Standalone Alai Stage Rhythm Challenge loop task for Petit Planet."""
from __future__ import annotations

from collections.abc import Callable, Sequence
import random
import time as wall_time
from typing import Any

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.navigation.controller import relative_camera
from maapetit.agent.registration import agent_action
from maapetit.agent.rhythm_stage_vision import (
    BAZAAR_HUD_KEYWORDS,
    BAZAAR_HUD_ROI,
    CENTER_MODAL_ROI,
    CONFIRM_SIGNUP_FALLBACK_PT,
    CONFIRM_SIGNUP_KEYWORD,
    CONFIRM_SIGNUP_ROI,
    DIALOGUE_BUBBLE_ROI,
    DIALOGUE_CHOICE_ROI,
    DIALOGUE_JOIN_KEYWORD,
    DIALOGUE_SIGN_KEYWORDS,
    DIFFICULTY_CHOICES,
    DIFFICULTY_ROI,
    INTERACT_LIST_ROI,
    INTERACT_SIGNUP_KEYWORD,
    JOIN_CONFIRM_FALLBACK_PT,
    JOIN_CONFIRM_KEYWORD,
    JOIN_CONFIRM_ROI,
    JOIN_EXISTING_KEYWORDS,
    MODAL_YES_FALLBACK_PT,
    MODAL_YES_KEYWORD,
    MODAL_YES_ROI,
    OTHER_EARLY_START_ACCEPT_PT,
    OTHER_EARLY_START_KEYWORDS,
    OTHER_EARLY_START_ROI,
    QUEUE_BADGE_KEYWORD,
    QUEUE_BADGE_ROI,
    QUEUE_EARLY_START_KEYWORD,
    QUEUE_EARLY_START_ROI,
    QUEUE_PANEL_HEADER_KEYWORD,
    QUEUE_PANEL_HEADER_ROI,
    SAFE_CONTINUE_PT,
    SETTLEMENT_KEYWORDS,
    SETTLEMENT_ROI,
    SIGN_TARGET_X,
    SONG_LIST_ROI,
    SONG_MENU_TITLE_KEYWORD,
    SONG_MENU_TITLE_ROI,
    SONG_SLOT_PTS,
    STAGE_BUSY_KEYWORDS,
    STAGE_BUSY_TOAST_ROI,
    STAGE_INTRO_KEYWORDS,
    STAGE_INTRO_ROI,
    RhythmStageResult,
    RhythmStageVision,
    parse_max_rounds,
)
from maapetit.agent.task_control import task_time

STAGE_BUSY_WAIT_SEC = 20.0
EARLY_START_INITIAL_DELAY_SEC = 20.0
EARLY_START_RETRY_SEC = 20.0
INTERACT_F_ALIGN_TOLERANCE_PX = 28
APPROACH_STALL_MOTION_MAX = 2.2
SIGN_LOST_GRACE_WALKING_SEC = 0.65
SIGN_LOST_GRACE_IDLE_SEC = 0.15
STEER_DEADZONE_PX = 55
STEER_GAIN = 0.26
STEER_MAX_DX = 140
STEER_STOP_ERR_PX = 380
SWEEP_LEFT_DX = -150
SWEEP_FULL_CIRCLE_STEPS = 24
APPROACH_UNSEEN_TIMEOUT_SEC = 30.0
APPROACH_GLOBAL_TIMEOUT_SEC = 60.0
APPROACH_SIGN_TIMEOUT_SEC = APPROACH_UNSEEN_TIMEOUT_SEC
SWEEP_PITCH_STEP_DY = 240
SWEEP_PITCH_RESET_DOWN_TOTAL_DY = 1680
SWEEP_PITCH_RAISE_BACK_TOTAL_DY = 480
MAX_CONSECUTIVE_APPROACH_FAILURES = 1
_EXIT_DIALOG_KEYWORDS = ("退出游戏", "返回登录", "确定退出", "离开游戏")
_EXIT_CANCEL_KEYWORDS = ("取消", "继续游戏", "返回")


def _sleep_stoppable(
    runtime: Runtime,
    seconds: float,
    sleep_fn: Callable[[float], None],
) -> bool:
    """Sleep in short slices so stop requests take effect immediately."""
    remaining = max(0.0, float(seconds))
    while remaining > 0.0:
        if runtime.stopped:
            return False
        step = min(0.05, remaining)
        sleep_fn(step)
        remaining -= step
    return not runtime.stopped


def _default_turn_camera(runtime: Runtime, dx: int, dy: int) -> bool:
    return bool(relative_camera(runtime.controller, int(dx), int(dy), humanize=False))


def _default_run_dance(
    runtime: Runtime,
    rhythm_vision: Any,
    *,
    initial_phase: str,
    initial_frame: Any,
    initial_ts: float,
) -> Any:
    del initial_ts
    from maapetit.agent.rhythm_vision import run_rhythm_session

    adapter = runtime._foreground_input()
    return run_rhythm_session(
        adapter,
        runtime.controller,
        rhythm_vision,
        capture_frame=runtime.capture,
        sleep_fn=lambda sec: _sleep_stoppable(runtime, sec, task_time.sleep),
        is_stopped=lambda: runtime.stopped,
        now_fn=wall_time.monotonic,
        initial_phase=initial_phase,
        initial_frame=initial_frame,
        initial_ts=wall_time.monotonic(),
        log_fn=lambda msg: runtime.log(msg, detail=True),
    )


def _is_bazaar_stage_hud(runtime: Runtime, frame: Any) -> bool:
    return runtime.find_text(BAZAAR_HUD_KEYWORDS, roi=BAZAAR_HUD_ROI, frame=frame) is not None


def _has_queue_ui(runtime: Runtime, frame: Any) -> bool:
    if runtime.find_text(QUEUE_BADGE_KEYWORD, roi=QUEUE_BADGE_ROI, frame=frame) is not None:
        return True
    return runtime.find_text(QUEUE_PANEL_HEADER_KEYWORD, roi=QUEUE_PANEL_HEADER_ROI, frame=frame) is not None


def _has_song_menu(runtime: Runtime, frame: Any) -> bool:
    return runtime.find_text(SONG_MENU_TITLE_KEYWORD, roi=SONG_MENU_TITLE_ROI, frame=frame) is not None


def _has_signup_dialogue(runtime: Runtime, frame: Any) -> bool:
    if runtime.find_text(DIALOGUE_JOIN_KEYWORD, roi=DIALOGUE_CHOICE_ROI, frame=frame) is not None:
        return True
    return runtime.find_text(DIALOGUE_SIGN_KEYWORDS, roi=DIALOGUE_BUBBLE_ROI, frame=frame) is not None


def _has_settlement(runtime: Runtime, frame: Any) -> bool:
    return runtime.find_text(SETTLEMENT_KEYWORDS, roi=SETTLEMENT_ROI, frame=frame) is not None


def _click_ocr_or_fallback(
    runtime: Runtime,
    keyword: str,
    roi: tuple[int, int, int, int],
    fallback_pt: tuple[int, int],
    *,
    frame: Any = None,
    hold_alt: bool = False,
    post_delay: float = 0.45,
) -> bool:
    hit = runtime.find_text(keyword, roi=roi, frame=frame)
    pt = hit.center if hit is not None else fallback_pt
    return bool(runtime.click(pt[0], pt[1], post_delay=post_delay, hold_alt=hold_alt))


def _confirm_early_start_modal(
    runtime: Runtime,
    event_vision: RhythmStageVision,
    rhythm_vision: Any,
    *,
    now_fn: Callable[[], float],
    sleep_fn: Callable[[float], None],
    stage_busy_wait_sec: float,
    early_start_retry_sec: float,
) -> tuple[str, float, tuple[str, Any, float] | None]:
    """Click `是的` on `确定要提前开始吗？` and check for stage-busy toast or immediate dance start."""
    frame = runtime.capture()
    modal_hit = runtime.find_text(("确定要提前开始", "提前开始"), roi=CENTER_MODAL_ROI, frame=frame)
    if modal_hit is not None or runtime.find_text(MODAL_YES_KEYWORD, roi=MODAL_YES_ROI, frame=frame) is not None:
        _click_ocr_or_fallback(
            runtime,
            MODAL_YES_KEYWORD,
            MODAL_YES_ROI,
            MODAL_YES_FALLBACK_PT,
            frame=frame,
            hold_alt=False,
            post_delay=0.50,
        )

    watch_deadline = now_fn() + 2.5
    while not runtime.stopped and now_fn() < watch_deadline:
        check_frame = runtime.capture()
        check_ts = now_fn()
        b_hit = rhythm_vision.detect_banner(check_frame)
        if b_hit is not None:
            return ("dancing", 0.0, (b_hit.phase, check_frame, check_ts))
        if runtime.find_text(STAGE_BUSY_KEYWORDS, roi=STAGE_BUSY_TOAST_ROI, frame=check_frame) is not None:
            runtime.log(
                f"检测到「舞台活动中，请稍候再报名。」，等待 {int(stage_busy_wait_sec)} 秒后再次尝试提前开始。"
            )
            return ("busy", check_ts + stage_busy_wait_sec, None)
        if runtime.find_text(STAGE_INTRO_KEYWORDS, roi=STAGE_INTRO_ROI, frame=check_frame) is not None:
            return ("intro", check_ts + 25.0, None)
        if not _sleep_stoppable(runtime, 0.25, sleep_fn):
            return ("stopped", 0.0, None)

    return ("retry", now_fn() + early_start_retry_sec, None)


def _interact_with_signup_prompt(
    runtime: Runtime,
    event_vision: RhythmStageVision,
    frame: Any,
    *,
    sleep_fn: Callable[[float], None],
) -> str:
    """Focus `报名` in the `[F]` interact list and open the signup dialogue."""
    for _ in range(4):
        if runtime.stopped:
            return "stopped"
        signup_hit = runtime.find_text(INTERACT_SIGNUP_KEYWORD, roi=INTERACT_LIST_ROI, frame=frame)
        if signup_hit is None:
            return "missing"
        f_y = event_vision.detect_interact_f_y(frame)
        if f_y is not None and abs(f_y - signup_hit.center[1]) > INTERACT_F_ALIGN_TOLERANCE_PX:
            runtime.scroll(640, 360, dy=-120, steps=1, post_delay=0.25)
            frame = runtime.capture()
            continue
        break

    runtime.press_key("interact", post_delay=0.55)
    for _ in range(3):
        if runtime.stopped:
            return "stopped"
        after = runtime.capture()
        if _has_song_menu(runtime, after):
            return "song_menu"
        if _has_signup_dialogue(runtime, after):
            return "dialogue"
        if _has_queue_ui(runtime, after):
            return "queue"
        if not _sleep_stoppable(runtime, 0.25, sleep_fn):
            return "stopped"

    # Guard against accidentally opening a nearby player's profile card.
    check_after = runtime.capture()
    if not _is_bazaar_stage_hud(runtime, check_after) and not _has_signup_dialogue(runtime, check_after):
        runtime.press_key("menu", post_delay=0.45)
    return "retry"


class _ContinuousWalker:
    """Hold `forward` continuously like `coastal_fishing.py` while steering the camera."""

    def __init__(
        self,
        runtime: Runtime,
        sleep_fn: Callable[[float], None],
    ):
        self.runtime = runtime
        self._sleep_fn = sleep_fn
        self.walking = False
        self._adapter = None
        self._fwd_binding = None
        fg_getter = getattr(runtime, "_foreground_input", None)
        if callable(fg_getter):
            try:
                adapter = fg_getter()
                bindings = getattr(adapter, "bindings", None)
                if bindings is not None and hasattr(adapter, "_down") and hasattr(adapter, "_up"):
                    self._adapter = adapter
                    self._fwd_binding = bindings.get("forward")
            except Exception:
                self._adapter = None
                self._fwd_binding = None

    def _is_forward_held(self) -> bool:
        if self._adapter is None or self._fwd_binding is None:
            return self.walking
        kind = getattr(self._fwd_binding, "kind", None)
        code = getattr(self._fwd_binding, "code", None)
        if kind == "key":
            held = getattr(self._adapter, "held", None)
            if isinstance(held, set):
                return code in held
        elif kind == "mouse":
            buttons = getattr(self._adapter, "buttons", None)
            if isinstance(buttons, set):
                return code in buttons
        return self.walking

    def start(self) -> None:
        if self._adapter is not None and self._fwd_binding is not None:
            if not self._is_forward_held():
                self._adapter._down(self._fwd_binding)
            self.walking = True
        else:
            self.walking = True
            self.runtime.hold_key("forward", 0.35)

    def stop(self) -> None:
        if not self.walking and not self._is_forward_held():
            return
        self.walking = False
        if self._adapter is not None and self._fwd_binding is not None:
            kind = getattr(self._fwd_binding, "kind", None)
            code = getattr(self._fwd_binding, "code", None)
            release_key = getattr(self._adapter, "release_key", None)
            try:
                if kind == "key" and code is not None and callable(release_key):
                    release_key(code)
                else:
                    self._adapter._up(self._fwd_binding)
            except Exception:
                self._adapter.release()

    def release(self) -> None:
        self.walking = False
        if self._adapter is not None:
            try:
                self._adapter.release()
            except Exception:
                pass

    def tap_jump(self) -> None:
        self.runtime.press_key("jump", post_delay=0.05)

    def sidestep(self, direction: str, seconds: float) -> None:
        self.stop()
        self.runtime.hold_key(direction, seconds)


def _is_banner_active(rhythm_vision: Any, frame: Any) -> bool:
    fast_fn = getattr(rhythm_vision, "detect_banner_fast", None)
    if callable(fast_fn) and fast_fn(frame) is None:
        return False
    return rhythm_vision.detect_banner(frame) is not None


def _recover_unexpected_ui(runtime: Runtime, frame: Any) -> bool:
    """Close accidental public-area overlays/popups while guarding against the exit dialog."""
    if (
        _is_bazaar_stage_hud(runtime, frame)
        or _has_song_menu(runtime, frame)
        or _has_signup_dialogue(runtime, frame)
        or _has_queue_ui(runtime, frame)
        or _has_settlement(runtime, frame)
    ):
        return False

    ui = getattr(runtime, "ui", None)
    dismiss_fn = getattr(ui, "dismiss_popups", None)
    if callable(dismiss_fn):
        dismiss_fn(max_attempts=2, allow_claim=False)
        check = runtime.capture()
        if _is_bazaar_stage_hud(runtime, check):
            return True

    runtime.press_key("menu", post_delay=0.45)
    after = runtime.capture()
    if runtime.find_text(_EXIT_DIALOG_KEYWORDS, roi=CENTER_MODAL_ROI, frame=after) is not None:
        cancel_hit = runtime.find_text(_EXIT_CANCEL_KEYWORDS, roi=CENTER_MODAL_ROI, frame=after)
        if cancel_hit is not None:
            runtime.click(cancel_hit.center[0], cancel_hit.center[1], post_delay=0.45, hold_alt=False)
        else:
            runtime.press_key("menu", post_delay=0.45)
    return True


def _approach_sign(
    runtime: Runtime,
    event_vision: RhythmStageVision,
    rhythm_vision: Any,
    *,
    now_fn: Callable[[], float],
    sleep_fn: Callable[[float], None],
    turn_camera_fn: Callable[[Runtime, int, int], bool],
) -> tuple[str, Any]:
    """Locate the left-side registration stand via fast visual servoing and approach `[F] 报名`."""
    initial = runtime.capture()
    if _is_banner_active(rhythm_vision, initial):
        return ("dancing", initial)
    if _has_song_menu(runtime, initial):
        return ("song_menu", initial)
    if _has_signup_dialogue(runtime, initial):
        return ("dialogue", initial)
    if _has_queue_ui(runtime, initial):
        return ("queue", initial)
    if event_vision.detect_interact_f_y(initial) is not None:
        if runtime.find_text(INTERACT_SIGNUP_KEYWORD, roi=INTERACT_LIST_ROI, frame=initial) is not None:
            outcome = _interact_with_signup_prompt(runtime, event_vision, initial, sleep_fn=sleep_fn)
            if outcome in ("song_menu", "dialogue", "queue", "stopped"):
                return (outcome, None)
    elif not _is_bazaar_stage_hud(runtime, initial):
        _recover_unexpected_ui(runtime, initial)

    walker = _ContinuousWalker(runtime, sleep_fn)
    last_sign_hit = None
    lost_since: float | None = None
    sweep_steps = 0
    pitch_reset_done = False
    prev_motion_frame: Any = None
    last_motion_at = now_fn()
    stall_count = 0
    close_since: float | None = None
    start_time = now_fn()
    global_deadline = start_time + APPROACH_GLOBAL_TIMEOUT_SEC
    last_seen_at = start_time
    timeout_reason = "timeout_unseen"

    try:
        while not runtime.stopped:
            now = now_fn()
            if now >= global_deadline:
                timeout_reason = "timeout_global"
                break
            if (now - last_seen_at) >= APPROACH_UNSEEN_TIMEOUT_SEC:
                timeout_reason = "timeout_unseen"
                break
            frame = runtime.capture()
            now = now_fn()

            if _is_banner_active(rhythm_vision, frame):
                walker.release()
                return ("dancing", frame)

            # Gate OCR strictly behind <2ms `[F]` template match so walking/sweeping runs zero OCR.
            if event_vision.detect_interact_f_y(frame) is not None:
                if runtime.find_text(INTERACT_SIGNUP_KEYWORD, roi=INTERACT_LIST_ROI, frame=frame) is not None:
                    last_seen_at = now
                    walker.stop()
                    outcome = _interact_with_signup_prompt(runtime, event_vision, frame, sleep_fn=sleep_fn)
                    if outcome in ("song_menu", "dialogue", "queue", "stopped"):
                        return (outcome, None)
                    prev_motion_frame = None
                    stall_count = 0
                    close_since = None
                    lost_since = None
                    continue

            sign_hit = event_vision.detect_bunny_sign(frame, hint=last_sign_hit)
            if sign_hit is not None:
                last_seen_at = now
                lost_since = None
                sweep_steps = 0
                last_sign_hit = sign_hit
                err_x = sign_hit.x - SIGN_TARGET_X

                if abs(err_x) > STEER_STOP_ERR_PX:
                    walker.stop()
                    dx = int(max(-240, min(240, round(err_x * 0.36))))
                    turn_camera_fn(runtime, dx, 0)
                    prev_motion_frame = None
                    stall_count = 0
                    close_since = None
                else:
                    if abs(err_x) >= STEER_DEADZONE_PX:
                        dx = int(max(-STEER_MAX_DX, min(STEER_MAX_DX, round(err_x * STEER_GAIN))))
                        turn_camera_fn(runtime, dx, 0)
                    walker.start()

                    if sign_hit.scale >= 1.20 and abs(err_x) < 100:
                        if close_since is None:
                            close_since = now
                        elif (now - close_since) >= 1.2:
                            walker.stop()
                            if runtime.find_text(INTERACT_SIGNUP_KEYWORD, roi=INTERACT_LIST_ROI, frame=frame) is not None:
                                outcome = _interact_with_signup_prompt(runtime, event_vision, frame, sleep_fn=sleep_fn)
                                if outcome in ("song_menu", "dialogue", "queue", "stopped"):
                                    return (outcome, None)
                            else:
                                walker.sidestep("right", 0.22)
                            close_since = None
                            prev_motion_frame = None
                            continue
                    else:
                        close_since = None

                    if prev_motion_frame is None:
                        prev_motion_frame = frame
                        last_motion_at = now
                    elif (now - last_motion_at) >= 0.45:
                        motion = event_vision.compute_frame_motion(prev_motion_frame, frame)
                        prev_motion_frame = frame
                        last_motion_at = now
                        if motion < APPROACH_STALL_MOTION_MAX:
                            stall_count += 1
                            if stall_count == 2:
                                walker.tap_jump()
                            elif stall_count >= 3:
                                walker.sidestep("left" if sweep_steps % 2 == 0 else "right", 0.28)
                                stall_count = 0
                                prev_motion_frame = None
                        else:
                            stall_count = 0
            else:
                close_since = None
                stall_count = 0
                prev_motion_frame = None
                if lost_since is None:
                    lost_since = now
                grace = SIGN_LOST_GRACE_WALKING_SEC if walker.walking else SIGN_LOST_GRACE_IDLE_SEC
                if (now - lost_since) >= grace:
                    walker.stop()
                    last_sign_hit = None
                    turn_camera_fn(runtime, SWEEP_LEFT_DX, 0)
                    sweep_steps += 1
                    if sweep_steps % SWEEP_FULL_CIRCLE_STEPS == 0:
                        if _has_song_menu(runtime, frame):
                            return ("song_menu", frame)
                        if _has_signup_dialogue(runtime, frame):
                            return ("dialogue", frame)
                        if _has_queue_ui(runtime, frame):
                            return ("queue", frame)
                        _recover_unexpected_ui(runtime, frame)
                        if not pitch_reset_done:
                            remaining_down = SWEEP_PITCH_RESET_DOWN_TOTAL_DY
                            while remaining_down > 0:
                                chunk = min(SWEEP_PITCH_STEP_DY, remaining_down)
                                turn_camera_fn(runtime, 0, -chunk)
                                remaining_down -= chunk
                                if not _sleep_stoppable(runtime, 0.04, sleep_fn):
                                    return ("stopped", None)
                            remaining_up = SWEEP_PITCH_RAISE_BACK_TOTAL_DY
                            while remaining_up > 0:
                                chunk = min(SWEEP_PITCH_STEP_DY, remaining_up)
                                turn_camera_fn(runtime, 0, chunk)
                                remaining_up -= chunk
                                if remaining_up > 0 and not _sleep_stoppable(runtime, 0.04, sleep_fn):
                                    return ("stopped", None)
                            pitch_reset_done = True

            if not _sleep_stoppable(runtime, 0.04, sleep_fn):
                return ("stopped", None)
    finally:
        walker.release()

    if runtime.stopped:
        return ("stopped", None)
    return (timeout_reason, None)


def _handle_dialogue_signup(
    runtime: Runtime,
    rhythm_vision: Any,
    *,
    now_fn: Callable[[], float],
    sleep_fn: Callable[[float], None],
) -> tuple[str, Any]:
    deadline = now_fn() + 10.0
    while not runtime.stopped and now_fn() < deadline:
        frame = runtime.capture()
        if rhythm_vision.detect_banner(frame) is not None:
            return ("dancing", frame)
        if _has_song_menu(runtime, frame):
            return ("song_menu", frame)
        if _has_queue_ui(runtime, frame):
            return ("queue", frame)

        join_hit = runtime.find_text(DIALOGUE_JOIN_KEYWORD, roi=DIALOGUE_CHOICE_ROI, frame=frame)
        if join_hit is not None:
            runtime.click(join_hit.center[0], join_hit.center[1], post_delay=0.65, hold_alt=False)
            continue

        if runtime.find_text(DIALOGUE_SIGN_KEYWORDS, roi=DIALOGUE_BUBBLE_ROI, frame=frame) is not None:
            runtime.press_key("skip", post_delay=0.45)
            continue

        if _is_bazaar_stage_hud(runtime, frame):
            return ("approach", frame)

        if not _sleep_stoppable(runtime, 0.25, sleep_fn):
            return ("stopped", None)
    return ("approach", None)


def _visible_song_hits(runtime: Runtime, frame: Any) -> list[Any]:
    """Extract up to 5 distinct visible song-title OCR hits inside `SONG_LIST_ROI`."""
    raw_hits = runtime.ocr(roi=SONG_LIST_ROI, frame=frame)
    valid = []
    for hit in raw_hits:
        text = hit.text.strip()
        if len(text) < 2 or SONG_MENU_TITLE_KEYWORD in text:
            continue
        valid.append(hit)
    valid.sort(key=lambda h: h.center[1])
    rows: list[Any] = []
    for hit in valid:
        if rows and abs(hit.center[1] - rows[-1].center[1]) < 45:
            prev = rows[-1]
            if (len(hit.text.strip()), hit.box[2]) > (len(prev.text.strip()), prev.box[2]):
                rows[-1] = hit
        else:
            rows.append(hit)
    return rows[: len(SONG_SLOT_PTS)]


def _handle_song_menu(
    runtime: Runtime,
    rhythm_vision: Any,
    *,
    now_fn: Callable[[], float],
    sleep_fn: Callable[[float], None],
    stage_busy_wait_sec: float,
    event_vision: RhythmStageVision | None = None,
    choose_fn: Callable[[Sequence[Any]], Any] | None = None,
) -> tuple[str, float, Any]:
    """Randomly select 1 of 5 visible songs (OCR-first) + 1 of 3 difficulties, confirm signup, and handle join-existing popup."""
    picker = choose_fn or random.choice
    menu_frame = runtime.capture()
    song_hits = _visible_song_hits(runtime, menu_frame)
    if song_hits:
        chosen_song = picker(song_hits)
        song_pt = chosen_song.center
        song_desc = f"「{chosen_song.text.strip()}」"
    else:
        song_idx = int(picker(range(len(SONG_SLOT_PTS))))
        slot_fn = getattr(event_vision, "song_slot_point", None)
        song_pt = slot_fn(song_idx) if callable(slot_fn) else SONG_SLOT_PTS[song_idx]
        song_desc = f"第 {song_idx + 1} 首"
    diff_keyword, diff_fallback = picker(DIFFICULTY_CHOICES)
    runtime.log(f"随机选歌：{song_desc} · {diff_keyword}。")

    while not runtime.stopped:
        # 1. Pick selected song + difficulty + Confirm signup (never scroll the song list).
        runtime.click(song_pt[0], song_pt[1], post_delay=0.25, hold_alt=False)
        frame = runtime.capture()
        _click_ocr_or_fallback(
            runtime,
            diff_keyword,
            DIFFICULTY_ROI,
            diff_fallback,
            frame=frame,
            hold_alt=False,
            post_delay=0.25,
        )
        _click_ocr_or_fallback(
            runtime,
            CONFIRM_SIGNUP_KEYWORD,
            CONFIRM_SIGNUP_ROI,
            CONFIRM_SIGNUP_FALLBACK_PT,
            frame=frame,
            hold_alt=False,
            post_delay=0.65,
        )

        # 2. Check for join-existing-challenge popup, stage-busy toast, or queue transition.
        poll_deadline = now_fn() + 4.0
        while not runtime.stopped and now_fn() < poll_deadline:
            check_frame = runtime.capture()
            if rhythm_vision.detect_banner(check_frame) is not None:
                return ("dancing", 0.0, check_frame)

            if runtime.find_text(JOIN_EXISTING_KEYWORDS, roi=CENTER_MODAL_ROI, frame=check_frame) is not None:
                runtime.log("检测到已有其他玩家发起挑战，点击「确认」加入队伍。")
                _click_ocr_or_fallback(
                    runtime,
                    JOIN_CONFIRM_KEYWORD,
                    JOIN_CONFIRM_ROI,
                    JOIN_CONFIRM_FALLBACK_PT,
                    frame=check_frame,
                    hold_alt=False,
                    post_delay=0.75,
                )
                return ("queue", 0.0, None)

            if runtime.find_text(STAGE_BUSY_KEYWORDS, roi=STAGE_BUSY_TOAST_ROI, frame=check_frame) is not None:
                runtime.log(
                    f"检测到「舞台活动中，请稍候再报名。」，等待 {int(stage_busy_wait_sec)} 秒后重试报名。"
                )
                wait_until = now_fn() + stage_busy_wait_sec
                while not runtime.stopped and now_fn() < wait_until:
                    if not _sleep_stoppable(runtime, 0.5, sleep_fn):
                        return ("stopped", 0.0, None)
                break

            if _has_queue_ui(runtime, check_frame) or not _has_song_menu(runtime, check_frame):
                return ("queue", 0.0, None)

            if not _sleep_stoppable(runtime, 0.25, sleep_fn):
                return ("stopped", 0.0, None)
        else:
            return ("queue", 0.0, None)
    return ("stopped", 0.0, None)


def _wait_in_queue(
    runtime: Runtime,
    event_vision: RhythmStageVision,
    rhythm_vision: Any,
    *,
    now_fn: Callable[[], float],
    sleep_fn: Callable[[float], None],
    stage_busy_wait_sec: float,
    early_start_initial_delay_sec: float,
    early_start_retry_sec: float,
    initial_busy_until: float = 0.0,
) -> tuple[str, tuple[str, Any, float] | None]:
    """Wait in the rhythm queue, handle early-start prompts/modals, and enter dance immediately on banner."""
    now = now_fn()
    next_early_start_at = max(now + early_start_initial_delay_sec, initial_busy_until)
    fast_banner_until = 0.0
    last_ocr_at = -1.0
    queue_absent_since: float | None = None
    busy_toast_active = False

    while not runtime.stopped:
        frame = runtime.capture()
        frame_ts = now_fn()
        b_hit = rhythm_vision.detect_banner(frame)
        if b_hit is not None:
            return ("dancing", (b_hit.phase, frame, frame_ts))

        in_fast_banner = frame_ts < fast_banner_until
        if not in_fast_banner and (last_ocr_at < 0.0 or (frame_ts - last_ocr_at) >= 0.55):
            last_ocr_at = frame_ts

            # 1. Another player asks whether to start early (Image 5, upper-right toast).
            other_hit = runtime.find_text(OTHER_EARLY_START_KEYWORDS, roi=OTHER_EARLY_START_ROI, frame=frame)
            if other_hit is not None and (
                "是否提前开始" in other_hit.text or event_vision.has_yellow_accept_circle(frame)
            ):
                runtime.log("检测到队友发起「是否提前开始?」，点击右上角确认。")
                find_accept_fn = getattr(event_vision, "find_yellow_accept_point", None)
                accept_pt = find_accept_fn(frame) if callable(find_accept_fn) else None
                if accept_pt is None:
                    accept_fn = getattr(event_vision, "accept_early_start_point", None)
                    accept_pt = accept_fn() if callable(accept_fn) else OTHER_EARLY_START_ACCEPT_PT
                runtime.click(
                    accept_pt[0],
                    accept_pt[1],
                    post_delay=0.50,
                    hold_alt=True,
                )
                next_early_start_at = max(next_early_start_at, now_fn() + 10.0)
                continue

            # 2. Center confirmation modal (`确定要提前开始吗？` -> `是的`, Image 2).
            if runtime.find_text(("确定要提前开始",), roi=CENTER_MODAL_ROI, frame=frame) is not None:
                status, until_ts, dance_payload = _confirm_early_start_modal(
                    runtime,
                    event_vision,
                    rhythm_vision,
                    now_fn=now_fn,
                    sleep_fn=sleep_fn,
                    stage_busy_wait_sec=stage_busy_wait_sec,
                    early_start_retry_sec=early_start_retry_sec,
                )
                if status == "dancing":
                    return ("dancing", dance_payload)
                if status == "stopped":
                    return ("stopped", None)
                busy_toast_active = status == "busy"
                if status == "intro":
                    fast_banner_until = until_ts
                else:
                    next_early_start_at = max(next_early_start_at, until_ts)
                continue

            # 3. Stage busy toast (`舞台活动中，请稍候再报名。`, Image 1, edge-triggered).
            busy_now = runtime.find_text(STAGE_BUSY_KEYWORDS, roi=STAGE_BUSY_TOAST_ROI, frame=frame) is not None
            if busy_now:
                if not busy_toast_active:
                    runtime.log(
                        f"检测到「舞台活动中，请稍候再报名。」，等待 {int(stage_busy_wait_sec)} 秒后再次点击提前开始。"
                    )
                    next_early_start_at = max(next_early_start_at, frame_ts + stage_busy_wait_sec)
                    busy_toast_active = True
            else:
                busy_toast_active = False

            # 4. Stage intro / warm-up (`本场曲目` / `试试按键做出动作`).
            if runtime.find_text(STAGE_INTRO_KEYWORDS, roi=STAGE_INTRO_ROI, frame=frame) is not None:
                fast_banner_until = frame_ts + 25.0
                queue_absent_since = None
                continue

            # 5. Click left-panel `提前开始` when cooldown elapsed.
            if frame_ts >= next_early_start_at:
                early_btn = runtime.find_text(QUEUE_EARLY_START_KEYWORD, roi=QUEUE_EARLY_START_ROI, frame=frame)
                if early_btn is not None:
                    runtime.log("点击左侧「提前开始」。")
                    busy_toast_active = False
                    runtime.click(
                        early_btn.center[0],
                        early_btn.center[1],
                        post_delay=0.55,
                        hold_alt=True,
                    )
                    status, until_ts, dance_payload = _confirm_early_start_modal(
                        runtime,
                        event_vision,
                        rhythm_vision,
                        now_fn=now_fn,
                        sleep_fn=sleep_fn,
                        stage_busy_wait_sec=stage_busy_wait_sec,
                        early_start_retry_sec=early_start_retry_sec,
                    )
                    if status == "dancing":
                        return ("dancing", dance_payload)
                    if status == "stopped":
                        return ("stopped", None)
                    busy_toast_active = status == "busy"
                    if status == "intro":
                        fast_banner_until = until_ts
                    else:
                        next_early_start_at = max(next_early_start_at, until_ts)
                    continue

            # 6. If queue UI vanished back into open bazaar HUD (e.g. host cancelled), exit queue wait.
            if _has_queue_ui(runtime, frame):
                queue_absent_since = None
            elif _is_bazaar_stage_hud(runtime, frame):
                if queue_absent_since is None:
                    queue_absent_since = frame_ts
                elif (frame_ts - queue_absent_since) >= 5.0:
                    return ("approach", None)
            else:
                queue_absent_since = None

        if not _sleep_stoppable(runtime, 0.12, sleep_fn):
            return ("stopped", None)

    return ("stopped", None)


def _wait_settlement_to_stage(
    runtime: Runtime,
    rhythm_vision: Any,
    *,
    now_fn: Callable[[], float],
    sleep_fn: Callable[[float], None],
    timeout_sec: float = 45.0,
) -> tuple[str, Any]:
    """Wait through post-dance celebration and purple settlement back to the overworld stage."""
    deadline = now_fn() + timeout_sec
    last_click_at = -1.0
    while not runtime.stopped and now_fn() < deadline:
        frame = runtime.capture()
        if rhythm_vision.detect_banner(frame) is not None:
            return ("dancing", frame)
        if _is_bazaar_stage_hud(runtime, frame):
            return ("stage", frame)
        now = now_fn()
        if _has_settlement(runtime, frame) and (last_click_at < 0.0 or (now - last_click_at) >= 1.5):
            runtime.click(SAFE_CONTINUE_PT[0], SAFE_CONTINUE_PT[1], post_delay=0.45, hold_alt=False)
            last_click_at = now_fn()
            continue
        if not _sleep_stoppable(runtime, 0.35, sleep_fn):
            return ("stopped", None)
    return ("stage", None)


def run_rhythm_stage_loop(
    runtime: Runtime,
    event_vision: RhythmStageVision,
    rhythm_vision: Any,
    *,
    max_rounds: int = 0,
    max_approach_failures: int = MAX_CONSECUTIVE_APPROACH_FAILURES,
    stage_busy_wait_sec: float = STAGE_BUSY_WAIT_SEC,
    early_start_initial_delay_sec: float = EARLY_START_INITIAL_DELAY_SEC,
    early_start_retry_sec: float = EARLY_START_RETRY_SEC,
    now_fn: Callable[[], float] = task_time.monotonic,
    sleep_fn: Callable[[float], None] = task_time.sleep,
    turn_camera_fn: Callable[[Runtime, int, int], bool] = _default_turn_camera,
    run_dance_fn: Callable[..., Any] | None = None,
    choose_fn: Callable[[Sequence[Any]], Any] | None = None,
) -> RhythmStageResult:
    """Execute the full Alai Stage rhythm loop until `max_rounds` is reached or stopped."""
    if not event_vision.ready:
        runtime.log("缺少登记牌地标模板（resource/image/rhythm/sign_bunny_head.png），任务无法启动。")
        return RhythmStageResult(False, 0, "missing_templates")
    if not getattr(rhythm_vision, "ready", False):
        runtime.log("缺少节奏挑战识别模板（resource/image/rhythm/），任务无法启动。")
        return RhythmStageResult(False, 0, "missing_templates")

    dance_runner = run_dance_fn or _default_run_dance
    rounds_cap = parse_max_rounds(max_rounds)
    limit_desc = f"上限 {rounds_cap} 轮" if rounds_cap > 0 else "无限循环"
    runtime.log(f"阿莱舞台自动节奏挑战已启动（随机 5 选 1 曲目·随机 3 选 1 难度，循环轮数：{limit_desc}）。")

    completed_rounds = 0
    consecutive_approach_failures = 0
    stage_busy_until = 0.0
    pending_dance: tuple[str, Any, float] | None = None
    next_state: str | None = None

    while not runtime.stopped:
        if pending_dance is not None:
            phase, d_frame, d_ts = pending_dance
            pending_dance = None
            state = "PLAYING"
        elif next_state is not None:
            state = next_state
            next_state = None
            phase, d_frame, d_ts = ("", None, 0.0)
        else:
            frame = runtime.capture()
            frame_ts = now_fn()
            b_hit = rhythm_vision.detect_banner(frame)
            if b_hit is not None:
                state = "PLAYING"
                phase, d_frame, d_ts = (b_hit.phase, frame, frame_ts)
            elif _has_song_menu(runtime, frame):
                state = "SELECT_SONG"
                phase, d_frame, d_ts = ("", None, 0.0)
            elif _has_signup_dialogue(runtime, frame):
                state = "DIALOGUE_SIGNUP"
                phase, d_frame, d_ts = ("", None, 0.0)
            elif _has_queue_ui(runtime, frame):
                state = "WAIT_IN_QUEUE"
                phase, d_frame, d_ts = ("", None, 0.0)
            elif _has_settlement(runtime, frame):
                state = "SETTLEMENT"
                phase, d_frame, d_ts = ("", None, 0.0)
            else:
                state = "APPROACH_SIGN"
                phase, d_frame, d_ts = ("", None, 0.0)

        if state == "APPROACH_SIGN":
            outcome, payload = _approach_sign(
                runtime,
                event_vision,
                rhythm_vision,
                now_fn=now_fn,
                sleep_fn=sleep_fn,
                turn_camera_fn=turn_camera_fn,
            )
            if outcome == "stopped":
                break
            if outcome == "dancing" and payload is not None:
                consecutive_approach_failures = 0
                b_hit = rhythm_vision.detect_banner(payload)
                if b_hit is not None:
                    pending_dance = (b_hit.phase, payload, now_fn())
            elif outcome == "song_menu":
                consecutive_approach_failures = 0
                next_state = "SELECT_SONG"
            elif outcome == "dialogue":
                consecutive_approach_failures = 0
                next_state = "DIALOGUE_SIGNUP"
            elif outcome == "queue":
                consecutive_approach_failures = 0
                next_state = "WAIT_IN_QUEUE"
            else:
                consecutive_approach_failures += 1
                if max_approach_failures > 0 and consecutive_approach_failures >= max_approach_failures:
                    if outcome == "timeout_global":
                        runtime.log("超过 60 秒未能到达「阿莱代班站牌」并完成报名交互，已安全停机。")
                        return RhythmStageResult(False, completed_rounds, "approach_timeout")
                    runtime.log("超过 30 秒未锁定「阿莱代班站牌」，已安全停机。")
                    return RhythmStageResult(False, completed_rounds, "sign_not_found")
            continue

        if state == "DIALOGUE_SIGNUP":
            consecutive_approach_failures = 0
            outcome, payload = _handle_dialogue_signup(
                runtime,
                rhythm_vision,
                now_fn=now_fn,
                sleep_fn=sleep_fn,
            )
            if outcome == "stopped":
                break
            if outcome == "dancing" and payload is not None:
                b_hit = rhythm_vision.detect_banner(payload)
                if b_hit is not None:
                    pending_dance = (b_hit.phase, payload, now_fn())
            elif outcome == "song_menu":
                next_state = "SELECT_SONG"
            elif outcome == "queue":
                next_state = "WAIT_IN_QUEUE"
            else:
                next_state = "APPROACH_SIGN"
            continue

        if state == "SELECT_SONG":
            consecutive_approach_failures = 0
            outcome, busy_ts, payload = _handle_song_menu(
                runtime,
                rhythm_vision,
                now_fn=now_fn,
                sleep_fn=sleep_fn,
                stage_busy_wait_sec=stage_busy_wait_sec,
                event_vision=event_vision,
                choose_fn=choose_fn,
            )
            if busy_ts > stage_busy_until:
                stage_busy_until = busy_ts
            if outcome == "stopped":
                break
            if outcome == "dancing" and payload is not None:
                b_hit = rhythm_vision.detect_banner(payload)
                if b_hit is not None:
                    pending_dance = (b_hit.phase, payload, now_fn())
            elif outcome == "queue":
                next_state = "WAIT_IN_QUEUE"
            continue

        if state == "WAIT_IN_QUEUE":
            consecutive_approach_failures = 0
            outcome, dance_payload = _wait_in_queue(
                runtime,
                event_vision,
                rhythm_vision,
                now_fn=now_fn,
                sleep_fn=sleep_fn,
                stage_busy_wait_sec=stage_busy_wait_sec,
                early_start_initial_delay_sec=early_start_initial_delay_sec,
                early_start_retry_sec=early_start_retry_sec,
                initial_busy_until=stage_busy_until,
            )
            if outcome == "stopped":
                break
            if outcome == "dancing" and dance_payload is not None:
                pending_dance = dance_payload
            else:
                next_state = "APPROACH_SIGN"
            continue

        if state == "PLAYING":
            consecutive_approach_failures = 0
            runtime.log(f"开始第 {completed_rounds + 1} 轮节奏挑战自动演奏。")
            dance_result = dance_runner(
                runtime,
                rhythm_vision,
                initial_phase=phase,
                initial_frame=d_frame,
                initial_ts=d_ts,
            )
            if dance_result.outcome == "window_lost":
                runtime.log(f"游戏窗口已关闭或失联（已完成 {completed_rounds} 轮），阿莱舞台自动节奏挑战结束。")
                return RhythmStageResult(False, completed_rounds, "window_lost")
            if dance_result.outcome == "stopped" or runtime.stopped:
                break

            completed_rounds += 1
            bar_note = f"，平均小节 {dance_result.avg_bar_sec:.2f}s" if dance_result.avg_bar_sec > 0 else ""
            runtime.log(
                f"第 {completed_rounds} 轮节奏挑战结束（完成 {dance_result.rounds} 小节，按键 {dance_result.notes_played} 次{bar_note}）。"
            )
            if rounds_cap > 0 and completed_rounds >= rounds_cap:
                runtime.log(f"已完成设定的 {completed_rounds} 轮节奏挑战，任务安全结束。")
                return RhythmStageResult(True, completed_rounds, "max_rounds_reached")

            stage_busy_until = 0.0
            next_state = "SETTLEMENT"
            continue

        if state == "SETTLEMENT":
            consecutive_approach_failures = 0
            outcome, payload = _wait_settlement_to_stage(
                runtime,
                rhythm_vision,
                now_fn=now_fn,
                sleep_fn=sleep_fn,
            )
            if outcome == "stopped":
                break
            if outcome == "dancing" and payload is not None:
                b_hit = rhythm_vision.detect_banner(payload)
                if b_hit is not None:
                    pending_dance = (b_hit.phase, payload, now_fn())
            else:
                next_state = "APPROACH_SIGN"
            continue

    runtime.log(f"阿莱舞台自动节奏挑战已手动停止（共完成 {completed_rounds} 轮）。")
    return RhythmStageResult(True, completed_rounds, "stopped")


@agent_action("maapetit.rhythm_stage")
class RhythmStageAction(CustomAction):
    """Standalone automated loop for 阿莱舞台「节奏挑战」."""

    def run(self, context, argv):
        from maapetit.agent.rhythm_vision import RhythmVision

        params = parse_custom_param(argv.custom_action_param, "阿莱舞台自动节奏挑战参数")
        max_rounds = parse_max_rounds(params.get("max_rounds", 0))
        runtime = Runtime(context)
        event_vision = RhythmStageVision(
            vertical_scale_fn=lambda: runtime.capture_vertical_scale,
        )
        rhythm_vision = RhythmVision(
            vertical_scale_fn=lambda: runtime.capture_vertical_scale,
        )
        result = run_rhythm_stage_loop(
            runtime,
            event_vision,
            rhythm_vision,
            max_rounds=max_rounds,
        )

        from maapetit.agent.telemetry import record_task_metrics

        record_task_metrics(
            rounds=result.rounds,
            stop_reason=result.stop_reason,
            max_rounds=max_rounds,
        )
        return result.succeeded
