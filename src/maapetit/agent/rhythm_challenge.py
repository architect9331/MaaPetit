"""Registration, matchmaking and reward collection around the shared rhythm player."""
from __future__ import annotations

import re
import time
from pathlib import Path
from collections.abc import Sequence

import cv2
import numpy as np

from maapetit.agent import diagnostics
from maapetit.agent.daily.runtime import OCRHit, RESOURCE, Runtime
from maapetit.agent.game_view import panel_point
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.controller import relative_camera
from maapetit.agent.rhythm_vision import RhythmVision, run_rhythm_session
from maapetit.agent.runtime_paths import data_directory
from maapetit.agent.task_control import task_time
from maapetit.agent.zh_text import normalize_zh_ocr
from maapetit.paths import app_root


class Screen:
    """Search the same OCR pass for a label within its portion of the screen."""

    def __init__(self, runtime: Runtime, hits: Sequence[OCRHit]):
        self.runtime = runtime
        self.labels = [(normalize_zh_ocr("".join(hit.text.split())), hit) for hit in hits]

    def find(self, pattern: str, roi: tuple[int, int, int, int]) -> OCRHit | None:
        x, y, w, h = self.runtime.anchor_roi(roi)
        for label, hit in self.labels:
            cx, cy = hit.center
            if x <= cx < x+w and y <= cy < y+h and re.search(pattern, label):
                return hit
        return None

    def seats(self) -> int | None:
        hit = self.find(r"[1-4][/／]4", (0, 0, 330, 80))
        match = re.search(r"([1-4])[/／]4", "".join(hit.text.split())) if hit else None
        return int(match[1]) if match else None

    def queued(self) -> bool:
        return self.seats() is not None or bool(self.find("退出匹配", (0, 490, 300, 180)))

    def result(self) -> bool:
        return bool(self.find("本场奖励", (470, 365, 480, 125))
                    and self.find("总成绩|本场排名", (230, 240, 560, 240)))

    def world(self) -> bool:
        return bool(self.find("^Esc$", (0, 0, 120, 90))
                    and self.find("^Tab$", (1100, 510, 180, 180)))


class SignupTargets:
    """Find the host on stage or the illustrated sign from the stage and plaza."""

    def __init__(self):
        self.sizes: list[Frame] = []
        for filename in ("signup_sign.png", "signup_sign_stage.png", "signup_sign_plaza.png", "stage_host.png"):
            path = RESOURCE / "image" / "rhythm" / filename
            source = cv2.imdecode(np.fromfile(str(path), dtype=np.uint8), cv2.IMREAD_COLOR)
            for width in (12, 15, 19, 24, 30, 38, 48, 60, 76, 96, 120):
                height = round(width * source.shape[0] / source.shape[1])
                self.sizes.append(cv2.resize(source, (width, height), interpolation=cv2.INTER_AREA))

    @staticmethod
    def _host_back(scene: Frame) -> tuple[float | None, float]:
        # The back of the pink head and the purple ears remain visible when
        # looking away from the stage screen. Reject isolated pink costumes.
        hsv = cv2.cvtColor(scene, cv2.COLOR_BGR2HSV)
        head = cv2.inRange(hsv, np.array([150, 95, 110]), np.array([159, 210, 255]))
        ears = cv2.inRange(hsv, np.array([126, 130, 85]), np.array([146, 255, 255]))
        for x, y, w, h, area in cv2.connectedComponentsWithStats(head)[2][1:]:
            if not (25 < w < 112 and 0.75*h < w < 2*h and 65 < y < 240):
                continue
            if area < 0.48*w*h:
                continue
            band = ears[max(0, y-h):y, x:x+w]
            if cv2.countNonZero(band) > 0.15*w*h:
                return float((x + w/2) / scene.shape[1] - 0.5), float(area / (w*h))
        return None, 0.0

    def locate(self, frame: Frame) -> tuple[float | None, float]:
        # Return horizontal error as a fraction of screen width; retain perspective cues.
        scene = cv2.resize(frame, (640, 360), interpolation=cv2.INTER_AREA)[:270]
        host, coverage = self._host_back(scene)
        if host is not None:
            return host, coverage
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
        for index in range(rounds):
            self.log(f"节奏挑战 {index + 1}/{rounds}：正在报名。")
            if not self._signup(targets, vision, first=index == 0):
                self.log("报名超时，请检查角色位置、报名交互提示或选曲界面。")
                return False
            if not self._match_and_play(vision, interval):
                return False
            if not self._settle():
                self.log("未能确认结算页已关闭，本场未计数。")
                return False
            self.log(f"已关闭节奏挑战结算页，完成 {index + 1}/{rounds} 场。")
        return True

    def _signup(self, targets: SignupTargets, vision: RhythmVision, *, first: bool) -> bool:
        self._turned_to_target = False
        deadline = task_time.monotonic() + (45 if first else 100)
        while task_time.monotonic() < deadline and not self.stopped:
            frame = self.capture()
            # The fourth player can go directly from the join dialog to the
            # stage without a single frame of the matchmaking panel.
            if vision.detect_banner(frame) or vision.detect_banner(cv2.convertScaleAbs(frame, alpha=1.35)):
                self.log("节奏挑战：跳过匹配界面，已检测到演奏提示。", detail=True)
                return True
            screen = Screen(self, self.ocr(frame=frame))
            if screen.find("主持人阿莱|正式挑战时间到", (350, 140, 580, 250)):
                self._trace("已进入舞台开场", frame)
                return True
            if self._accept_prompt(screen):
                continue
            if screen.queued():
                self._trace("已进入匹配", frame)
                self.log(f"节奏挑战：已进入匹配，人数 {screen.seats() or '?'}/4。")
                return True
            speaker = screen.find("阿莱代班站牌|^阿莱$", (265, 445, 350, 100))
            if speaker:
                choice = screen.find("^(报名参赛|直接加入|加入)$", (825, 170, 360, 340))
                if choice:
                    self._trace(f"对话选项 {choice.text} {choice.center}", frame)
                    self.click_box(choice.box)
                else:
                    self._trace("推进报名对话", frame)
                    self.click_panel(600, 600)
            elif screen.find("选择街舞音乐", (0, 0, 300, 100)):
                self._select_song(frame, screen)
            else:
                prompt = screen.find("^(报名|阿莱)$", (840, 320, 300, 205))
                if prompt:
                    self._trace(f"交互 {prompt.text} {prompt.center}", frame)
                    self.press_key("interact")
                elif not first and (screen.world() or self.ui.is_main_hud(frame)):
                    self._approach_target(targets, frame)
                else:
                    self._trace("等待报名提示或对话", frame)
            self.sleep(0.25)
        return False

    def _approach_target(self, targets: SignupTargets, frame: Frame) -> None:
        # Do not assume a fixed slot, facing direction or a successful previous step.
        # Sweep in place until a target is visible; recheck after every input.
        offset, score = targets.locate(frame)
        # The player can occlude the host during the last part of the turn.
        # Take at most one short step on this prediction before searching again.
        aligned = self._turned_to_target
        self._turned_to_target = False
        if (offset is None and not aligned) or (offset is not None and abs(offset) > 0.085):
            dx = 185 if offset is None else round(max(-360, min(360, offset * 1800)))
            self._trace(f"转向 dx={dx} 匹配度={score:.3f}", frame, repeat=1.0)
            self._foreground_guard(require_foreground=True)
            if not relative_camera(self.controller, dx, 0):
                self.log("节奏挑战：视角调整未成功。", detail=True)
            elif offset is not None and abs(offset) < 0.23:
                self._turned_to_target = True
        else:
            direction = "目标被遮挡" if offset is None else f"偏移={offset:.3f}"
            self._trace(f"前进 0.35s {direction} 匹配度={score:.3f}", frame, repeat=1.0)
            self.hold_key("forward", 0.35)

    def _select_song(self, frame: Frame, screen: Screen) -> None:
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
            self.click_box(confirm.box)
        else:
            self._trace("等待难度或确认报名按钮", frame)

    def _accept_prompt(self, screen: Screen) -> bool:
        body = (350, 235, 580, 165)
        buttons = (400, 395, 500, 110)
        if screen.find("加入挑战|发起节奏挑战", body):
            button = screen.find("^(确认|确定|加入)$", buttons)
        elif screen.find("提前开始", body):
            button = screen.find("^(是的|同意|确认|确定)$", buttons)
        else:
            return False
        if button:
            self.log(f"节奏挑战：确认弹窗 {button.text} {button.center}。", detail=True)
            self.click_box(button.box)
            # The signup prompt can briefly reappear while the queue is loading.
            self.sleep(0.5)
        else:
            self.sleep(0.2)
        return True

    def _match_and_play(self, vision: RhythmVision, interval: int) -> bool:
        now = task_time.monotonic()
        next_request = now + interval
        last_queue = now
        next_ocr = now
        last_seats = None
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
                result = run_rhythm_session(
                    self._foreground_input(), self.controller, vision, capture_frame=capture,
                    sleep_fn=self._beat_pause, is_stopped=lambda: self.stopped,
                    initial_phase=banner.phase, initial_frame=frame, initial_ts=captured_at,
                    log_fn=(lambda msg: self.log(msg, detail=True)) if self._trace_dir else None,
                )
                self.log(f"节奏挑战演奏结束：{result.outcome}，起始提示 {banner.phase}，"
                         f"共 {result.rounds} 轮、{result.notes_played} 次按键。")
                if result.outcome != "completed":
                    self.log(f"演奏中断：{result.outcome}。")
                    return False
                return True
            now = task_time.monotonic()
            if now >= next_ocr:
                screen = Screen(self, self.ocr(frame=frame))
                next_ocr = now + 1
                if self._accept_prompt(screen):
                    last_queue = now
                elif screen.queued():
                    last_queue = now
                    seats = screen.seats()
                    if seats != last_seats:
                        self.log(f"节奏挑战：匹配人数 {seats or '?'}/4。", detail=True)
                        last_seats = seats
                    busy = screen.find("舞台清场|舞台活动中", (360, 100, 560, 200))
                    if busy:
                        self._trace(f"{busy.text} 等待下次请求", frame)
                    start = screen.find("提前开始", (190, 500, 280, 155))
                    if seats == 4:
                        next_request = now + interval
                    elif not busy and seats is not None and start and now >= next_request:
                        self._trace(f"提前开始 {seats}/4 {start.center}", frame)
                        clicked = self.click(*start.center, hold_alt=True)
                        self.log(f"节奏挑战：提前开始点击{'成功' if clicked else '失败'}，"
                                 f"未满员时 {interval} 秒后重试。")
                        next_request = task_time.monotonic() + interval
                elif now - last_queue > 120:
                    self.log("匹配界面消失后未识别到演奏提示。")
                    return False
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
