"""Single-pass neighbor visits. A gift submission is never retried."""

from __future__ import annotations

import sys
from functools import lru_cache

import cv2
import numpy as np
from maa.custom_action import CustomAction

from maapetit.agent.action import npc_chat as chat
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.daily.catalog import KNOWN_RESIDENT_NAMES, resident_name_candidates
from maapetit.agent.daily.runtime import RESOURCE
from maapetit.agent.game_view import (
    click_natural,
    horizontal_scale_of,
    scale_vertical_roi,
)
from maapetit.agent.navigation import beacon_nav as nav
from maapetit.agent.navigation import map_session as maps
from maapetit.agent.registration import agent_action
from maapetit.agent.task_control import task_time

FENCE = "旷野木栅栏"
EXCLUDED = frozenset(("墨尔斯", "格连", "艾莎莎尼", "莫白", "鹊可"))
GIFT_CHOICES = (
    "这礼物请收下",
    "有礼物送你",
    "送礼物请收下",
    "礼物请收下",
    "送礼物",
    "送礼",
    "赠礼",
    "送你礼物",
)


@lru_cache(maxsize=24)
def _template(key, scale):
    path = RESOURCE / "image" / "npc_visit" / f"{key}.png"
    gray = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    return cv2.resize(gray, None, fx=1, fy=scale, interpolation=cv2.INTER_AREA)


def _match(frame, key, roi, minimum=0.84, *, scale=1.0):
    anchor = 0 if key in ("panel", "category") else 360
    x, y, w, h = scale_vertical_roi(roi, scale, anchor_y=anchor, pad_y=6)
    crop = cv2.cvtColor(frame[y : y + h, x : x + w, :3], cv2.COLOR_BGR2GRAY)
    ref = _template(key, scale)
    _, score, _, pos = cv2.minMaxLoc(cv2.matchTemplate(crop, ref, cv2.TM_CCOEFF_NORMED))
    if score >= minimum:
        return (x + pos[0], y + pos[1], ref.shape[1], ref.shape[0])
    return None


def _scan_neighbors(runtime):
    aliases = {}
    for name in KNOWN_RESIDENT_NAMES:
        if not EXCLUDED.isdisjoint(resident_name_candidates(name)):
            continue
        for spelling in resident_name_candidates(name):
            aliases.setdefault(chat._compact_text(spelling), name)
    targets = []
    if not maps.open_map(runtime):
        return []
    try:
        scale = horizontal_scale_of(runtime)
        tab = maps.switch_map_category_tab(runtime, "友邻", horizontal_scale=scale)
        if not tab.clicked or tab.detected_category not in (None, "友邻"):
            return []
        frame = runtime.capture()
        for x in maps.MAP_PORTRAIT_XS:
            if runtime.stopped:
                return []
            if not maps.slot_has_portrait(frame, x, horizontal_scale=scale):
                continue
            if not click_natural(runtime, x, maps.MAP_PORTRAIT_Y, post_delay=0.55):
                continue
            frame = runtime.capture()
            hits = runtime.ocr(frame=frame, roi=maps.MAP_SELECTED_NAME_ROI)
            names = {
                aliases[chat._compact_text(h.text)] for h in hits if chat._compact_text(h.text) in aliases
            }
            if len(names) == 1:
                name = names.pop()
                if name not in targets:
                    targets.append(name)
    finally:
        if not runtime.stopped:
            maps.close_map_safe(runtime)
    return targets


def _visit(runtime, detector, navigator, config, mode):
    clock = task_time.monotonic

    def nearby():
        return chat._try_open_nearby_dialogue(
            runtime,
            navigator,
            detector,
            config.target_candidates,
            wait_s=config.reacquire_wait_s,
            clock=clock,
        )

    status = nearby()
    if status == "not_found" and config.nav_mode == "auto" and not runtime.stopped:
        if not chat._track_and_navigate(
            runtime, navigator, nav.start_map_tracking, config, canceler=nav.cancel_map_tracking
        ):
            return False, "寻路失败"
        status = nearby()
    if status != "in_dialogue" or runtime.stopped:
        return False, "未进入目标对话"
    chatted = False
    if mode != "gift":
        progress = chat._run_dialogue_session(
            runtime,
            detector,
            config,
            completed_rounds=0,
            consecutive_unavailable=0,
            clock=clock,
            hold_menu=mode == "both",
        )
        chatted = progress.completed_rounds == 1
        if mode == "chat" or runtime.stopped or (progress.exit_reason and not chatted):
            return chatted, progress.exit_reason or ("闲聊完成" if chatted else "无法闲聊")
        # Some chats close the menu. Reacquire locally without another trip.
        if nearby() != "in_dialogue":
            return False, "原地未能重新对话，跳过送礼"
    sent, reason = _give_gift(runtime, detector, config, FENCE, clock)
    if mode == "both" and not chatted:
        return False, "闲聊不可用，" + reason
    return sent, reason


@agent_action("maapetit.npc_visit")
class NpcVisitAction(CustomAction):
    def run(self, context, argv):
        from maapetit.agent.daily.exploration import DialogueDetector
        from maapetit.agent.daily.runtime import Runtime

        runtime = Runtime(context, allow_background=False)
        try:
            params = dict(parse_custom_param(argv.custom_action_param), max_rounds=1)
            mode = params.get("visit_mode", "chat")
            if mode not in ("chat", "gift", "both"):
                raise ValueError("未知友邻任务")
            cfg = chat.parse_npc_chat_params(params)
            batch = params.get("target_mode") == "all"
            if batch and cfg.nav_mode != "auto":
                raise ValueError("所有友邻需要自动定位")
        except ValueError as err:
            runtime.log(f"【友邻任务】{err}")
            return False
        detector = DialogueDetector(
            vertical_scale_fn=lambda: runtime.capture_vertical_scale,
            horizontal_scale_fn=lambda: runtime.capture_horizontal_scale,
        )
        navigator = nav.BeaconNavigator(runtime)
        targets = _scan_neighbors(runtime) if batch else [cfg.target_name]
        if not targets:
            runtime.log("【友邻任务】未识别到可访问的友邻")
            return False
        completed = 0
        for i, name in enumerate(targets, 1):
            if runtime.stopped or (batch and not chat._is_main_hud_safe(runtime, runtime.capture())):
                return False
            if batch:
                cfg = chat.parse_npc_chat_params(dict(params, target_mode=name, custom_name=""))
            ok, reason = _visit(runtime, detector, navigator, cfg, mode)
            runtime.log(f"【友邻任务】{i}/{len(targets)} {name} · {reason}")
            completed += int(ok)
            if runtime.stopped:
                return False
            if not chat._is_main_hud_safe(runtime, runtime.capture()):
                chat._wait_dialogue_exit(runtime, detector, clock=task_time.monotonic, timeout_s=12)
        runtime.log(f"【友邻任务】完成 {completed}/{len(targets)}")
        return completed > 0 and not runtime.stopped


def _give_gift(runtime, detector, config, gift, clock) -> tuple[bool, str]:
    """After submission, only advance dialogue or leave. Never return to item selection."""

    if gift != FENCE:
        return False, "不支持该礼物"
    deadline = clock() + 90
    stage = "入口"
    verified = submenu = tab_clicked = selected = False
    previous = last_grid = None
    direction, still, scrolls = -120, 0, 0
    menu_misses = advances = skips = exits = 0
    confirmed = replied = False
    select_until = 0.0
    scale = 1.0

    def match(key, roi, minimum=0.84):
        return _match(frame, key, roi, minimum, scale=scale)

    names = {chat._compact_text(n) for n in config.target_candidates}

    def read(roi):
        return "".join(
            chat._compact_text(h.text)
            for h in runtime.ocr(
                frame=frame, roi=scale_vertical_roi(roi, scale, anchor_y=0 if roi[1] < 50 else 360, pad_y=5)
            )
        )

    def tap(box):
        return not runtime.stopped and runtime.click_box(box, post_delay=0.8) is not False

    while not runtime.stopped and clock() < deadline:
        runtime.sleep(0.28)
        if runtime.stopped:
            break
        frame = runtime.capture()
        scale, hs = chat._runtime_scales(runtime)
        if frame.shape[:2] != (720, 1280) or hs < 0.999:
            return False, "需要 1280×720 标准化画面"
        if stage == "入口":
            state = chat._inspect_frame(runtime, detector, frame)
            status, _ = chat._check_dialogue_speaker(runtime, frame, config.target_candidates)
            if status == "other":
                return False, "友邻不匹配"
            if not state.in_dialogue:
                verified = False
                continue
            verified |= status == "match"
            if not verified:
                continue
            choices = {
                chat._reply_key(c.text).replace("，", "").replace(",", ""): c.box for c in state.choices
            }
            box = next((choices[t] for t in GIFT_CHOICES if t in choices), None)
            box = box or match("second", (790, 55, 475, 430))
            if box:
                stage = "等待赠礼界面"
                advances = 0
            elif not submenu:
                box = next((c.box for c in state.choices if chat._is_submenu_text(c.text)), None)
                box = box or match("first", (790, 55, 475, 430))
                submenu = bool(box)
            if not box and choices and any(chat._is_exit_text(c.text) for c in state.choices):
                menu_misses += 1
                if menu_misses >= 4:
                    return False, "当前菜单无送礼选项"
            if box:
                if not tap(box):
                    break
            elif (
                state.has_bubble
                and not state.waiting_dots
                and not state.pills
                and not state.choices
                and not runtime.stopped
            ):
                runtime.press_key("skip", post_delay=chat.SKIP_POST_DELAY_S)
            continue

        panel = match("panel", (45, 0, 150, 80), 0.76)
        if stage == "核验":
            if panel:
                continue
            state = chat._inspect_frame(runtime, detector, frame)
            if state.in_dialogue:
                speaker, _ = chat._check_dialogue_speaker(runtime, frame, config.target_candidates)
                if speaker == "other":
                    return False, "赠送后对话对象改变，已停止"
                replied |= speaker == "match"
                if runtime.stopped:
                    break
                if state.pills or state.choices:
                    leave = next((c for c in state.choices if chat._is_exit_text(c.text)), None)
                    if leave and exits < 3:
                        if not tap(leave.box):
                            break
                        exits += 1
                elif state.has_bubble and not state.waiting_dots and skips < 8:
                    runtime.press_key("skip", post_delay=0.85)
                    skips += 1
                continue
            if not confirmed:
                confirmed = any(k in read((230, 100, 820, 500)) for k in ("赠送成功", "送礼成功"))
            if (confirmed or replied) and chat._is_main_hud_safe(runtime, frame):
                return (
                    True,
                    "赠送成功，已返回大世界" if confirmed else "已完成赠送操作并退出对白，未检测到成功提示",
                )
            continue
        if not panel:
            previous = None
            if "已达上限" in read((160, 120, 960, 500)):
                return False, "今日送礼已达上限"
            if stage == "等待赠礼界面" and advances < 3:
                state = chat._inspect_frame(runtime, detector, frame)
                if state.has_bubble and not state.waiting_dots and not state.pills and not state.choices:
                    status, _ = chat._check_dialogue_speaker(runtime, frame, config.target_candidates)
                    if status == "other":
                        return False, "过渡对白的友邻不匹配"
                    if not runtime.stopped:
                        runtime.press_key("skip", post_delay=0.85)
                        advances += 1
            continue
        if stage == "等待赠礼界面":
            stage = "家具"
            deadline = clock() + 90
        header = read((72, 12, 345, 50)).replace("：", ":")
        if not header.startswith("赠礼") or header[2:].lstrip(":") not in names:
            return False, "无法核对赠礼对象"
        if not match("category", (883, 0, 155, 50), 0.78):
            previous = None
            if not tab_clicked and not selected:
                if not tap(scale_vertical_roi((1206, 432, 32, 30), scale, anchor_y=360)):
                    break
                tab_clicked = True
            continue
        stage = "选择旷野木栅栏"
        button = match("give", (590, 415, 295, 120))
        if button and match("preview", (590, 45, 300, 166), 0.91):
            label = read((636, 199, 205, 49))
            if label != gift:
                return False, "详情名称不匹配，取消赠送"
            if not match("title", (630, 190, 215, 65), 0.91):
                previous = None
                continue
            if previous == button:
                if not tap(button):
                    break
                stage = "核验"
                deadline = clock() + 25
                replied = confirmed = False
                exits = skips = 0
            previous = button
            continue
        previous = None
        if selected:
            if clock() > select_until:
                return False, "物品详情未通过核验"
            continue
        icon = match("icon", (885, 53, 300, 590), 0.82)
        if icon:
            if not tap(icon):
                break
            selected = True
            select_until = clock() + 5
            continue
        grid = frame[65:630:4, 901:1175:4, :3].astype("int16")
        still = still + 1 if last_grid is not None and np.abs(grid - last_grid).mean() < 2 else 0
        if (direction < 0 and scrolls >= 30) or (direction > 0 and still >= 4):
            if direction > 0:
                return False, "家具栏未找到旷野木栅栏"
            direction, still = 120, 0
        last_grid = grid
        if scrolls >= 100 or runtime.stopped:
            break

        if sys.platform == "win32":
            # Keep the pointer inside the item grid for each wheel tick.
            if not runtime.scroll_in_place(1020, 365, dy=direction, steps=6 if direction < 0 else 2):
                return False, "家具列表鼠标定位或滚动失败，已停止"
            runtime.sleep(0.6)
        elif (
            runtime.scroll(1020, 365, dy=direction, steps=6 if direction < 0 else 2, post_delay=0.6) is False
        ):
            break
        scrolls += 1
    if stage == "核验":
        return False, "已点击赠送，结果未确认，勿重复运行"
    return False, stage + "未完成，已停止"
