"""Registration, matchmaking and reward collection around the shared rhythm player."""
from __future__ import annotations

import re
import time
from collections.abc import Sequence
from pathlib import Path

import cv2
import numpy as np

from maapetit.agent import diagnostics
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.daily.runtime import OCRHit, RESOURCE, Runtime
from maapetit.agent.game_view import panel_point
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.controller import relative_camera
from maapetit.agent.rhythm_vision import RhythmVision, run_rhythm_session
from maapetit.agent.runtime_paths import data_directory
from maapetit.agent.task_control import FocusLost, active_session, task_time
from maapetit.agent.zh_text import normalize_zh_ocr
from maapetit.paths import app_root


def parse_settings(payload: object) -> tuple[int, int]:
    params = parse_custom_param(payload)

    def positive(value: object) -> int:
        if not re.fullmatch(r"[1-9][0-9]{0,3}", str(value)):
            raise ValueError("Expected an integer from 1 to 9999")
        return int(str(value))

    return positive(params.get("rounds", 2)), positive(params.get("interval", 60))


class Screen:
    """Search the same OCR pass for a label within its portion of the screen."""

    def __init__(self, runtime: Runtime, hits: Sequence[OCRHit]):
        self.runtime = runtime
        self.labels = [(normalize_zh_ocr("".join(hit.text.split())), hit) for hit in hits]

    def find(self, pattern: str, roi: tuple[int, int, int, int], *, hud: bool = False) -> OCRHit | None:
        x, y, w, h = self.runtime.hud_roi(roi) if hud else self.runtime.anchor_roi(roi)
        for label, hit in self.labels:
            cx, cy = hit.center
            if x <= cx < x+w and y <= cy < y+h and re.search(pattern, label):
                return hit
        return None

    def seats(self) -> int | None:
        hit = self.find(r"[1-4][/／]4", (0, 0, 330, 80))
        match = re.search(r"([1-4])[/／]4", "".join(hit.text.split())) if hit else None
        return int(match[1]) if match else None

    def queue_badge(self) -> OCRHit | None:
        return self.find(r"匹配中[1-4][/／]4", (0, 0, 330, 80))

    def queued(self) -> bool:
        return (self.seats() is not None
                or bool(self.find("退出匹配", (0, 490, 300, 180)))
                or bool(self.find("^提前开始$", (190, 500, 280, 155))))

    def early_vote(self) -> OCRHit | None:
        return self.find("是否提前开始", (840, 110, 300, 200), hud=True)

    def result(self) -> bool:
        return bool(self.find("本场奖励", (470, 365, 480, 125))
                    and self.find("总成绩|本场排名", (230, 240, 560, 240)))

    def world(self) -> bool:
        return bool(self.find("^Esc$", (0, 0, 120, 90))
                    and self.find("^Tab$", (1100, 510, 180, 180)))


class SignupTargets:
    """Find the host on stage or the illustrated sign from the stage and plaza."""

    def __init__(self):
        self.body_patch: Frame | None = None
        self.body_origin = (0, 0)
        self.body_misses = 0
        self.sizes: list[Frame] = []
        for filename in ("signup_sign.png", "signup_sign_stage.png", "signup_sign_plaza.png", "stage_host.png"):
            path = RESOURCE / "image" / "rhythm" / filename
            source = cv2.imdecode(np.fromfile(str(path), dtype=np.uint8), cv2.IMREAD_COLOR)
            for width in (12, 15, 19, 24, 30, 38, 48, 60, 76, 96, 120):
                height = round(width * source.shape[0] / source.shape[1])
                self.sizes.append(cv2.resize(source, (width, height), interpolation=cv2.INTER_AREA))

    @staticmethod
    def _host_head(scene: Frame) -> tuple[tuple[int, int, int, int] | None, float]:
        # The back of the pink head and the purple ears remain visible when
        # looking away from the stage screen. Reject isolated pink costumes.
        hsv = cv2.cvtColor(scene, cv2.COLOR_BGR2HSV)
        head = cv2.inRange(hsv, np.array([148, 80, 95]), np.array([160, 235, 255]))
        ears = cv2.inRange(hsv, np.array([126, 105, 75]), np.array([148, 255, 255]))
        best = 0.0
        box = None
        for x, y, w, h, area in cv2.connectedComponentsWithStats(head)[2][1:]:
            if not (16 <= w < 112 and 0.62*h < w < 2*h and 65 < y < 240):
                continue
            if area < 0.48*w*h:
                continue
            band = ears[max(0, y-h):y, x:x+w]
            ear_fraction = cv2.countNonZero(band) / (w*h)
            if ear_fraction >= 0.075:
                score = float(area / (w*h) * min(1.0, ear_fraction / 0.2))
                if score > best:
                    best = score
                    box = int(x), int(y), int(w), int(h)
        return box, best

    def locate(self, frame: Frame) -> tuple[float | None, float]:
        # Return horizontal error as a fraction of screen width; retain perspective cues.
        scene = cv2.resize(frame, (640, 360), interpolation=cv2.INTER_AREA)[:270]
        head, coverage = self._host_head(scene)
        if head is not None:
            x, y, w, h = head
            cx = x + w // 2
            top = y + round(1.2 * h)
            height = round(0.4 * h)
            self.body_patch = None
            # The hat can hide the ears while the costume is still visible.
            # Only learn from a clear head, never from a tracked patch.
            if coverage >= 0.45 and top + height <= scene.shape[0]:
                patch = scene[top:top + height, cx-w//5:cx+w//5]
                self.body_patch = patch.copy() if patch.std(axis=(0, 1)).max() >= 18 else None
                self.body_origin = cx, top
                self.body_misses = 0
            return cx / 640 - 0.5, coverage
        if self.body_patch is not None and self.body_misses < 2:
            self.body_misses += 1
            cx, top = self.body_origin
            ph, pw = self.body_patch.shape[:2]
            left, upper = max(0, cx - 150), max(0, top - 25)
            region = scene[upper:top + ph + 25, left:cx + 150]
            scores = cv2.matchTemplate(region, self.body_patch, cv2.TM_CCOEFF_NORMED)
            _, confidence, _, (x, _) = cv2.minMaxLoc(scores)
            if confidence >= 0.78:
                return (left + x + pw / 2) / 640 - 0.5, confidence
            return None, confidence
        best = 0.0
        offset = None
        for template in self.sizes:
            scores = cv2.matchTemplate(scene, template, cv2.TM_CCOEFF_NORMED)
            _, score, _, (x, _) = cv2.minMaxLoc(scores)
            if score > best:
                best = score
                offset = (x + template.shape[1] / 2) / 640 - 0.5
        return (offset if best > 0.77 else None), best


def selected(frame: Frame, hit: OCRHit) -> bool:
    """The active track and difficulty have a yellow background behind the lettering."""
    x, y, w, h = hit.box
    region = frame[y:y+h, x:x+w]
    if not region.size:
        return False
    hsv = cv2.cvtColor(region, cv2.COLOR_BGR2HSV)
    yellow = cv2.inRange(hsv, np.array([12, 60, 75]), np.array([41, 255, 255]))
    return cv2.countNonZero(yellow) > yellow.size * 0.38


class RhythmChallenge(Runtime):
    _trace_dir: Path | None = None
    _trace_index = 0
    _last_event = ""
    _last_trace = 0.0

    def _trace(self, event: str, frame: Frame, *, repeat: float = 5.0) -> None:
        """Keep a local, bounded history outside the timing-sensitive player."""
        if self._trace_dir is None:
            return
        now = time.monotonic()
        if event == self._last_event and now - self._last_trace < repeat:
            return
        self._last_event = event
        self._last_trace = now
        self._trace_index += 1
        name = f"{self._trace_index % 60:02d}.jpg"
        try:
            clean, _ = diagnostics.diagnostic_image(frame, full_frame=True)
            ok, encoded = cv2.imencode(".jpg", clean, [cv2.IMWRITE_JPEG_QUALITY, 90])
            if not ok:
                raise OSError("JPEG 编码失败")
            (self._trace_dir / name).write_bytes(encoded.tobytes())
            self.log(f"节奏挑战调试 #{self._trace_index} {name} {event}", detail=True)
        except (OSError, cv2.error) as error:
            self._trace_dir = None
            self.log(f"节奏挑战截图已停用：{error}")

    def run_challenges(self, rounds: int, interval: int) -> bool:
        trace_dir = data_directory(app_root()) / "debug" / "rhythm"
        if (trace_dir / "enabled").is_file():
            self._trace_dir = trace_dir
            self.log("节奏挑战调试已开启，debug/rhythm 保留最近 60 张脱敏截图。")
        vision = RhythmVision(vertical_scale_fn=lambda: self.capture_vertical_scale)
        if not vision.ready:
            self.log("缺少节奏挑战演奏模板。")
            return False
        targets = SignupTargets()
        completed = 0
        started = task_time.monotonic()
        self.log(f"计划完成 {rounds} 场节奏挑战，未满员时每 {interval} 秒尝试提前开始。")
        for index in range(rounds):
            round_start = task_time.monotonic()
            self.log(f"节奏挑战 {index + 1}/{rounds}：正在报名。")
            if not self._signup(targets, vision, first=index == 0):
                self.log("报名超时，请检查角色位置、报名交互提示或选曲界面。")
                break
            if not self._match_and_play(vision, interval):
                break
            if not self._settle():
                self.log("未能确认结算页已关闭，本场未计数。")
                break
            completed += 1
            duration = int(task_time.monotonic() - round_start)
            self.log(f"已关闭节奏挑战结算页，完成 {completed}/{rounds} 场，本场用时 {duration} 秒。")
        minutes, seconds = divmod(int(task_time.monotonic() - started), 60)
        self.log(f"节奏挑战共完成 {completed} 场，用时 {minutes} 分 {seconds} 秒。")
        return completed == rounds

    def _signup(self, targets: SignupTargets, vision: RhythmVision, *, first: bool) -> bool:
        self._last_target_side = None
        self._search_dx = 150
        self._approach_margin = 0.13
        self._widened_view = False
        targets.body_patch = None
        submitted_at: float | None = None
        deadline = task_time.monotonic() + (45 if first else 100)
        while task_time.monotonic() < deadline and not self.stopped:
            frame = self.capture()
            # The fourth player can go directly from the join dialog to the
            # stage without a single frame of the matchmaking panel.
            if vision.detect_banner(frame) or vision.detect_banner(cv2.convertScaleAbs(frame, alpha=1.35)):
                self.log("已直接进入演奏。")
                return True
            screen = Screen(self, self.ocr(frame=frame))
            if screen.queued():
                self._trace("已进入匹配", frame)
                self.log("已进入匹配，等待队友。")
                return True
            if screen.early_vote():
                return True
            if screen.find("主持人阿莱|记住我的动作|正式挑战时间到", (350, 140, 580, 250)):
                self._trace("已进入舞台开场", frame)
                self.log("已进入舞台，等待演奏提示。")
                return True
            if self._accept_prompt(screen):
                submitted_at = task_time.monotonic()
                continue
            speaker = screen.find("阿莱代班站牌|^阿莱$", (265, 445, 350, 100))
            if speaker:
                choice = screen.find("^(报名参赛|直接加入|加入)$", (825, 170, 360, 340))
                if choice:
                    self._trace(f"对话选项 {choice.text} {choice.center}", frame)
                    if "加入" in choice.text:
                        self.log("正在加入已有队伍。")
                        if self.click_box(choice.box):
                            submitted_at = task_time.monotonic()
                    else:
                        self.click_box(choice.box)
                elif submitted_at is None:
                    self._trace("推进报名对话", frame)
                    self.click_panel(600, 600)
            elif screen.find("选择街舞音乐", (0, 0, 300, 100)):
                if self._select_song(frame, screen):
                    submitted_at = task_time.monotonic()
            else:
                prompt = screen.find("^(报名|阿莱)$", (840, 320, 300, 205))
                # The world interaction can briefly reappear before the
                # matchmaking panel has finished loading.
                if prompt and (submitted_at is None or task_time.monotonic() - submitted_at >= 2):
                    self._trace(f"交互 {prompt.text} {prompt.center}", frame)
                    self.press_key("interact")
                    submitted_at = None
                elif submitted_at is None and not first and (screen.world() or self.ui.is_main_hud(frame)):
                    self._approach_target(targets, frame)
                else:
                    self._trace("等待报名提示或对话", frame)
            self.sleep(0.25)
        return False

    def _approach_target(self, targets: SignupTargets, frame: Frame) -> None:
        # Do not assume a fixed slot, facing direction or a successful previous step.
        # Sweep in place until a target is visible; recheck after every input.
        offset, score = targets.locate(frame)
        self._foreground_guard(require_foreground=True)
        session = active_session()
        if session and session.generation != self._viewport_generation:
            self._last_target_side = None
            targets.body_patch = None
            return
        if offset is None and self._last_target_side is not None:
            last_side = self._last_target_side
            if not self._widened_view:
                self._widened_view = True
                self._trace("目标被遮挡，拉远镜头后重新定位", frame)
                self.scroll(640, 360, dy=-240, steps=2)
            else:
                self._last_target_side = None
                # Reveal the last visible side without moving the character.
                self._approach_margin = min(0.20, self._approach_margin + 0.03)
                dx = -85 * last_side
                self._trace(f"目标仍被遮挡，朝外调整镜头 dx={dx}", frame)
                relative_camera(self.controller, dx, 0)
            return
        error = None
        if offset is not None:
            # Use Alai's visible side as the reference. A near-centre detection
            # keeps the previous side so tiny offsets do not reverse the turn.
            side = self._search_dx if abs(offset) < 0.025 else offset
            sign = -1 if side < 0 else 1
            self._last_target_side = sign
            self._search_dx = sign * 100
            error = offset - sign * self._approach_margin
        if error is None or abs(error) > 0.035:
            dx = self._search_dx if error is None else round(max(-300, min(300, error * 1200)))
            self._trace(f"转向 dx={dx} 匹配度={score:.3f}", frame, repeat=1.0)
            if not relative_camera(self.controller, dx, 0):
                self.log("节奏挑战：视角调整未成功。", detail=True)
        else:
            self._trace(f"前进 0.22s 偏移={offset:.3f} 匹配度={score:.3f}", frame, repeat=1.0)
            self.hold_key("forward", 0.22)

    def _select_song(self, frame: Frame, screen: Screen) -> bool:
        track = screen.find("星空漫游指北", (75, 80, 445, 565))
        easy = screen.find("简单节奏", (530, 610, 220, 110))
        confirm = screen.find("确认报名", (960, 595, 320, 125))
        if track is None:
            self._trace("未识别到首曲，向下拖动曲目列表", frame)
            self.swipe(*panel_point(self, 300, 210), *panel_point(self, 300, 510),
                       duration_ms=450, end_hold_ms=150)
        elif not selected(frame, track):
            self._trace("选择星空漫游指北", frame)
            self.click_box(track.box)
        elif easy and not selected(frame, easy):
            self._trace("选择简单节奏", frame)
            self.click_box(easy.box)
        elif easy and confirm:
            self._trace("首曲与简单难度已选中，确认报名", frame)
            self.log("正在报名《星空漫游指北》简单难度。")
            return self.click_box(confirm.box)
        else:
            self._trace("等待难度或确认报名按钮", frame)
        return False

    def _accept_side_vote(self, frame: Frame, screen: Screen) -> bool:
        request = screen.early_vote()
        if request is None:
            return False

        # The notification uses icon-only controls. Locate the yellow round
        # accept button on the right, aligned with the verified request text.
        _, cy = request.center
        x, _, w, _ = self.hud_roi((1180, 0, 100, 720))
        top = max(0, cy - 65)
        region = frame[top:cy + 50, x:x + w]
        if not region.size:
            return True
        hsv = cv2.cvtColor(region, cv2.COLOR_BGR2HSV)
        yellow = cv2.inRange(hsv, np.array([15, 65, 100]), np.array([44, 255, 255]))
        _, _, stats, centers = cv2.connectedComponentsWithStats(yellow)
        for (_, _, bw, bh, area), (bx, by) in zip(stats[1:], centers[1:]):
            if (25 <= bw <= 85 and 25 <= bh <= 85 and 0.4 <= bw / bh <= 1.6
                    and area >= 0.6 * bw * bh and abs(top + by - cy) <= 30):
                clicked = self.click(round(x + bx), round(top + by), hold_alt=True)
                self.log(f"节奏挑战：同意队友的提前开始请求{'成功' if clicked else '失败'}。")
                break
        return True

    def _accept_prompt(self, screen: Screen) -> bool:
        body = (350, 235, 580, 165)
        buttons = (400, 395, 500, 110)
        if request := screen.find("加入挑战|发起节奏挑战", body):
            button = screen.find("^(确认|确定|加入)$", buttons)
            prompt = "加入已有队伍" if "加入" in request.text else "发起节奏挑战"
        elif screen.find("提前开始", body):
            button = screen.find("^(是的|同意|确认|确定)$", buttons)
            prompt = "提前开始"
        else:
            return False
        if button:
            self.log(f"节奏挑战：确认弹窗 {button.text} {button.center}。", detail=True)
            self.log(f"正在确认{prompt}。")
            self.click_box(button.box)
            # The signup prompt can briefly reappear while the queue is loading.
            self.sleep(0.5)
        else:
            self.sleep(0.2)
        return True

    def _match_and_play(self, vision: RhythmVision, interval: int) -> bool:
        now = task_time.monotonic()
        wait_start = now
        next_request = now + interval
        next_reopen = now + 2
        last_queue = now
        next_ocr = now
        last_seats = None
        was_busy = False
        waiting = False
        while not self.stopped:
            frame = self.capture()
            captured_at = time.monotonic()
            banner = vision.detect_banner(frame)
            capture = self.capture
            if banner is None:
                # A dim capture can lose the white/yellow gate. Still require the
                # shared masked banner template, and keep one gain throughout play.
                bright = cv2.convertScaleAbs(frame, alpha=1.35)
                banner = vision.detect_banner(bright)
                if banner:
                    frame = bright
                    capture = self._bright_capture
            if banner:
                wait_seconds = int(task_time.monotonic() - wait_start)
                session = active_session()
                generation = self._viewport_generation

                def stopped() -> bool:
                    if self.stopped:
                        return True
                    if session and session.generation != generation:
                        raise FocusLost()
                    return False

                try:
                    result = run_rhythm_session(
                        self._foreground_input(), self.controller, vision, capture_frame=capture,
                        sleep_fn=self._beat_pause, is_stopped=stopped,
                        initial_phase=banner.phase, initial_frame=frame, initial_ts=captured_at,
                        log_fn=(lambda msg: self.log(msg, detail=True)) if self._trace_dir else None,
                    )
                except FocusLost:
                    self.log("焦点变化，重新识别当前演奏阶段或结算页。")
                    last_queue = task_time.monotonic()
                    next_ocr = last_queue
                    continue
                self.log(f"节奏挑战演奏结束：{result.outcome}，起始提示 {banner.phase}，"
                         f"共 {result.rounds} 轮、{result.notes_played} 次按键。", detail=True)
                if result.outcome != "completed":
                    self.log(f"演奏中断：{result.outcome}。")
                    return False
                self.log(f"开场前等待 {wait_seconds} 秒，演奏完成 {result.rounds} 轮，等待结算。")
                return True
            now = task_time.monotonic()
            session = active_session()
            if session and session.generation != self._viewport_generation:
                continue
            if now >= next_ocr:
                screen = Screen(self, self.ocr(frame=frame))
                next_ocr = now + 1
                if screen.result():
                    return True
                if self._accept_side_vote(frame, screen) or self._accept_prompt(screen):
                    last_queue = now
                elif screen.queued():
                    last_queue = now
                    waiting = False
                    seats = screen.seats()
                    if seats != last_seats:
                        if seats is not None:
                            self.log(f"节奏挑战：匹配人数 {seats}/4。")
                        last_seats = seats
                    busy = screen.find("舞台清场|舞台活动中", (360, 100, 560, 200))
                    if busy:
                        self._trace(f"{busy.text} 等待下次请求", frame)
                        if not was_busy:
                            self.log("舞台暂不可用，等待下次提前开始请求。")
                    was_busy = bool(busy)
                    start = screen.find("提前开始", (190, 500, 280, 155))
                    exit_button = screen.find("退出匹配", (0, 490, 300, 180))
                    if start or exit_button:
                        next_reopen = now + 2
                    if seats == 4:
                        next_request = now + interval
                    elif not busy and seats is not None and start and now >= next_request:
                        self._trace(f"提前开始 {seats}/4 {start.center}", frame)
                        clicked = self.click(*start.center, hold_alt=True)
                        self.log(f"节奏挑战：提前开始点击{'成功' if clicked else '失败'}，"
                                 f"未满员时 {interval} 秒后重试。")
                        next_request = task_time.monotonic() + interval
                    elif (not busy and seats is not None and not start and not exit_button
                          and now >= next_reopen and (badge := screen.queue_badge())):
                        self._trace("匹配窗口已隐藏，尝试重新展开", frame)
                        self.click(*badge.center, hold_alt=True)
                        next_reopen = now + 3
                elif now - last_queue > 120:
                    self.log("匹配界面消失后未识别到演奏提示。")
                    return False
                elif last_seats and not waiting:
                    waiting = True
                    self.log("匹配界面已关闭，等待演奏提示。")
            self.sleep(0.075)
        return False

    def _bright_capture(self) -> Frame:
        return cv2.convertScaleAbs(self.capture(), alpha=1.35)

    def _beat_pause(self, seconds: float) -> bool:
        self.sleep(seconds)
        return not self.stopped

    def _settle(self) -> bool:
        deadline = task_time.monotonic() + 100
        dismissed = False
        while task_time.monotonic() < deadline and not self.stopped:
            frame = self.capture()
            screen = Screen(self, self.ocr(frame=frame))
            if screen.result():
                self._trace("识别到本场奖励，点击空白", frame)
                dismissed = self.click_panel(980, 590) or dismissed
            elif dismissed and (screen.world() or self.ui.is_main_hud(frame)):
                self._trace("结算已关闭，返回游戏主界面", frame)
                return True
            else:
                self._trace("等待结算关闭" if dismissed else "等待结算奖励页", frame)
            self.sleep(0.4)
        return False
