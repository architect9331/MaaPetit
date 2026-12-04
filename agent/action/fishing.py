"""Fixed-spot automatic fishing state machine for 《星布谷地》(Petit Planet).

Built on verified 《星布谷地》 fishing mechanics (referencing `mywen35-beep/XXB`, GPL-3.0):
1. Stamina guard (`零体力补充`): Check the bottom-right `0` stamina indicator and the
   in-game `"没有力气时无法使用工具"` prompt; optionally press `Z` (`food`) to eat a
   portable meal with empty-food retry protection.
2. Cast (`抛竿`): Hold Left Mouse for `cast_hold` seconds and release. Once cast,
   the bottom-right `Tab` tool indicator disappears. (If `Tab` is already hidden
   when the task starts, skip casting and monitor the active line directly.)
3. Wait for bite (`等待咬钩`): Multi-scale template match for 《星布谷地》's golden
   hook bite icon (`resource/image/fishing/bite_icon.png`) with shape + color
   verification. If `bite_timeout` expires, click once to retract and recast.
4. Reel & anti-snap (`拉线与红线松手`): Hold Left Mouse continuously to reel in;
   monitor the water band for a thin red tension line (HSV red mask + HoughLinesP
   + cross-section thickness & vertical continuity). Whenever a red line is
   detected, immediately release Left Mouse until tension clears.
5. Completion & harvest stats (`收竿、新图鉴与渔获统计`): Finish as soon as the
   bottom-right `Tab` tool indicator reappears or dismiss the new-species catch
   dialogue bubble, optionally recording caught fish names via OCR.
"""
from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
import re

from maa.custom_action import CustomAction

from client_config import parse_custom_param
from daily.exploration import DialogueDetector
from daily.runtime import Runtime
from fishing_vision import BiteHit, FishingVision, set_left_hold as _set_left_hold
from registration import agent_action
from task_control import task_time


BAG_FULL_KEYWORDS = ("背包已满", "背包空间不足", "背包满了", "鱼竿损坏", "工具耐久", "鱼饵不足", "没有鱼饵")
NO_STAMINA_KEYWORDS = ("没有力气", "无法使用工具", "食用食物", "体力不足", "饱食度不足")
REJECT_CAST_KEYWORDS = ("离水面近一点", "无法钓鱼", "不可钓鱼", "不能钓鱼", "太远")

CENTER_TOAST_ROI = (260, 110, 760, 250)
# Left-side item gain toast (scaled 2/3 from 1920x1080 verified HUD region + padding).
CATCH_TOAST_ROI = (55, 380, 220, 68)
# Cream dialogue text body for first-time / special catch announcements.
DIALOGUE_TEXT_ROI = (370, 540, 530, 128)

MAX_FOOD_ATTEMPTS = 3

_BRACKET_NAME_RE = re.compile(r"[「『【《]([^」』】》\s]{1,12})[」』】》]")
_LEADING_PREFIX_RE = re.compile(r"^(?:恭喜)?(?:获得了?|钓到了?|钓上了?|捕获了?|[+＋]\s*\d+)\s*")
_TRAILING_QTY_RE = re.compile(r"\s*(?:[xX×*＋+]\s*\d+|\d+\s*[条尾个只份])+$")
_NON_NAME_CHARS_RE = re.compile(r"[^\u4e00-\u9fffA-Za-z0-9·•\-]")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_HARVEST_IGNORE_SUBSTRINGS = (
    "点击",
    "继续",
    "屏幕",
    "空白",
    "背包",
    "力气",
    "工具",
    "食物",
    "烹饪",
    "摇树",
    "新纪录",
    "新记录",
    "尺寸",
    "厘米",
    "图鉴",
    "足迹",
    "经验",
    "首次",
    "第一次",
)


def extract_catch_name(texts: Iterable[str]) -> str | None:
    """Extract a clean fish/item name from catch dialogue or left-HUD gain toast OCR lines."""
    lines = [t.strip() for t in texts if isinstance(t, str) and t.strip()]
    if not lines:
        return None

    # 1. Prefer explicit bracketed item names in new-catch dialogue (e.g. `钓到了「花鳉」！`).
    joined = " ".join(lines)
    bracket_match = _BRACKET_NAME_RE.search(joined)
    if bracket_match:
        candidate = _NON_NAME_CHARS_RE.sub("", bracket_match.group(1))
        if 1 <= len(candidate) <= 10 and _CJK_RE.search(candidate):
            if not any(bad in candidate for bad in _HARVEST_IGNORE_SUBSTRINGS):
                return candidate

    # 2. Parse short toast lines (e.g. `花鳉 ×1`, `获得 蓝鳍鱼`).
    for raw in lines:
        cleaned = _LEADING_PREFIX_RE.sub("", raw)
        cleaned = _TRAILING_QTY_RE.sub("", cleaned)
        cleaned = _NON_NAME_CHARS_RE.sub("", cleaned)
        if not (1 <= len(cleaned) <= 10) or not _CJK_RE.search(cleaned):
            continue
        if any(bad in cleaned for bad in _HARVEST_IGNORE_SUBSTRINGS):
            continue
        return cleaned
    return None


def format_harvest_summary(counts: Counter[str], total_catches: int) -> str:
    """Format caught fish counts into a concise human-readable log summary."""
    if not counts:
        return ""
    body = "、".join(f"{name} ×{cnt}" for name, cnt in counts.most_common())
    named_total = sum(counts.values())
    if total_catches > named_total:
        return f"{body}（未识别名称 ×{total_catches - named_total}）"
    return body


def _refill_stamina_if_needed(
    runtime: Runtime,
    vision: FishingVision,
    frame,
    *,
    auto_food: bool,
    toast_confirmed: bool = False,
) -> tuple[str, int]:
    """Check 0-stamina state and optionally press `Z` (`food`) to refill.

    Returns `(status, meals_used)` where `status` is `"ok"`, `"ate"`, or `"stop"`.
    """
    hud_zero = vision.is_stamina_zero(frame)
    if hud_zero and not toast_confirmed:
        runtime.sleep(0.15)
        if runtime.stopped:
            return ("stop", 0)
        recheck = runtime.capture()
        hud_zero = vision.is_stamina_zero(recheck) or (
            runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=recheck) is not None
        )

    if not toast_confirmed and not hud_zero:
        return ("ok", 0)

    if not auto_food:
        runtime.log("检测到角色体力归零（没有力气），未开启自动补充便携餐食，自动钓鱼安全停止。")
        return ("stop", 0)

    meals_used = 0
    for attempt in range(1, MAX_FOOD_ATTEMPTS + 1):
        if runtime.stopped:
            return ("stop", meals_used)
        runtime.log(
            f"检测到体力归零，按 Z 补充便携餐食（第 {attempt}/{MAX_FOOD_ATTEMPTS} 次）……",
            detail=(attempt > 1),
        )
        runtime.press_key("food", post_delay=1.15)
        meals_used += 1
        if runtime.stopped:
            return ("stop", meals_used)

        after = runtime.capture()
        if hud_zero:
            if not vision.is_stamina_zero(after):
                runtime.sleep(0.35)
                return ("ate", meals_used)
        else:
            # HUD digit was not visible; wait briefly for any fading exhausted toast to clear.
            runtime.sleep(0.55)
            after = runtime.capture()
            if (
                not vision.is_stamina_zero(after)
                and runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=after) is None
            ):
                return ("ate", meals_used)

    runtime.log("连续尝试按 Z 补充便携餐食后仍处于零体力状态（可能餐食已耗尽或未装备），自动钓鱼安全停止。")
    return ("stop", meals_used)


@agent_action("maapetit.fishing")
class FishingAction(CustomAction):
    """Fixed-spot auto-fishing loop for 《星布谷地》."""

    def _record_catch_ocr(
        self,
        runtime: Runtime,
        counts: Counter[str],
        *,
        dialogue_frame=None,
    ) -> str | None:
        if dialogue_frame is not None:
            d_hits = runtime.ocr(roi=DIALOGUE_TEXT_ROI, frame=dialogue_frame)
            name = extract_catch_name(h.text for h in d_hits)
            if name:
                counts[name] += 1
                return name
        toast_frame = runtime.capture()
        t_hits = runtime.ocr(roi=CATCH_TOAST_ROI, frame=toast_frame)
        name = extract_catch_name(h.text for h in t_hits)
        if name:
            counts[name] += 1
            return name
        return None

    def run(self, context, argv):
        runtime = Runtime(context)
        vision = FishingVision()
        detector = DialogueDetector()
        adapter = runtime._foreground_input()

        params = parse_custom_param(argv.custom_action_param)
        max_casts = max(1, min(200, int(params.get("max_casts", 20))))
        cast_hold = max(0.08, min(1.5, float(params.get("cast_hold", 0.35))))
        bite_timeout = max(8.0, min(40.0, float(params.get("bite_timeout", 18.0))))
        reel_timeout = max(15.0, min(60.0, float(params.get("reel_timeout", 45.0))))
        auto_food = bool(params.get("auto_food", True))
        record_harvest = bool(params.get("record_harvest", True))

        if not vision.bite_ready:
            runtime.log("缺少咬钩图标模板 resource/image/fishing/bite_icon.png，无法启动自动钓鱼。")
            return False

        food_note = "，开启零体力自动吃餐食" if auto_food else ""
        runtime.log(
            f"开始定点自动钓鱼（计划 {max_casts} 竿，抛竿蓄力 {cast_hold:.2f}s，咬钩图标 + 红线防断线模式{food_note}）……"
        )
        casts = 0
        catches = 0
        meals_used = 0
        stamina_cast_failures = 0
        harvest_counts: Counter[str] = Counter()
        max_loop_guards = max_casts * 2 + 8
        loop_steps = 0

        try:
            while casts < max_casts and loop_steps < max_loop_guards:
                loop_steps += 1
                idx = casts + 1
                if runtime.stopped:
                    summary = format_harvest_summary(harvest_counts, catches)
                    extra = f"；渔获：{summary}" if summary else ""
                    runtime.log(f"自动钓鱼已手动停止（共抛竿 {casts} 次，完成收竿 {catches} 次{extra}）。")
                    return False

                pre_frame = runtime.capture()
                if runtime.find_text(BAG_FULL_KEYWORDS, frame=pre_frame) is not None:
                    runtime.log("检测到背包已满或钓具状态提示，自动钓鱼安全停止。")
                    break

                # Dismiss any lingering catch/dialogue bubble before checking HUD or casting.
                if detector.detect(pre_frame) is not None:
                    runtime.press_key("skip", post_delay=0.5)
                    pre_frame = runtime.capture()

                # Pre-cast HUD zero-stamina check (fast <0.2ms red `0` topology check).
                stamina_status, delta_meals = _refill_stamina_if_needed(
                    runtime, vision, pre_frame, auto_food=auto_food
                )
                meals_used += delta_meals
                if stamina_status == "stop":
                    break
                if stamina_status == "ate":
                    pre_frame = runtime.capture()

                # ── Stage 1: Cast (or resume if already cast manually) ──────────────
                already_cast = vision.tool_tab_ready and not vision.is_tool_visible(pre_frame, runtime, allow_ocr=True)
                if already_cast:
                    # Guard against starting right on a 0-stamina shake where Tab is momentarily hidden.
                    if runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=pre_frame) is not None:
                        stamina_cast_failures += 1
                        if stamina_cast_failures > MAX_FOOD_ATTEMPTS:
                            runtime.log("连续补充便携餐食后仍处于没有力气状态，自动钓鱼安全停止。")
                            break
                        s_state, d_meals = _refill_stamina_if_needed(
                            runtime, vision, pre_frame, auto_food=auto_food, toast_confirmed=True
                        )
                        meals_used += d_meals
                        if s_state == "stop":
                            break
                        continue
                    runtime.log(f"第 {idx} 竿检测到已处于抛竿状态，直接等待咬钩。", detail=True)
                    casts += 1
                else:
                    adapter.check()
                    _set_left_hold(adapter, True)
                    try:
                        adapter.wait(cast_hold, restore=False)
                    finally:
                        _set_left_hold(adapter, False)

                    # Wait briefly for cast animation to hide the Tab tool badge.
                    cast_confirm_deadline = task_time.monotonic() + 2.2
                    cast_confirmed = not vision.tool_tab_ready
                    exhausted_toast = False
                    check_frame = pre_frame
                    while task_time.monotonic() < cast_confirm_deadline and not runtime.stopped:
                        runtime.sleep(0.12)
                        check_frame = runtime.capture()
                        if vision.is_stamina_zero(check_frame):
                            exhausted_toast = True
                            break
                        if vision.tool_tab_ready and not vision.is_tool_visible(check_frame):
                            # On 0 stamina, Tab briefly hides during the exhausted shake while a center toast pops up.
                            if runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=check_frame) is not None:
                                exhausted_toast = True
                            else:
                                cast_confirmed = True
                            break

                    if runtime.stopped:
                        return False

                    if not exhausted_toast and not cast_confirmed:
                        check_frame = runtime.capture()
                        if (
                            vision.is_stamina_zero(check_frame)
                            or runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=check_frame) is not None
                        ):
                            exhausted_toast = True

                    if exhausted_toast:
                        stamina_cast_failures += 1
                        if stamina_cast_failures > MAX_FOOD_ATTEMPTS:
                            runtime.log("连续补充便携餐食后仍无法抛竿（可能餐食已耗尽或未装备），自动钓鱼安全停止。")
                            break
                        s_state, d_meals = _refill_stamina_if_needed(
                            runtime, vision, check_frame, auto_food=auto_food, toast_confirmed=True
                        )
                        meals_used += d_meals
                        if s_state == "stop":
                            break
                        continue

                    if not cast_confirmed:
                        if runtime.find_text(REJECT_CAST_KEYWORDS, roi=CENTER_TOAST_ROI, frame=check_frame) is not None:
                            runtime.log("当前位置离水面太远或无法抛竿，请靠近水边面向水面后再试。")
                            break
                        casts += 1
                        runtime.log(f"第 {idx} 竿未确认进入钓鱼状态，重试抛竿。", detail=True)
                        runtime.sleep(0.6)
                        continue

                    casts += 1

                # ── Stage 2: Wait for golden hook bite icon ─────────────────────────
                bite_deadline = task_time.monotonic() + bite_timeout
                bite_start = task_time.monotonic()
                bite_hit: BiteHit | None = None
                early_dialogue = False
                cast_cancelled = False
                cancelled_by_stamina = False
                tab_return_streak = 0
                frame = pre_frame

                while task_time.monotonic() < bite_deadline and not runtime.stopped:
                    frame = runtime.capture()

                    hit = vision.detect_bite(frame)
                    if hit is not None:
                        bite_hit = hit
                        break

                    if detector.detect(frame) is not None:
                        early_dialogue = True
                        break

                    # If exhausted toast appeared right after Tab hid (~0.3-1.2s), catch it immediately!
                    if (task_time.monotonic() - bite_start) <= 2.5 and vision.is_stamina_zero(frame):
                        cast_cancelled = True
                        cancelled_by_stamina = True
                        break

                    # If Tab stays visible after cast settled, line was retracted/cancelled.
                    if vision.tool_tab_ready and (task_time.monotonic() - bite_start) >= 1.8:
                        if vision.is_tool_visible(frame):
                            tab_return_streak += 1
                            if tab_return_streak >= 3:
                                cast_cancelled = True
                                if (
                                    vision.is_stamina_zero(frame)
                                    or runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=frame) is not None
                                ):
                                    cancelled_by_stamina = True
                                break
                        else:
                            tab_return_streak = 0

                    runtime.sleep(0.06)

                if runtime.stopped:
                    return False

                if cast_cancelled:
                    if cancelled_by_stamina:
                        casts = max(0, casts - 1)
                        stamina_cast_failures += 1
                        if stamina_cast_failures > MAX_FOOD_ATTEMPTS:
                            runtime.log("连续补充便携餐食后仍无法抛竿（可能餐食已耗尽或未装备），自动钓鱼安全停止。")
                            break
                        s_state, d_meals = _refill_stamina_if_needed(
                            runtime, vision, frame, auto_food=auto_food, toast_confirmed=True
                        )
                        meals_used += d_meals
                        if s_state == "stop":
                            break
                        continue
                    runtime.log(f"第 {idx} 竿状态回到主界面，准备下一竿。", detail=True)
                    runtime.sleep(0.5)
                    continue

                if bite_hit is None and not early_dialogue:
                    stamina_cast_failures = 0
                    runtime.log(f"第 {idx} 竿等待 {bite_timeout:.0f}s 未检测到咬钩图标，收竿重抛。", detail=True)
                    runtime.diagnostic("fishing_bite_timeout", f"第 {idx} 竿等待咬钩超时")
                    adapter.click_mouse(0, seconds=0.08)
                    runtime.sleep(1.0)
                    continue

                # Valid cast confirmed a bite / catch -> reset consecutive stamina failure guard.
                stamina_cast_failures = 0

                # ── Stage 3: Hold Left Mouse to reel + release on red tension line ─
                reel_outcome = "new_catch" if early_dialogue else "timeout"
                red_pauses = 0
                dialogue_catch_frame = frame if early_dialogue else None
                if bite_hit is not None:
                    runtime.log(
                        f"第 {idx} 竿检测到咬钩图标（scale={bite_hit.scale:.2f}, cc={bite_hit.cc_score:.2f}, sq={bite_hit.sq_score:.2f}），按住左键收线。",
                        detail=True,
                    )
                    reel_start = task_time.monotonic()
                    reel_deadline = reel_start + reel_timeout
                    tab_visible_streak = 0
                    red_active = False

                    try:
                        _set_left_hold(adapter, True)
                        while task_time.monotonic() < reel_deadline and not runtime.stopped:
                            frame = runtime.capture()
                            elapsed = task_time.monotonic() - reel_start

                            # Priority 1: New species catch dialogue bubble.
                            if detector.detect(frame) is not None:
                                _set_left_hold(adapter, False)
                                reel_outcome = "new_catch"
                                dialogue_catch_frame = frame
                                break

                            # Priority 2: Bottom-right Tab icon returns -> fish caught / reel finished.
                            if vision.tool_tab_ready and elapsed >= 1.0:
                                if vision.is_tool_visible(frame):
                                    tab_visible_streak += 1
                                    if tab_visible_streak >= 2:
                                        _set_left_hold(adapter, False)
                                        reel_outcome = "caught"
                                        break
                                else:
                                    tab_visible_streak = 0

                            # Priority 3: Red tension line anti-snap protection.
                            if vision.has_red_line(frame):
                                _set_left_hold(adapter, False)
                                if not red_active:
                                    red_active = True
                                    red_pauses += 1
                                runtime.sleep(0.10)
                            else:
                                red_active = False
                                _set_left_hold(adapter, True)
                                runtime.sleep(0.06)
                    finally:
                        _set_left_hold(adapter, False)

                if runtime.stopped:
                    return False

                # ── Stage 4: Settle / dismiss new-catch dialogue & record harvest ──
                if reel_outcome == "new_catch":
                    catches += 1
                    caught_name = (
                        self._record_catch_ocr(runtime, harvest_counts, dialogue_frame=dialogue_catch_frame)
                        if record_harvest
                        else None
                    )
                    name_tag = f"「{caught_name}」" if caught_name else ""
                    runtime.log(
                        f"第 {idx} 竿触发新图鉴/渔获气泡{name_tag}（红线松手 {red_pauses} 次），自动关闭气泡。",
                        detail=True,
                    )
                    for _ in range(8):
                        if runtime.stopped:
                            return False
                        runtime.press_key("skip", post_delay=0.45)
                        after = runtime.capture()
                        if vision.tool_tab_ready and vision.is_tool_visible(after):
                            break
                        if detector.detect(after) is None:
                            runtime.sleep(0.35)
                            break
                    if record_harvest and caught_name is None:
                        self._record_catch_ocr(runtime, harvest_counts)
                elif reel_outcome == "caught":
                    catches += 1
                    caught_name = None
                    if record_harvest:
                        runtime.sleep(0.25)
                        caught_name = self._record_catch_ocr(runtime, harvest_counts)
                    name_tag = f"（{caught_name}）" if caught_name else ""
                    runtime.log(f"第 {idx} 竿成功收竿{name_tag}（红线松手 {red_pauses} 次）。", detail=True)
                else:
                    runtime.log(f"第 {idx} 竿收线超过 {reel_timeout:.0f}s，已安全松开左键。", detail=True)
                    runtime.diagnostic("fishing_reel_timeout", f"第 {idx} 竿收线超时（红线松手 {red_pauses} 次）")

                runtime.sleep(0.55 if (reel_outcome == "caught" and record_harvest) else 0.65)
        finally:
            adapter.release()

        meal_note = f"，补充餐食 {meals_used} 次" if meals_used > 0 else ""
        harvest_summary = format_harvest_summary(harvest_counts, catches)
        harvest_note = f"；渔获统计：{harvest_summary}" if harvest_summary else ""
        runtime.log(f"定点自动钓鱼结束：共抛竿 {casts} 次，完成收竿 {catches} 次{meal_note}{harvest_note}。")
        return True
