"""Registration, matchmaking and reward collection around the shared rhythm player."""
from __future__ import annotations

import re
import time
from collections.abc import Sequence
from dataclasses import dataclass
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
from maapetit.agent.task_control import task_time
from maapetit.agent.zh_text import normalize_zh_ocr
from maapetit.paths import app_root


def parse_settings(payload: object) -> tuple[int, int]:
    params = parse_custom_param(payload)

    def positive(value: object) -> int:
        if not re.fullmatch(r"[1-9][0-9]{0,3}", str(value)):
            raise ValueError("Expected an integer from 1 to 9999")
        return int(str(value))

    return positive(params.get("rounds", 2)), positive(params.get("interval", 60))


@dataclass(frozen=True)
class Results:
    song: str
    difficulty: str
    score: int | None
    stage: int | None
    rank: int | None
    perfect: int | None
    good: int | None
    missed: int | None
    combo: int | None
    reward: int | None
    remaining: int | None

    def describe(self) -> str:
        def show(value: int | None) -> str:
            return str(value) if value is not None else "?"

        return (f"《{self.song}》{self.difficulty}，个人 {show(self.score)} 分，"
                f"舞台 {show(self.stage)} 分，排名 {show(self.rank)}。"
                f"完美 {show(self.perfect)}，优秀 {show(self.good)}，错失 {show(self.missed)}，"
                f"最高连击 {show(self.combo)}。本场街乐果冻 {show(self.reward)}，"
                f"今日剩余可获取 {show(self.remaining)}。")


def summary(results: Sequence[Results], elapsed: float) -> str:
    def total(values: Sequence[int | None]) -> str:
        known = [v for v in values if v is not None]
        if not known:
            return "?"
        suffix = "" if len(known) == len(values) else f"（仅识别 {len(known)} 场）"
        return f"{sum(known)}{suffix}"

    minutes, seconds = divmod(int(elapsed), 60)
    return (f"节奏挑战共完成 {len(results)} 场，用时 {minutes} 分 {seconds} 秒。"
            f"累计个人得分 {total([r.score for r in results])}，"
            f"街乐果冻 {total([r.reward for r in results])}。")


class Screen:
    """Search the same OCR pass for a label within its portion of the screen."""

    def __init__(self, runtime: Runtime, hits: Sequence[OCRHit]):
        self.runtime = runtime
        self.labels = [(normalize_zh_ocr("".join(hit.text.split())), hit) for hit in hits]

    def find(self, pattern: str, roi: tuple[int, int, int, int], *, panel: bool = False) -> OCRHit | None:
        x, y, w, h = self.runtime.panel_roi(roi) if panel else self.runtime.anchor_roi(roi)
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

    def scores(self) -> Results:
        """Read only the final panel. Missing digits must not count as zero."""
        def number(roi: tuple[int, int, int, int], pattern: str = r"^(\d+)$") -> int | None:
            hit = self.find(pattern, roi, panel=True)
            if hit is None:
                return None
            match = re.search(pattern, normalize_zh_ocr("".join(hit.text.split())))
            return int(match[1]) if match else None

        song = self.find(".+", (440, 225, 400, 30), panel=True)
        level = self.find("简单|中等|困难", (500, 256, 280, 28), panel=True)
        # The grade badge sometimes merges with the personal score as "日".
        return Results(
            song=song.text.strip() if song else "曲目未识别",
            difficulty=level.text.strip() if level else "难度未识别",
            score=number((310, 318, 148, 42), r"^(\d+)(?:[*★]?[日SABCD])?$"),
            stage=number((310, 440, 170, 42)),
            rank=number((840, 360, 140, 40), r"^第([1-4])名$"),
            perfect=number((665, 281, 75, 32)),
            good=number((665, 319, 75, 32)),
            missed=number((895, 319, 80, 32)),
            combo=number((890, 281, 160, 32), r"^(\d+)(?:FullCo.*)?$"),
            reward=number((880, 450, 110, 38)),
            remaining=number((490, 440, 345, 40), r"可获取街乐果冻[：:](\d+)$"),
        )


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
        results: list[Results] = []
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
            result = self._settle()
            if result is None:
                self.log("未能确认结算页已关闭，本场未计数。")
                break
            results.append(result)
            self.log(result.describe())
            duration = int(task_time.monotonic() - round_start)
            self.log(f"已关闭节奏挑战结算页，完成 {len(results)}/{rounds} 场，本场用时 {duration} 秒。")
        self.log(summary(results, task_time.monotonic() - started))
        return len(results) == rounds

    def _signup(self, targets: SignupTargets, vision: RhythmVision, *, first: bool) -> bool:
        self._turned_to_target = False
        deadline = task_time.monotonic() + (45 if first else 100)
        while task_time.monotonic() < deadline and not self.stopped:
            frame = self.capture()
            # The fourth player can go directly from the join dialog to the
            # stage without a single frame of the matchmaking panel.
            if vision.detect_banner(frame) or vision.detect_banner(cv2.convertScaleAbs(frame, alpha=1.35)):
                self.log("已直接进入演奏。")
                return True
            screen = Screen(self, self.ocr(frame=frame))
            if screen.find("主持人阿莱|记住我的动作|正式挑战时间到", (350, 140, 580, 250)):
                self._trace("已进入舞台开场", frame)
                self.log("已进入舞台，等待演奏提示。")
                return True
            if self._accept_prompt(screen):
                continue
            if screen.queued():
                self._trace("已进入匹配", frame)
                self.log("已进入匹配，等待队友。")
                return True
            speaker = screen.find("阿莱代班站牌|^阿莱$", (265, 445, 350, 100))
            if speaker:
                choice = screen.find("^(报名参赛|直接加入|加入)$", (825, 170, 360, 340))
                if choice:
                    self._trace(f"对话选项 {choice.text} {choice.center}", frame)
                    if "加入" in choice.text:
                        self.log("正在加入已有队伍。")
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
            self.log("正在报名《星空漫游指北》简单难度。")
            self.click_box(confirm.box)
        else:
            self._trace("等待难度或确认报名按钮", frame)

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
                result = run_rhythm_session(
                    self._foreground_input(), self.controller, vision, capture_frame=capture,
                    sleep_fn=self._beat_pause, is_stopped=lambda: self.stopped,
                    initial_phase=banner.phase, initial_frame=frame, initial_ts=captured_at,
                    log_fn=(lambda msg: self.log(msg, detail=True)) if self._trace_dir else None,
                )
                self.log(f"节奏挑战演奏结束：{result.outcome}，起始提示 {banner.phase}，"
                         f"共 {result.rounds} 轮、{result.notes_played} 次按键。", detail=True)
                if result.outcome != "completed":
                    self.log(f"演奏中断：{result.outcome}。")
                    return False
                self.log(f"开场前等待 {wait_seconds} 秒，演奏完成 {result.rounds} 轮，等待结算。")
                return True
            now = task_time.monotonic()
            if now >= next_ocr:
                screen = Screen(self, self.ocr(frame=frame))
                next_ocr = now + 1
                if self._accept_prompt(screen):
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

    def _settle(self) -> Results | None:
        deadline = task_time.monotonic() + 100
        dismissed = False
        result = None
        while task_time.monotonic() < deadline and not self.stopped:
            frame = self.capture()
            hits_full = self.ocr(frame=frame)
            screen = Screen(self, hits_full)
            if screen.result():
                if result is None:
                    # Restrict the second pass to the panel so single digits survive OCR.
                    panel = self.ocr(frame=frame, roi=(260, 210, 780, 310), anchor="panel")
                    hits = [*panel, *hits_full]
                    result = Screen(self, hits).scores()
                    if None in (result.perfect, result.good, result.missed, result.combo):
                        # Single digits can disappear when the full panel is downscaled.
                        stats = self.ocr(frame=frame, roi=(500, 272, 470, 84), anchor="panel")
                        result = Screen(self, [*hits, *stats]).scores()
                self._trace("识别到本场奖励，点击空白", frame)
                dismissed = self.click_panel(980, 590) or dismissed
            elif dismissed and (screen.world() or self.ui.is_main_hud(frame)):
                self._trace("结算已关闭，返回游戏主界面", frame)
                return result
            else:
                self._trace("等待结算关闭" if dismissed else "等待结算奖励页", frame)
            self.sleep(0.4)
        return None
