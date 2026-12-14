"""Open the multiplayer Star Code panel and submit exactly one requested visit."""
from __future__ import annotations

from functools import lru_cache
import re
import unicodedata

import cv2
import numpy as np

from maapetit.agent.daily.runtime import Runtime, RESOURCE
from maapetit.agent.img_types import Frame
from maapetit.agent.star_clipboard import TextClipboard
from maapetit.agent.task_control import active_session, task_time
from maapetit.agent.visit_status import has_visit_skip_prompt, star_visit_rejection, visit_status_text

type Point = tuple[int, int]


def normalize_code(value: object) -> str:
    if not isinstance(value, str):
        return ""
    code = unicodedata.normalize("NFKC", value).strip()
    if not re.fullmatch(r"[a-zA-Z0-9]{8}", code) or code.isdigit():
        return ""
    return code.upper()


@lru_cache(maxsize=4)
def _template(name: str) -> Frame:
    path = RESOURCE / "image/ui" / (name + ".png")
    return cv2.imdecode(np.fromfile(str(path), np.uint8), cv2.IMREAD_GRAYSCALE)


def match(gray: Frame, name: str, roi: tuple[int, int, int, int], *, invert: bool = False) -> Point | None:
    x, y, w, h = roi
    crop = gray[y:y+h, x:x+w]
    best, point = .76, None
    for sy in (1., .90):
        for sx in ((1., .76) if sy == 1. else (1.,)):
            pattern = cv2.resize(_template(name), None, fx=sx, fy=sy)
            ph, pw = pattern.shape
            if h < ph or w < pw:
                continue
            scores = cv2.matchTemplate(crop, pattern, cv2.TM_CCOEFF_NORMED)
            _, score, _, (dx, dy) = cv2.minMaxLoc(np.abs(scores) if invert else scores)
            if score > best:
                best, point = score, (x + dx + pw // 2, y + dy + ph // 2)
    return point


def panel(frame: Frame) -> tuple[Point, Point] | None:
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    paste = match(gray, "star_code_paste", (745, 277, 207, 125))
    visit = match(gray, "star_code_visit", (535, 427, 210, 115), invert=True)
    if paste and visit and abs(visit[0] - 656) < 14 and match(gray, "star_code_use", (424, 115, 227, 126)):
        return paste, (640, visit[1])
    return None


def filled_cells(frame: Frame, paste: Point, visit: Point) -> int:
    # Eight evenly spaced slots relative to the paste icon, with a wider centre gap.
    # Inspect ink, not text: never forward the entered code to framework OCR/logs.
    sx = (paste[0] - visit[0]) / 220
    sy = (visit[1] - paste[1]) / 148
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    count = 0
    for dx in (-135, -98, -62, -25, 19, 55, 92, 128):
        x, y = visit[0] + round(dx * sx), paste[1]
        w, h = round(14 * sx), round(17 * sy)
        tile = gray[y-h:y+h, x-w:x+w]
        count += int(np.count_nonzero(tile < 145) > 12)
    return count


def open_panel(rt: Runtime) -> Frame | None:
    # Glen Shop's multiplayer path, but never select My Star Code or change access.
    stage = 0
    for _ in range(10):
        if rt.stopped:
            return None
        frame = rt.capture()
        if panel(frame):
            return frame
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        tab = match(gray, "star_code_use", (424, 115, 227, 126), invert=True)
        if tab and stage < 3:
            if not rt.click(*tab):
                return None
            stage = 3
            continue
        if stage < 2:
            entry = rt.find_text(("星空码", "星旅码"), roi=(0, 400, 490, 320), frame=frame, exact=True)
            if entry and entry.score >= .80:
                if not rt.click_box(entry.box):
                    return None
                stage = 2
                continue
            if stage == 0:
                icon = match(gray, "multiplayer_entry", (0, 0, 300, 155))
                if icon:
                    if not rt.click(*icon, hold_alt=True):
                        return None
                    stage = 1
                    continue
        rt.sleep(.25)
    return None


def visit_by_star_code(runtime: Runtime, star_code: str) -> bool:
    """Submit a single visit from the world, multiplayer menu or empty code panel.

    True means the arrival animation was detected and skipped or the return
    HUD was observed twice. It does not guarantee the world has finished loading.
    TaskStopped propagates after clipboard and foreground state cleanup.
    """
    background = runtime.allow_background
    session = active_session()
    runtime.allow_background = False
    try:
        return _submit_visit(runtime, star_code)
    finally:
        runtime.allow_background = background
        if session is not None:
            # A failed caller must not attach the private panel to diagnostics.
            session.evidence.release_frame()
            session.set_allow_background(background)


def _submit_visit(rt: Runtime, value: str) -> bool:
    code = normalize_code(value)
    if not code:
        rt.log("请填写 8 位星空码（仅字母和数字，至少一个字母）。")
        return False
    frame = open_panel(rt)
    buttons = panel(frame) if frame is not None else None
    if buttons is None or frame is None:
        rt.log("未找到「使用星空码」，请打开该面板后重试。")
        return False
    paste, target = buttons
    if filled_cells(frame, paste, target):
        rt.log("星空码输入框已有内容，请先清空后重试。")
        return False
    x, y = target
    before = frame[y-9:y+9, x-18:x+18].astype(np.float32)
    try:
        clipboard = TextClipboard()
        with clipboard.borrow(code) as sequence:
            if rt.stopped or not rt.click(*paste, post_delay=.32):
                return False
            for _ in range(7):
                if rt.stopped:
                    return False
                current = rt.capture()
                controls = panel(current)
                if controls and filled_cells(current, *controls) == 8:
                    x, y = controls[1]
                    # Disabled is grey. Require a real visual state change before submitting.
                    if np.mean(np.abs(current[y-9:y+9, x-18:x+18] - before)) > 18:
                        break
                rt.sleep(.16)
            else:
                rt.log("未确认 8 格均已填入且拜访按钮已启用，未发起拜访。")
                return False
            with clipboard.opened():
                if not clipboard.owned(sequence, code):
                    rt.log("粘贴期间剪贴板发生变化，已取消拜访。")
                    return False
    except OSError:
        rt.log("无法安全使用或恢复剪贴板，请检查剪贴板内容并重新打开空白输入面板。")
        return False
    if rt.stopped:
        return False
    final = rt.capture()
    if (controls is None or panel(final) != controls or filled_cells(final, *controls) != 8
            or np.mean(np.abs(final[y-9:y+9, x-18:x+18] - before)) <= 18 or rt.stopped):
        rt.log("拜访面板已变化，未发起拜访。")
        return False
    if not rt.click(x, y, post_delay=0.0):
        return False
    return _wait_for_arrival(rt)


def _wait_for_arrival(rt: Runtime, *, timeout: float = 90.0) -> bool:
    """Observe the one submitted request. Never resend or confirm unknown dialogs."""
    deadline = task_time.monotonic() + timeout
    pending = False
    home_frames = 0
    while not rt.stopped:
        frame = rt.capture()
        # Mask the full code row (including scaled layouts) before invoking Maa OCR.
        # Toasts, the skip prompt and the return-home HUD are above this band.
        safe = frame.copy()
        safe[280:406, 365:930] = 0
        labels = [("".join(hit.text.split()), hit) for hit in rt.ocr(frame=safe) if hit.score >= .65]
        if rt.stopped:
            return False
        text = visit_status_text(labels)
        reason = star_visit_rejection(text)
        if reason:
            rt.log(f"星空码拜访失败：{reason}，不重复请求。")
            return False
        if not pending and re.search(r"(?:访问|拜访)请求已(?:发出|发送)|已发送(?:访问|拜访)请求", text):
            pending = True
            rt.log("星空码拜访：请求已发出，等待对方回应。")
        if panel(frame) is None:
            if has_visit_skip_prompt(labels):
                if not rt.press_key("Esc", post_delay=.65) or rt.stopped:
                    return False
                rt.log("星空码拜访：已识别到达动画并跳过。")
                return True
            # Some visits may go straight to the destination without a visible cutscene.
            home = any(label == "回家" and 740 <= hit.center[0] < 895 and 43 <= hit.center[1] < 100
                       for label, hit in labels)
            home_frames = home_frames + 1 if home else 0
            if home_frames >= 2:
                rt.log("星空码拜访：已连续识别到回家入口。")
                return True
        else:
            home_frames = 0
        remaining = deadline - task_time.monotonic()
        if remaining <= 0:
            rt.log("星空码拜访：等待结果超时，未确认到达。请检查游戏提示，不重复请求。")
            return False
        rt.sleep(min(.30, remaining))
    return False
