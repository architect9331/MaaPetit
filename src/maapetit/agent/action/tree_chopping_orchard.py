"""前台林区砍树。地图扫描、人工选树执行和双排快捷路线共用一个控制器。"""
from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Generator, Mapping
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import time
from typing import Any

import cv2
import numpy as np

from maapetit.agent.account_state import account_state_lock, account_state_path, load_account_state
from maapetit.agent.daily.clock import server_day_key
from maapetit.agent.daily.exploration import PICKUP_LABEL_PICK
from maapetit.agent.file_io import write_json
from maapetit.agent.game_view import scale_bottom_anchored_roi, scale_vertical_roi
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.map_return import locate_player_on_map_4way
from maapetit.agent.navigation.map_player_locator import locate_map_player, plan_pan_direction
from maapetit.agent.orchard import (
    OrchardError, Point, Pulse, Receipts, Tree, bottom_nameplate_hint, locate, map_open, plan,
    player, project, read_receipt, register, visible_score,
)
from maapetit.agent.orchard_harvest import Attempt, HarvestLog
from maapetit.agent.orchard_flow import MovingPickup, SceneTrack, look_while_walking
from maapetit.agent.orchard_map import (
    Atlas, NoStand, OX, OY, RouteBlocked, Selection, local_canopy_fit, publish, terrain, update_progress, version,
)
from maapetit.agent.orchard_navigation import Approach, Route, Travel
from maapetit.agent.orchard_report import RunTiming, save_trial
from maapetit.agent.orchard_sweep import AimCalibration, SweepJournal
from maapetit.agent.progress_overlay import progress_overlay
from maapetit.agent.task_control import TaskStopped
from . import tree_chopping as tc


@dataclass(frozen=True)
class Options:
    mode: str
    interval: int
    limit: int
    heading: int
    auto_eat: bool
    selection: Selection | None
    pace: str = "steady"

    @property
    def feedback(self) -> bool:
        return self.pace in ("flow", "sweep")

    @classmethod
    def parse(cls, params: Mapping[str, object]) -> Options:
        mode = str(params.get("route_style"))
        if mode not in ("orchard", "orchard_scan", "orchard_select"):
            raise OrchardError("未知林区模式")
        try:
            interval = int(str(params.get("orchard_interval_ms", 160)))
            limit = int(str(params.get("orchard_limit", 1)))
        except ValueError as err:
            raise OrchardError("移动间隔和树木上限必须为整数") from err
        if not 40 <= interval <= 200 or not 1 <= limit <= 64:
            raise OrchardError("移动间隔限 40–200 毫秒，每次限 1–64 棵")
        direction = str(params.get("orchard_heading", "north"))
        eat = params.get("auto_eat", False)
        if direction not in ("north", "south") or not isinstance(eat, bool):
            raise OrchardError("请核对镜头朝向和自动进食设置")
        selection = Selection.parse(str(params.get("orchard_code", ""))) if mode == "orchard_select" else None
        pace = str(params.get("orchard_pace", "steady"))
        if pace not in ("steady", "flow", "sweep"):
            raise OrchardError("未知林区节奏")
        return cls(mode, interval, limit, 1 if direction == "north" else -1, eat, selection, pace)


def _folder() -> Path:
    value = os.environ.get("MAAPETIT_ORCHARD_DIR", "").strip()
    folder = Path(value).resolve() if value else account_state_path().parent / "orchard"
    if folder.resolve().drive.lower() == "c:":
        raise OrchardError("请将 MAAPETIT_ORCHARD_DIR 指向非系统盘后再保存地图")
    return folder


class Ledger:
    """输入前持久化预留次数。每日按当前账号和参考地图坐标合并相邻树位。"""
    def __init__(self, folder: Path):
        self.day = server_day_key()
        self.folder = folder
        self.account = self._account()
        self.file = folder / f"daily-{self.account}.json"

    @staticmethod
    def _account() -> str:
        return hashlib.sha256(str(load_account_state().get("current_uid") or "default").encode()).hexdigest()[:16]

    def _read(self) -> dict[str, Any]:
        if self.day != server_day_key() or self._account() != self.account:
            raise OrchardError("账号或游戏日发生变化，请重新启动任务")
        if self.file.exists():
            data = json.loads(self.file.read_text(encoding="utf8"))
            if data["day"] == self.day:
                return data
        return {"day": self.day, "trees": {}}

    def refresh_picker(self, token: str, book: HarvestLog | None = None) -> None:
        with account_state_lock():
            data = self._read()
            results = data.setdefault("results", {})
            if book is not None and book.attempts:
                for a in book.attempts:
                    center = a.tree.center
                    key = f"{round(center.x)},{round(center.y)}"
                    if a.reserved and key in data["trees"]:
                        results[key] = [token, a.status, a.direct.total() + a.recovered.total()]
                write_json(self.file, data)
            markers: list[list[object]] = []
            for key, reserved in data["trees"].items():
                if reserved:
                    x, y = map(int, key.split(","))
                    origin, status, wood = results.get(key, (token, "reserved", 0))
                    if origin != token:
                        status, wood = "reserved", 0
                    markers.append([x, y, status, wood])
            update_progress(self.folder, token, self.day, markers)

    def count(self, tree: Tree, *, reserve: bool = False, batch: int = 1) -> int:
        with account_state_lock():
            data = self._read()
            rows = data["trees"]
            key = f"{round(tree.center.x)},{round(tree.center.y)}"
            for candidate in rows:
                x, y = candidate.split(",")
                if tree.center.distance(Point(float(x), float(y))) < 12:
                    key = candidate
                    break
            n = int(rows.get(key, 0))
            if reserve:
                if not 1 <= batch <= 3 or n + batch > 3:
                    raise OrchardError("此树位今天已尝试三次")
                n += batch
                rows[key] = n
                write_json(self.file, data)
            return n


class Controller:
    display: Callable[[str], None] | None = None
    goal = 0
    moving: MovingPickup | None = None
    timing: RunTiming | None = None
    food_ready_at = 0.
    journal: SweepJournal | None = None
    aim: AimCalibration | None = None

    def __init__(self, rt: tc.Runtime, options: Options):
        self.rt = rt
        self.opts = options
        self.adapter = rt._foreground_input()
        self.generation = self.adapter.generation
        self.vision = tc.TreeChoppingVision(profile=rt.display_profile)
        self.pickup = tc.PickupDetector(exact_labels=(PICKUP_LABEL_PICK,))
        self.food = tc.FoodVision()
        self.dialogue = tc.DialogueDetector(vertical_scale_fn=lambda: rt.capture_vertical_scale)
        self.folder = _folder()
        self.ledger = Ledger(self.folder)
        self.book = HarvestLog()

    def status(self, phase: str) -> None:
        if self.display is None:
            return
        subtitle = "　".join(f"{name} × {count}" for name, count in self.book.total.items()) or "尚未拾取"
        attributed = self.book.attributed.total()
        try:
            label = {"steady": "A", "flow": "B", "sweep": "C"}[self.opts.pace]
            self.display(f"林区 {label} · {phase}\n已确认 {len(self.book.confirmed)} / {self.goal or '—'}　"
                         f"关联木材 {attributed}　总计 {self.book.total.total()}\n{subtitle}")
        except (OSError, RuntimeError):
            self.display = None

    def save_progress(self, *, final: bool = False, finished: bool = False) -> None:
        if self.journal is not None:
            self.journal.sync(self.book)
        result: dict[str, object] = {
            "day": self.ledger.day,
            "map": self.opts.selection.version if self.opts.selection else "two_rows",
            "pace": self.opts.pace,
            **self.book.snapshot(),
        }
        if self.timing is not None:
            result["timing"] = self.timing.summary(self.book, self.goal, time.monotonic(), finished)
        write_json(self.folder / "last_run.json", result)
        if final and self.timing is not None and (self.timing.swing_at or self.timing.return_checks):
            save_trial(self.folder, self.opts.pace, result)
            if self.opts.selection:
                self.ledger.refresh_picker(self.opts.selection.version, self.book)
                if self.aim is not None:
                    self.aim.save()

    def guard(self) -> None:
        if self.rt.stopped:
            raise TaskStopped("已停止林区任务")
        if not self.adapter.foreground() or self.adapter.generation != self.generation:
            raise OrchardError("焦点或会话已变化，请重新定位")
        self.adapter.check()

    def pulse(self, pulse: Pulse) -> None:
        """WASD 和相对镜头位移共享短时钟。先释放到期轴，异常退出也释放其余输入。"""
        self.guard()
        with ExitStack() as stack:
            held = []
            for ms, positive, negative in ((pulse.right_ms, "right", "left"),
                                           (pulse.forward_ms, "forward", "backward")):
                if ms:
                    self.guard()
                    binding = self.adapter.bindings.get(positive if ms > 0 else negative)
                    release = stack.enter_context(ExitStack())
                    release.callback(tc._release_binding, self.adapter, binding)
                    held.append((abs(ms), release))
                    self.adapter._down(binding)
            steps = max(1, pulse.duration_ms // 16) if pulse.dx or pulse.dy else 1
            boundaries = {round(pulse.duration_ms * i / steps) for i in range(1, steps + 1)}
            prev = 0
            for end in sorted(boundaries | {ms for ms, _ in held}):
                self.guard()
                dx, dy = (round(v * end / pulse.duration_ms) - round(v * prev / pulse.duration_ms)
                          for v in (pulse.dx, pulse.dy))
                if (dx or dy) and not tc.relative_camera(self.rt.controller, dx, dy, humanize=False):
                    raise OrchardError("镜头输入未生效")
                self.adapter.wait((end - prev) / 1000, restore=False)
                for ms, release in held:
                    if ms == end:
                        release.close()
                prev = end

    def hud(self) -> Frame:
        self.guard()
        frame = self.rt.capture()
        if not self.vision.is_tool_visible(frame, runtime=self.rt) or self.dialogue.detect(frame) is not None:
            raise OrchardError("当前不在可操作的游戏画面")
        return frame

    def _wait_map(self, opening: bool) -> Frame:
        """切图期间可能短暂全黑。等界面连续两帧稳定，期间不要再按 M。"""
        stable = 0
        last_mark = None
        for _ in range(32):
            self.guard()
            frame = self.rt.capture()
            is_map = map_open(frame, self.rt.capture_vertical_scale)
            ready = is_map if opening else (
                not is_map and self.vision.is_tool_visible(frame, runtime=self.rt)
            )
            stable = stable + 1 if ready else 0
            if ready and opening and self.opts.feedback:
                try:
                    mark = player(frame, scale=self.rt.capture_vertical_scale)
                except OrchardError:
                    # 两帧都无名牌时交回地图搜索；仅一帧出现时不能判稳。
                    mark = None
                if ((last_mark is None) != (mark is None)
                        or (last_mark is not None and mark is not None and last_mark.distance(mark) > 1.5)):
                    stable = 1
                    if self.timing is not None and last_mark is not None:
                        self.timing.landing_waits += 1
                last_mark = mark
            if stable >= 2:
                return frame
            self.rt.sleep(.085)
        raise OrchardError("地图切换超时，停止输入")

    def close_map(self) -> None:
        self.guard()
        if not map_open(self.rt.capture(), self.rt.capture_vertical_scale):
            raise OrchardError("未确认地图，拒绝切换")
        tc._hold_binding_timed(self.adapter, "map", .14)
        self.rt.sleep(.10 if self.opts.feedback else .35)
        self._wait_map(False)
        self.hud()

    def _edge_hint(self) -> Point | None:
        if self.opts.pace != "sweep" or not self.opts.selection:
            return None
        return next((p for p in self.opts.selection.trees if p.y >= 540), None)

    def _short_pan(self, frame: Frame) -> Frame | None:
        """下沿头像栏遮住名牌时，先短拖保留重叠地标。选树坐标只引导拖图。"""
        hint = self._edge_hint()
        if hint is None:
            return None
        result = locate_map_player(frame)
        direction, _, _ = plan_pan_direction(result)
        # 上沿建筑或角色图标可能误报成离屏箭头。只用下沿字带引导短拖，
        # 拖动后仍须在正常区域找到唯一名牌，并对齐地图，才可发送移动输入。
        if direction != "south" and not bottom_nameplate_hint(frame, hint):
            return None
        dx = max(-88, min(88, round((hint.x - 640) / 5)))
        scale = self.rt.capture_vertical_scale
        for _ in range(2):
            self.guard()
            if not map_open(self.rt.capture(), scale):
                raise OrchardError("地图已关闭，停止拖动")
            before = frame
            if not self.rt.swipe(640 + dx // 2, 400, 640 - dx // 2, 235,
                                 duration_ms=275, end_hold_ms=135, post_delay=.52):
                raise OrchardError("地图拖动失败")
            frame = self._wait_map(True)
            try:
                player(frame, scale=scale)
            except OrchardError:
                # 第一次拖动未生效时允许再试。已经移动则交回常规搜索，避免越拖越远。
                change = cv2.absdiff(before[100:470, 155:1125], frame[100:470, 155:1125])
                if float(change.mean()) >= 4:
                    break
                continue
            return frame
        return None

    def map_frame(self, *, scan: bool = False) -> Frame:
        self.guard()
        if not map_open(self.rt.capture(), self.rt.capture_vertical_scale):
            self.hud()
            tc._hold_binding_timed(self.adapter, "map", .14)
            self.rt.sleep(.12 if self.opts.feedback else .45)
        frame = self._wait_map(True)
        try:
            for retry in range(2 if self.opts.feedback else 1):
                try:
                    player(frame, scale=self.rt.capture_vertical_scale)
                    break
                except OrchardError:
                    if not self.opts.feedback or retry:
                        continue
                    # 快速开图时名牌可能晚于底图出现，再确认后才允许拖动。
                    self.rt.sleep(.23)
                    frame = self._wait_map(True)
            else:
                shifted = self._short_pan(frame)
                if shifted is not None:
                    frame = shifted
                else:
                    found = locate_player_on_map_4way(self.rt, max_swipes=8)
                    if not found["found"] or found["frame"] is None:
                        raise OrchardError("当前视野找不到角色，请打开地图重新定位") from None
                    frame = found["frame"]
                    player(frame, scale=self.rt.capture_vertical_scale)
            if scan:
                self.scan(frame)
            elif self.timing is not None:
                self.timing.map_reads += 1
        finally:
            if not self.rt.stopped and self.adapter.foreground() and self.adapter.generation == self.generation:
                if map_open(self.rt.capture(), self.rt.capture_vertical_scale):
                    self.close_map()
        self.hud()
        return frame

    def scan(self, first: Frame) -> None:
        scale = self.rt.capture_vertical_scale
        start = player(first, scale=scale)
        atlas = Atlas(first, scale)
        # 围绕起点向外两圈。边界处配准失败的视野不写入。
        offsets = [(380, 0), (0, 220), (-380, 0), (-380, 0), (0, -220), (0, -220),
                   (380, 0), (380, 0), (380, 0), (0, 220), (0, 220), (0, 220),
                   (-380, 0), (-380, 0), (-380, 0), (-380, 0), (0, -220), (0, -220), (0, -220), (0, -220),
                   (380, 0), (380, 0), (380, 0), (380, 0)]
        for i, (dx, dy) in enumerate(offsets, 1):
            self.guard()
            if not map_open(self.rt.capture(), scale):
                raise OrchardError("地图已关闭，扫描中断")
            if not self.rt.swipe(640 - dx // 2, 320 - dy // 2, 640 + dx // 2, 320 + dy // 2,
                                 duration_ms=260, end_hold_ms=130, post_delay=.38):
                raise OrchardError("地图拖动失败")
            frame = self.rt.capture()
            if not map_open(frame, scale):
                raise OrchardError("拖动后地图不可见")
            atlas.add(frame)
            self.status(f"扫描地图 {i}/{len(offsets)}")
            self.rt.log(f"地图扫描 {i}/{len(offsets)}，已拼接 {len(atlas.frames)} 个视野", detail=i % 4 != 0)
        publish(self.folder, atlas, start)
        token = version((self.folder/"base.png").read_bytes(), (self.folder/"atlas.png").read_bytes())
        self.ledger.refresh_picker(token)
        self.rt.log(f"扫描完成，{len(atlas.frames)} 个视野，{len(atlas.points)} 个候选。请打开林区目录的picker.html，黑色区域未覆盖。")

    def position(self, base: Frame, goal: Point, canvas: Frame | None) -> Point:
        return self.map_position(base, self.map_frame(), goal, canvas)

    def map_position(self, base: Frame, frame: Frame, goal: Point | None, canvas: Frame | None) -> Point:
        """续跑与每段移动共用定位校验。起步无历史坐标时只在已扫描的边缘附近补查。"""
        scale = self.rt.capture_vertical_scale
        try:
            if self.opts.pace == "sweep":
                return locate(base, frame, goal, scale, local_canopy_fit)
            return locate(base, frame, goal, scale)
        except OrchardError:
            goal = goal or self._edge_hint()
            if canvas is None or goal is None:
                raise
        x = max(0, min(canvas.shape[1] - 1280, round(goal.x + OX) - 640))
        y = max(0, min(canvas.shape[0] - 720, round(goal.y + OY) - 360))
        patch = canvas[y:y+720, x:x+1280]
        if self.opts.pace == "sweep":
            local = locate(patch, frame, None, scale, local_canopy_fit)
        else:
            local = project(register(patch, frame), player(frame, scale=scale))
        point = Point(local.x + x - OX, local.y + y - OY)
        if point.distance(goal) > 85:
            raise OrchardError("人物偏离规划路径")
        return point

    def play(self, pulses: tuple[Pulse, ...]) -> None:
        for i, pulse in enumerate(pulses):
            if i:
                self.rt.sleep(.016)
            self.pulse(pulse)
        if pulses:
            self.rt.sleep(.20)

    def view_steps(self, steps: tuple[Pulse, ...]) -> tuple[Pulse, ...]:
        if len(steps) >= 3 and visible_score(self.hud()) < .25:
            adjusted = look_while_walking(steps)
            if self.timing is not None and adjusted != steps:
                self.timing.look_moves += 1
            return adjusted
        return steps

    def prompt(self, frame: Frame) -> bool:
        hit = self.pickup.detect(frame, runtime=self.rt)
        return hit is not None and hit.label == PICKUP_LABEL_PICK

    def read_feed(self, frame: Frame) -> tuple[Counter[str], Frame]:
        roi = scale_vertical_roi((0, 352, 310, 192), self.rt.capture_vertical_scale, anchor_y=360)
        hits = self.rt.ocr(roi=roi, frame=frame)
        return read_receipt(frame, self.rt.capture_vertical_scale,
                            ((h.text, h.score, h.box) for h in hits))

    def feed(self, frame: Frame) -> Counter[str]:
        return self.read_feed(frame)[0]

    def energy(self, frame: Frame) -> int | None:
        if not self.food.inspect(frame).hud_visible:
            return None
        roi = scale_bottom_anchored_roi((1005, 557, 40, 32), self.rt.capture_vertical_scale, pad_y=2)
        readings = [int(h.text) for h in self.rt.ocr(roi=roi, frame=frame)
                    if h.text.isdecimal() and h.score >= .8 and 0 <= int(h.text) <= 100]
        return readings[0] if len(readings) == 1 else None

    def collect(self, frame: Frame, attempt: Attempt | None = None, *, recovery: bool = False) -> Counter[str]:
        if not self.prompt(frame):
            return Counter()
        tracker = Receipts(*self.read_feed(frame))
        self.status("拾取并核对到账提示")
        self.guard()
        start = time.monotonic()
        tc._hold_binding_timed(self.adapter, "interact", 1.05)
        motion = self.moving if attempt is not None and not recovery else None
        stepped = False
        for _ in range(32):
            self.rt.sleep(.018 if stepped else .11)
            stepped = False
            current = self.hud()
            previous = tracker.total.copy()
            tracker.observe(*self.read_feed(current))
            added = tracker.total - previous
            if added:
                # 某一页到账之后即使切出，也不能丢失已核实的收获。
                self.book.receive(added, attempt, recovery=recovery)
                self.save_progress()
                self.status(f"本次拾取木材 {tracker.total.total()} 份")
            elapsed = time.monotonic() - start
            if elapsed >= 6.2:
                break
            if motion is not None:
                prompt = self.prompt(current)
                step = motion.next_step(current, elapsed, wood=tracker.total.total(), prompt=prompt)
                if step is not None:
                    if motion.sent == 1:
                        self.status(f"边走边核验 · 前往 {motion.transfer.next_tree.name}")
                    self.pulse(step)
                    stepped = True
                    continue
                if tracker.settled(elapsed) and not prompt:
                    break
            elif tracker.settled(elapsed) and not self.prompt(current):
                break
        if motion is not None and motion.sent:
            self.rt.sleep(.18)
        return tracker.total

    def peek(self, frame: Frame) -> None:
        """遮挡时先左右分步查看，确认拾取提示。恢复航向后才允许继续走位。"""
        if visible_score(frame) >= .25:
            return
        if self.opts.feedback:
            self.probe_canopy(frame)
            return
        dx = dy = 0
        for x, y in ((115, 55), (0, 0), (-115, 55), (0, 0)):
            self.pulse(Pulse(dx=x-dx, dy=y-dy, duration_ms=108))
            dx, dy = x, y
            self.rt.sleep(.14)
            view = self.hud()
            if x and (visible_score(view) >= .25 or self.prompt(view)):
                if self.prompt(view):
                    self.collect(view)
                self.pulse(Pulse(dx=-x, dy=-y, duration_ms=108))
                self.rt.sleep(.18)
                break

    def probe_canopy(self, frame: Frame, attempt: Attempt | None = None) -> None:
        """仅在树旁调整镜头。小步观察两侧背景，检测到俯视限位时不再下压。"""
        if self.timing is not None:
            self.timing.canopy_checks += 1
        self.status("检查树冠遮挡" if attempt is None else "检查树下掉落")
        undo: list[Pulse] = []
        anchor = SceneTrack(frame)
        amount = 60
        try:
            for _ in range(2):
                self.pulse(Pulse(dy=amount, duration_ms=100))
                undo.append(Pulse(dy=-amount, duration_ms=100))
                self.rt.sleep(.14)
                view = self.hud()
                track = SceneTrack(view)
                response = anchor.pitch_response(track)
                if response is not None and abs(response) < .8:
                    self.rt.sleep(.12)
                    view = self.hud()
                    track = SceneTrack(view)
                    response = anchor.pitch_response(track)
                limited = response is not None and abs(response) < .8 and anchor.unchanged(track)
                if limited:
                    # 到限位时该步没有生效，反向发等量输入反而会使视角漂移。
                    undo.pop()
                if self.prompt(view):
                    self.collect(view, attempt, recovery=attempt is not None)
                    return
                if (attempt is None and visible_score(view) >= .25) or limited or response is None:
                    return
                amount = round(min(90., max(30., 12. * amount / max(1., abs(response)))))
                anchor = track
        finally:
            if undo and not self.rt.stopped and self.adapter.foreground() and self.adapter.generation == self.generation:
                self.play(tuple(reversed(undo)))

    def ensure_stamina(self) -> None:
        """零值有闪烁动画。仅在可操作画面复核，复用原有补给开关和食物检查。"""
        previous = self.book.attempts[-1].levels if self.book.attempts else ()
        low = previous[-1:] == (0,)
        recheck = previous[-1:] == (1,)
        sweep = self.opts.pace == "sweep"
        low_sample = None
        if sweep and previous[-1:] in ((1,), (2,)):
            low = True
        for i in range(4):
            if i:
                self.rt.sleep(.12)
            frame = self.hud()
            status = self.food.inspect_resident(frame, hud_clear=True, now=time.monotonic())
            if not status.hud_visible:
                low_sample = None
                if not low and not recheck:
                    return
                continue
            needs_food = status.hunger_zero or status.low_stamina_toast
            if not needs_food:
                level = self.energy(frame)
                if level is None:
                    low_sample = None
                    continue
                if level >= (3 if sweep else 1):
                    return
                low = True
                if sweep and 0 < level == low_sample:
                    needs_food = True
                low_sample = level
            if needs_food:
                low = True
                if self.opts.feedback and time.monotonic() < self.food_ready_at:
                    continue
                if sweep and (not self.opts.auto_eat or not status.food_configured):
                    raise OrchardError("体力不足三次，未启用补给或快捷栏缺少食物")
                self.guard()
                ok, eaten, _ = tc._ensure_stamina(
                    self.rt, self.adapter, self.vision, self.food, frame, auto_eat=self.opts.auto_eat,
                    force_eat=True, dialogue_detector=self.dialogue,
                )
                if not ok:
                    raise OrchardError("体力不足，无法补给")
                if eaten:
                    if self.opts.feedback:
                        self.food_ready_at = time.monotonic() + 5.
                    if sweep:
                        for _ in range(6):
                            self.rt.sleep(.15)
                            restored = self.energy(self.hud())
                            if restored is not None and restored >= 3:
                                return
                        raise OrchardError("补给后未确认体力恢复，未挥斧")
                    return
        if low:
            raise OrchardError("无法确认体力已恢复，未挥斧")

    def swing(self, attempt: Attempt, frame: Frame) -> Frame:
        """同一次长按完成连击。动画期间工具图标会消失，停止输入后再等待恢复。"""
        self.guard()
        if not self.vision.is_axe_equipped(frame, runtime=self.rt):
            raise OrchardError("未识别到镐斧")
        tree = attempt.tree
        available = 3 - self.ledger.count(tree)
        if available <= 0:
            raise OrchardError("此树位已达到当日上限")
        # 中断也不退还已预留的次数，避免切出后重放同一段连击。
        self.ledger.count(tree, reserve=True, batch=available)
        attempt.reserved = available
        self.save_progress()
        self.status(f"{tree.name} · 挥斧，最多 {available} 次")
        samples = [frame]
        key = self.adapter.bindings.get("primary_action")
        self.guard()
        duration = (.16, 1.34, 2.60)[available - 1]
        try:
            self.adapter._down(key)
            start = time.monotonic()
            if self.timing is not None:
                self.timing.swing_at[tree.name] = start
            # 按实际经过时间调度。在松开鼠标之后才做数字 OCR 和写盘。
            checks = (.65, .92, 1.12, 1.28, 1.80, 1.94, 2.22, duration) if self.opts.feedback else (
                .65, 1.28, 1.94, duration)
            for deadline in checks:
                if deadline > duration:
                    continue
                self.adapter.wait(max(0., start + deadline - time.monotonic()), restore=False)
                self.guard()
                if deadline == duration or time.monotonic() - start >= duration:
                    break
                sample = self.rt.capture()
                status = self.food.inspect(sample)
                exhausted = status.hunger_zero or (
                    self.opts.feedback and status.hud_visible and status.low_stamina_toast)
                if deadline in (.65, 1.28, 1.94) or exhausted:
                    samples.append(sample)
                if exhausted:
                    if self.timing is not None:
                        self.timing.short_holds += 1
                    break
        finally:
            tc._release_binding(self.adapter, key)
        self.rt.sleep(.28)
        for _ in range(16):
            self.guard()
            current = self.rt.capture()
            if len(samples) < 6:
                samples.append(current)
            if self.vision.is_tool_visible(current, runtime=self.rt) and self.dialogue.detect(current) is None:
                break
            self.rt.sleep(.095)
        else:
            raise OrchardError("挥斧结束后操作界面未恢复")
        if samples[-1] is not current:
            samples.append(current)
        attempt.levels = tuple(v for f in samples if (v := self.energy(f)) is not None)
        self.rt.log(f"{tree.name} 挥斧期间体力读数 {attempt.levels}", detail=True)
        self.save_progress()
        return current

    def recover(self, attempt: Attempt, route: Route, travel: Travel) -> Point:
        """只在当前树附近补捡，复用最后一次定位。任何时候都不补挥。"""
        if not attempt.hit:
            raise OrchardError("未确认命中，停止寻找掉落")
        tree = attempt.tree
        self.status(f"{tree.name} · 查找掉落")
        at = travel((), tree.foot())
        for along in (None, False, True):
            if along is not None:
                step = route.pickup_step(tree, at, along=along)
                if not step:
                    continue
                at = travel(step, tree.foot())
            current = self.hud()
            if self.prompt(current):
                self.collect(current, attempt if route.near_target(tree, at) else None, recovery=True)
                break
        return at

    def check_other_side(self, tree: Tree, at: Point, route: Route, travel: Travel,
                         *, immediate: Attempt | None = None) -> Point:
        """只拾取。仅在当前目标未切换、位置明确且已确认命中时允许补记当棵。"""
        self.status(f"{tree.name} · 绕到背面拾取")
        try:
            rear = route.approach(at, travel, back_of=tree)
        except RouteBlocked:
            # 贴树时地图可能把脚下格判成障碍，此时游戏已经允许原地拾取。
            # 只检查当前的拾取提示，不再移动或挥斧，也不把散落物归给目标树。
            self.guard()
            frame = self.hud()
            if self.prompt(frame):
                self.collect(frame, recovery=True)
            raise
        except NoStand as error:
            if self.journal is None:
                raise
            self.journal.defer(tree)
            if self.timing is not None:
                self.timing.return_blocked += 1
            self.rt.log(f"{tree.name} 背面暂无安全站位，下次只复查掉落")
            return error.at
        before = self.book.total.total()
        frame = self.hud()
        if not self.prompt(frame):
            self.rt.sleep(.16)
            frame = self.hud()
        if self.prompt(frame):
            linked = immediate if route.near_target(rear.tree, rear.at) else None
            self.collect(frame, linked, recovery=True)
        if immediate is None and self.timing is not None:
            self.timing.return_checks += 1
            self.timing.return_wood += self.book.total.total() - before
        if self.journal is not None:
            self.journal.sync(self.book)
            self.journal.checked(tree)
        return rear.at

    @contextmanager
    def swing_view(self, tree: Tree, frame: Frame) -> Generator[Frame, None, None]:
        """站定后才横转镜头。保留较清晰的角度挥斧，在下一次移动之前回正。"""
        initial = visible_score(frame)
        if self.opts.pace != "sweep" or initial >= .25:
            yield frame
            return
        self.status(f"{tree.name} · 侧看树干")
        if self.timing is not None:
            self.timing.canopy_checks += 1
        direction = tree.side * self.opts.heading
        anchor = SceneTrack(frame)
        for sign in (direction, -direction):
            undo = []
            try:
                for _ in range(2):
                    self.pulse(Pulse(dx=sign * 144, duration_ms=110))
                    undo.append(Pulse(dx=-sign * 144, duration_ms=110))
                self.rt.sleep(.14)
                view = self.hud()
                threshold = max(.25, initial + .08)
                if visible_score(view) >= threshold:
                    self.rt.sleep(.08)
                    view = self.hud()
                    if visible_score(view) >= threshold:
                        if self.prompt(view) or self.feed(view):
                            raise OrchardError("侧看时发现旧掉落或通知，未挥斧")
                        yield view
                        return
            finally:
                if (undo and not self.rt.stopped and self.adapter.foreground()
                        and self.adapter.generation == self.generation):
                    self.play(tuple(reversed(undo)))
            if sign == direction:
                self.guard()
                if not anchor.restored(SceneTrack(self.hud())):
                    self.rt.sleep(.12)
                    if not anchor.restored(SceneTrack(self.hud())):
                        raise OrchardError("未确认镜头回正，停止转向，未挥斧")
        raise OrchardError("两侧仍有遮挡，请调整镜头后继续，未挥斧")

    def harvest(self, visit: Approach, route: Route, travel: Travel) -> Point | None:
        tree = visit.tree
        self.ensure_stamina()
        if self.opts.pace != "sweep":
            self.peek(self.hud())
        self.collect(self.hud())  # 原有掉落只加入整场总量。
        self.status(f"{tree.name} · 正对树干")
        self.play(visit.facing)
        frame = self.hud()
        if self.prompt(frame):
            self.collect(frame)
            frame = self.hud()
        if self.prompt(frame) or self.feed(frame):
            raise OrchardError("仍有旧掉落或通知，请先清理")
        with self.swing_view(tree, frame) as aimed:
            attempt = self.book.begin(tree, visit.at)
            after = self.swing(attempt, aimed)
        frame = after if aimed is frame else self.hud()
        if not self.prompt(frame):
            self.rt.sleep(.36)
            frame = self.hud()
        if self.opts.feedback and attempt.hit and not self.prompt(frame) and visible_score(frame) < .25:
            self.probe_canopy(frame, attempt)
            frame = self.hud()
        motion = None
        if (self.opts.pace == "flow" and not attempt.recovered and len(self.book.attempts) < self.goal and attempt.hit
                and attempt.levels[-1] > 0 and self.prompt(frame)):
            transfer = route.preview(visit)
            if transfer is not None:
                motion = MovingPickup(transfer, attempt.levels[0] - attempt.levels[-1])
        self.moving = motion
        try:
            self.collect(frame, attempt)
        finally:
            self.moving = None
            if motion is not None and self.timing is not None:
                self.timing.early_moves += int(motion.sent > 0)
                self.timing.fallbacks += int(bool(motion.stopped))
                self.timing.landing_waits += motion.waits
        measured = None
        if motion is not None and motion.sent:
            # 先结束上一棵的通知窗口，然后再按 M。不能把新地点的第二次拾取计入原树。
            if motion.stopped:
                self.rt.log(f"{tree.name} 预走停止，{motion.stopped}，重新定位", detail=True)
            measured = travel((), motion.transfer.next_tree.stand())
            current = self.hud()
            if self.prompt(current):
                self.collect(current, attempt if route.near_target(tree, measured) else None, recovery=True)
            measured = route.rejoin(motion.transfer, measured, travel)
        elif attempt.hit:
            current = self.hud()
            if self.prompt(current):
                self.collect(current, attempt, recovery=True)
            # 每次消耗不一定都会掉木材。读数仅用于决定是否多看一次，绝不补算收获。
            if self.opts.pace == "sweep" and route.grid is not None:
                if not attempt.confirmed:
                    at = travel((), tree.foot())
                    measured = self.check_other_side(tree, at, route, travel, immediate=attempt)
            elif attempt.direct.total() + attempt.recovered.total() < attempt.levels[0] - attempt.levels[-1]:
                measured = self.recover(attempt, route, travel)
        if self.opts.pace == "sweep" and not attempt.confirmed:
            reason = "未确认体力下降" if not attempt.hit else "未核实木材到账"
            self.save_progress()
            self.rt.log(f"{tree.name} {reason}，保留记录，不重复挥斧")
            if len(self.book.attempts) >= 3 and not any(a.hit for a in self.book.attempts[-3:]):
                raise OrchardError("连续三棵未确认命中，请检查朝向、地形与可用体力")
            return measured
        if not attempt.hit:
            raise OrchardError(f"{tree.name} 未确认体力下降，暂停检查站位、树龄和当日次数")
        if not attempt.confirmed:
            raise OrchardError(f"{tree.name} 体力已下降，未核实木材到账，暂停检查掉落")
        if self.aim is not None:
            self.aim.observe(attempt)
        self.status(f"{tree.name} · 已确认到账")
        self.save_progress()
        count = attempt.direct.total() + attempt.recovered.total()
        self.rt.log(f"{tree.name} 到账 {count} 份，已确认 {len(self.book.confirmed)} 棵，本场木材 {self.book.total.total()} 份")
        return measured

    def execute(self) -> bool:
        self.guard()
        if self.opts.mode == "orchard_scan":
            self.map_frame(scan=True)
            return True
        self.timing = RunTiming(time.monotonic())
        finished = False
        try:
            finished = self._execute_route()
            return finished
        finally:
            if self.timing.swing_at or self.timing.return_checks:
                try:
                    self.save_progress(final=True, finished=finished)
                except OSError as err:
                    # 比较页不可写时仍需保留原始的停止信号。
                    self.rt.log(f"林区对比记录保存失败，{err}", after_stop=True)

    def _execute_route(self) -> bool:
        if map_open(self.rt.capture(), self.rt.capture_vertical_scale):
            self.close_map()
        selection = self.opts.selection
        base, canvas = selection.load(self.folder) if selection else (self.map_frame(), None)
        if not tc.ensure_axe_equipped(self.rt, self.adapter, self.vision):
            raise OrchardError("请先装备镐斧")
        tc._ensure_walk_mode(self.rt, self.adapter, self.rt.capture())
        if selection and canvas is not None:
            self.aim = AimCalibration(self.folder, self.ledger.account, selection.version, self.opts.heading)
            live = self.map_frame()
            mark = player(live, scale=self.rt.capture_vertical_scale)
            if self.opts.pace == "sweep":
                at = self.map_position(base, live, None, canvas)
            else:
                at = locate(base, live, mark, self.rt.capture_vertical_scale)
            route = [Tree(f"T{i:02}", p, 1, 40.) for i, p in enumerate(selection.trees, 1)]
            grid, floor = terrain(canvas, selection)
        else:
            at = player(base, scale=self.rt.capture_vertical_scale)
            route = plan(base, at, self.rt.capture_vertical_scale)
            grid = floor = None
        route_image = canvas
        if self.opts.pace == "sweep":
            if selection is None:
                tiles = Atlas(base, self.rt.capture_vertical_scale)
                route_image = tiles.image
                selection = Selection("two_rows", [tree.center for tree in route], [])
                grid, floor = terrain(tiles.image, selection)
            self.journal = SweepJournal(self.folder, self.ledger.account, self.ledger.day, selection.version)
        attempted = {t.name for t in route if self.ledger.count(t)}
        navigator = Route(route, attempted, heading=self.opts.heading, interval=self.opts.interval,
                          grid=grid, floor=floor, adaptive=self.opts.feedback, sweep=self.opts.pace == "sweep",
                          atlas=route_image, aim=self.aim.offset if self.aim else None)
        self.goal = min(len(navigator.remaining), self.opts.limit)
        self.status("核对路线")
        self.rt.log(f"地图识别 {len(route)} 个目标，今日未尝试 {len(navigator.remaining)} 个，本轮上限 {self.opts.limit} 棵")
        if self.goal:
            self.save_progress()

        def travel(pulses: tuple[Pulse, ...], goal: Point) -> Point:
            self.play(pulses)
            return self.position(base, goal, canvas)

        pending = self.journal.returns(route, navigator.remaining) if self.journal else []
        for i in range(self.goal):
            self.status(f"前往第 {i+1} 棵")
            visit = navigator.approach(at, travel, prepare=self.view_steps if self.opts.feedback else None)
            if self.timing is not None:
                self.timing.aim_adjustments = navigator.aim_adjustments
            measured = self.harvest(visit, navigator, travel)
            if self.journal:
                pending = self.journal.returns(route, navigator.remaining)
            if i + 1 < self.goal or pending:
                at = measured or self.position(base, visit.tree.foot(), canvas)
        for tree in pending:
            self.guard()
            if not self.ledger.count(tree):
                raise OrchardError("折返目标缺少当日记录")
            at = self.check_other_side(tree, at, navigator, travel)
            self.save_progress()
        return self.journal is None or (not self.journal.blocked and len(self.book.confirmed) == self.goal)


def run_orchard(rt: tc.Runtime, params: Mapping[str, object]) -> bool:
    controller = None
    try:
        controller = Controller(rt, Options.parse(params))
        with progress_overlay(rt) as display:
            controller.display = display
            return controller.execute()
    except (OrchardError, OSError, json.JSONDecodeError, cv2.error) as error:
        rt.log(f"林区任务暂停，{error}")
        return False
    finally:
        if controller is not None:
            controller.adapter.release()
            if controller.opts.mode != "orchard_scan":
                details = "、".join(f"{k}×{n}" for k, n in controller.book.total.items()) or "无"
                rt.log(f"林区本次确认 {len(controller.book.confirmed)} 棵，全部木材通知 {details}", after_stop=True)
