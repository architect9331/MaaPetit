"""Shared registration-free serpentine grid & stamina helpers for farming tasks.

Reused by `action/auto_watering.py` (Phase 1) and `action/auto_farming.py` (Phase 2)
so actions never cross-import `@agent_action` modules.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from fishing_vision import (
    BAG_FULL_KEYWORDS,
    CENTER_TOAST_ROI,
    MAX_EAT_ATTEMPTS,
    NO_STAMINA_KEYWORDS,
    dismiss_fishing_blocking_popup,
)
from food_vision import FoodVision, dismiss_overeat_confirm, perform_safe_eat
from task_control import task_time


MAX_CONSECUTIVE_EAT_FAILURES = 2
TOAST_SETTLE_TIMEOUT_S = 2.4
TOAST_SETTLE_POLL_S = 0.25
STEP_SETTLE_DELAY_S = 0.10


@dataclass(frozen=True)
class GridStep:
    """Single tile visit inside a serpentine (S-shaped) flowerbed/crop traversal."""

    pass_index: int  # 1-based
    row: int         # 0-based (0 = starting edge)
    col: int         # 0-based (0 = starting column)
    move_key: str | None
    move_kind: Literal["start", "col", "row"]


def clamp_int(val, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(val)))
    except (TypeError, ValueError):
        return default


def clamp_float(val, default: float, lo: float, hi: float) -> float:
    try:
        return max(lo, min(hi, float(val)))
    except (TypeError, ValueError):
        return default


def build_serpentine_plan(
    rows: int,
    cols: int,
    *,
    first_direction: Literal["right", "left"] = "right",
    row_direction: Literal["forward", "backward"] = "forward",
    passes: int = 1,
    start_row: int = 0,
    start_col: int = 0,
) -> list[GridStep]:
    """Generate a drift-minimizing S-shaped traversal using fixed-camera `W/A/S/D` steps.

    Supports starting from any corner (`start_row` in `{0, rows-1}`, `start_col` in
    `{0, cols-1}`) so consecutive farming stages (e.g. Harvest -> Till -> Sow -> Water)
    and multi-pass runs seamlessly reverse from the previous ending corner with zero
    deadheading.
    """
    r_cnt = max(1, min(12, int(rows)))
    c_cnt = max(1, min(12, int(cols)))
    p_cnt = max(1, min(5, int(passes)))

    opp_col: dict[str, str] = {"right": "left", "left": "right"}
    opp_row: dict[str, str] = {"forward": "backward", "backward": "forward"}
    pos_col_key = "right" if first_direction == "right" else "left"
    neg_col_key = opp_col[pos_col_key]
    pos_row_key = "forward" if row_direction == "forward" else "backward"
    neg_row_key = opp_row[pos_row_key]

    cur_r = 0 if start_row <= 0 else (r_cnt - 1)
    cur_c = 0 if start_col <= 0 else (c_cnt - 1)
    steps: list[GridStep] = []

    for p in range(1, p_cnt + 1):
        row_seq = range(r_cnt) if cur_r == 0 else range(r_cnt - 1, -1, -1)
        for row_idx, r in enumerate(row_seq):
            if row_idx > 0:
                r_key = pos_row_key if r > cur_r else neg_row_key
                steps.append(GridStep(pass_index=p, row=r, col=cur_c, move_key=r_key, move_kind="row"))
                cur_r = r
            else:
                steps.append(GridStep(pass_index=p, row=cur_r, col=cur_c, move_key=None, move_kind="start"))

            col_seq = range(1, c_cnt) if cur_c == 0 else range(c_cnt - 2, -1, -1)
            for c in col_seq:
                c_key = pos_col_key if c > cur_c else neg_col_key
                steps.append(GridStep(pass_index=p, row=cur_r, col=c, move_key=c_key, move_kind="col"))
                cur_c = c

    return steps


def trigger_tool_action(adapter, hold_s: float) -> None:
    """Press/hold Left Mouse Button for a single-tile tap or multi-tile charge."""
    dur = max(0.05, min(2.0, float(hold_s)))
    if dur <= 0.15:
        adapter.click_mouse(0, seconds=dur)
        return
    adapter.check()
    adapter.mouse_down(0)
    try:
        adapter.wait(dur, restore=False)
        adapter.check()
    finally:
        adapter.release_mouse(0)


def clear_tile_blockers(runtime, tool_vision, dialogue_detector, frame):
    """Dismiss lingering dialogue bubble or 06:00/reward/overeat overlay if `Tab` HUD is hidden."""
    curr = frame
    if curr is not None and dialogue_detector.detect(curr) is not None:
        runtime.press_key("skip", post_delay=0.45)
        curr = runtime.capture()
    if (
        curr is not None
        and getattr(tool_vision, "tool_tab_ready", False)
        and not tool_vision.is_tool_visible(curr)
        and callable(getattr(runtime, "ocr", None))
    ):
        cleared, refreshed = dismiss_fishing_blocking_popup(runtime, curr)
        if cleared and refreshed is not None:
            curr = refreshed
    return curr


def wait_low_stamina_toast_clear(
    runtime,
    food_vision: FoodVision,
    latest_frame,
    *,
    timeout_s: float = TOAST_SETTLE_TIMEOUT_S,
) -> tuple[bool, object]:
    """Wait briefly after eating for partial-stamina tool toast / eat animation to settle."""
    curr = latest_frame
    deadline = task_time.monotonic() + max(0.3, float(timeout_s))
    while task_time.monotonic() < deadline and not getattr(runtime, "stopped", False):
        if curr is not None:
            st = food_vision.inspect(curr)
            if not st.hud_visible:
                dismiss_overeat_confirm(runtime, curr)
            elif not st.hunger_zero and not st.low_stamina_toast:
                if (
                    not callable(getattr(runtime, "find_text", None))
                    or runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=curr) is None
                ):
                    return (True, curr)
        runtime.sleep(TOAST_SETTLE_POLL_S)
        if getattr(runtime, "stopped", False):
            return (False, curr)
        curr = runtime.capture()
    if curr is not None:
        st_end = food_vision.inspect(curr)
        return (st_end.hud_visible and not st_end.hunger_zero and not st_end.low_stamina_toast, curr)
    return (False, curr)


def try_eat_for_stamina(
    runtime,
    food_vision: FoodVision,
    ref_frame,
    *,
    auto_eat: bool,
    from_toast: bool,
    task_label: str = "自动浇花",
    max_attempts: int = MAX_EAT_ATTEMPTS,
    eat_fn=perform_safe_eat,
) -> tuple[bool, int, object, str]:
    """Handle zero-hunger or partial-stamina tool toast safely.

    Returns `(can_continue, eats_added, latest_frame, reason)`.
    """
    if not auto_eat:
        runtime.log(f"检测到体力不足且未开启自动吃食物，{task_label}安全停止。")
        return (False, 0, ref_frame, "no_auto_eat")

    st_now = food_vision.inspect(ref_frame) if (food_vision.ready and ref_frame is not None) else None
    if st_now is not None and st_now.hud_visible and not st_now.food_configured:
        runtime.log(f"检测到体力不足，但快捷栏（Z）未配置食物，{task_label}安全停止。")
        return (False, 0, ref_frame, "food_unconfigured")

    if not food_vision.ready:
        runtime.log(f"检测到体力不足提示，但食物 HUD 模板未就绪，{task_label}安全停止。")
        return (False, 0, ref_frame, "food_vision_unavailable")

    was_partial_stamina = bool(from_toast and (st_now is None or not st_now.hunger_zero))
    attempts = 1 if was_partial_stamina else max(1, int(max_attempts))
    ate_ok, added, latest = eat_fn(runtime, food_vision, ref_frame, max_attempts=attempts)
    if getattr(runtime, "stopped", False):
        return (False, added, latest, "stopped")

    if ate_ok and was_partial_stamina and added > 0:
        runtime.sleep(0.95)
        if getattr(runtime, "stopped", False):
            return (False, added, latest, "stopped")
        latest = runtime.capture()
        settled, latest = wait_low_stamina_toast_clear(runtime, food_vision, latest)
        if not settled:
            return (False, added, latest, "toast_persisted")

    if ate_ok:
        if added > 0:
            runtime.log("检测到体力不足，已自动按 Z 吃食物补充体力。", detail=True)
        return (True, added, latest, "ok")

    runtime.log(f"自动按 Z 进食后体力仍未恢复（可能餐食已耗尽或处于冷却），{task_label}安全停止。")
    return (False, added, latest, "eat_failed")


__all__ = [
    "BAG_FULL_KEYWORDS",
    "CENTER_TOAST_ROI",
    "GridStep",
    "MAX_CONSECUTIVE_EAT_FAILURES",
    "NO_STAMINA_KEYWORDS",
    "STEP_SETTLE_DELAY_S",
    "TOAST_SETTLE_POLL_S",
    "TOAST_SETTLE_TIMEOUT_S",
    "build_serpentine_plan",
    "clamp_float",
    "clamp_int",
    "clear_tile_blockers",
    "trigger_tool_action",
    "try_eat_for_stamina",
    "wait_low_stamina_toast_clear",
]
