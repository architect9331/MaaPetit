"""前台林区砍树。地图扫描、人工选树执行和双排快捷路线共用一个控制器。"""
from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Mapping
from contextlib import ExitStack
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import time

import cv2
import numpy as np

from maapetit.agent.account_state import account_state_lock, account_state_path, load_account_state
from maapetit.agent.daily.clock import server_day_key
from maapetit.agent.daily.exploration import PICKUP_LABEL_PICK
from maapetit.agent.file_io import write_json
from maapetit.agent.game_view import scale_bottom_anchored_roi, scale_vertical_roi
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.map_return import locate_player_on_map_4way
from maapetit.agent.orchard import (
    OrchardError, Point, Pulse, Receipts, Tree, locate, map_open, plan,
    player, project, read_receipt, register, visible_score,
)
from maapetit.agent.orchard_harvest import Attempt, HarvestLog
from maapetit.agent.orchard_map import Atlas, OX, OY, Selection, publish, terrain
from maapetit.agent.orchard_navigation import Approach, Route, Travel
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
        return cls(mode, interval, limit, 1 if direction == "north" else -1, eat, selection)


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

    def count(self, tree: Tree, *, reserve: bool = False, batch: int = 1) -> int:
        with account_state_lock():
            if self.day != server_day_key() or self._account() != self.account:
                raise OrchardError("账号或游戏日发生变化，请重新启动任务")
            rows = {}
            if self.file.exists():
                data = json.loads(self.file.read_text(encoding="utf8"))
                if data["day"] == self.day:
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
                write_json(self.file, {"day": self.day, "trees": rows})
            return n


class Controller:
    display: Callable[[str], None] | None = None
    goal = 0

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
            self.display(f"林区 · {phase}\n已确认 {len(self.book.confirmed)} / {self.goal or '—'}　"
                         f"关联木材 {attributed}　总计 {self.book.total.total()}\n{subtitle}")
        except (OSError, RuntimeError):
            self.display = None

    def save_progress(self) -> None:
        write_json(self.folder / "last_run.json", {
            "day": self.ledger.day,
            "map": self.opts.selection.version if self.opts.selection else "two_rows",
            **self.book.snapshot(),
        })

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
        for _ in range(32):
            self.guard()
            frame = self.rt.capture()
            is_map = map_open(frame, self.rt.capture_vertical_scale)
            ready = is_map if opening else (
                not is_map and self.vision.is_tool_visible(frame, runtime=self.rt)
            )
            stable = stable + 1 if ready else 0
            if stable >= 2:
                return frame
            self.rt.sleep(.085)
        raise OrchardError("地图切换超时，停止输入")

    def close_map(self) -> None:
        self.guard()
        if not map_open(self.rt.capture(), self.rt.capture_vertical_scale):
            raise OrchardError("未确认地图，拒绝切换")
        tc._hold_binding_timed(self.adapter, "map", .14)
        self.rt.sleep(.35)
        self._wait_map(False)
        self.hud()

    def map_frame(self, *, scan: bool = False) -> Frame:
        self.guard()
        if not map_open(self.rt.capture(), self.rt.capture_vertical_scale):
            self.hud()
            tc._hold_binding_timed(self.adapter, "map", .14)
            self.rt.sleep(.45)
        frame = self._wait_map(True)
        try:
            try:
                player(frame, scale=self.rt.capture_vertical_scale)
            except OrchardError:
                # 视口可能停留在刚刚拖动过的位置。复用主线地图搜索，避免把边缘箭头当玩家。
                found = locate_player_on_map_4way(self.rt, max_swipes=8)
                if not found["found"] or found["frame"] is None:
                    raise OrchardError("当前视野找不到角色，请打开地图重新定位") from None
                frame = found["frame"]
                player(frame, scale=self.rt.capture_vertical_scale)
            if scan:
                self.scan(frame)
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
        self.rt.log(f"扫描完成，{len(atlas.frames)} 个视野，{len(atlas.points)} 个候选。请打开林区目录的picker.html，黑色区域未覆盖。")

    def position(self, base: Frame, goal: Point, canvas: Frame | None) -> Point:
        frame = self.map_frame()
        scale = self.rt.capture_vertical_scale
        try:
            return locate(base, frame, goal, scale)
        except OrchardError:
            if canvas is None:
                raise
        x = max(0, min(canvas.shape[1] - 1280, round(goal.x + OX) - 640))
        y = max(0, min(canvas.shape[0] - 720, round(goal.y + OY) - 360))
        local = project(register(canvas[y:y+720, x:x+1280], frame), player(frame, scale=scale))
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
        for _ in range(32):
            self.rt.sleep(.11)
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
            if elapsed >= 6.2 or (tracker.settled(elapsed) and not self.prompt(current)):
                break
        return tracker.total

    def peek(self, frame: Frame) -> None:
        """遮挡时先左右分步查看，确认拾取提示。恢复航向后才允许继续走位。"""
        if visible_score(frame) >= .25:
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

    def ensure_stamina(self) -> None:
        """零值有闪烁动画。仅在可操作画面复核，复用原有补给开关和食物检查。"""
        previous = self.book.attempts[-1].levels if self.book.attempts else ()
        low = previous[-1:] == (0,)
        recheck = previous[-1:] == (1,)
        for i in range(4):
            if i:
                self.rt.sleep(.12)
            frame = self.hud()
            status = self.food.inspect_resident(frame, hud_clear=True, now=time.monotonic())
            if not status.hud_visible:
                if not low and not recheck:
                    return
                continue
            if status.hunger_zero or status.low_stamina_toast:
                low = True
                self.guard()
                ok, eaten, _ = tc._ensure_stamina(
                    self.rt, self.adapter, self.vision, self.food, frame, auto_eat=self.opts.auto_eat,
                    force_eat=True, dialogue_detector=self.dialogue,
                )
                if not ok:
                    raise OrchardError("体力不足，无法补给")
                if eaten:
                    return
            elif (level := self.energy(frame)) is not None:
                if level > 0:
                    return
                low = True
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
            # 按实际经过时间调度。在松开鼠标之后才做数字 OCR 和写盘。
            for deadline in (.65, 1.28, 1.94, duration):
                if deadline > duration:
                    continue
                self.adapter.wait(max(0., start + deadline - time.monotonic()), restore=False)
                self.guard()
                if deadline == duration or time.monotonic() - start >= duration:
                    break
                sample = self.rt.capture()
                samples.append(sample)
                if self.food.inspect(sample).hunger_zero:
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

    def harvest(self, visit: Approach, route: Route, travel: Travel) -> Point | None:
        tree = visit.tree
        self.ensure_stamina()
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
        attempt = self.book.begin(tree, visit.at)
        frame = self.swing(attempt, frame)
        if not self.prompt(frame):
            self.rt.sleep(.36)
            frame = self.hud()
        self.collect(frame, attempt)
        measured = None
        if attempt.hit:
            current = self.hud()
            if self.prompt(current):
                self.collect(current, attempt, recovery=True)
            # 每次消耗不一定都会掉木材。读数仅用于决定是否多看一次，绝不补算收获。
            if attempt.direct.total() + attempt.recovered.total() < attempt.levels[0] - attempt.levels[-1]:
                measured = self.recover(attempt, route, travel)
        if not attempt.hit:
            raise OrchardError(f"{tree.name} 未确认体力下降，暂停检查站位、树龄和当日次数")
        if not attempt.confirmed:
            raise OrchardError(f"{tree.name} 体力已下降，未核实木材到账，暂停检查掉落")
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
        if map_open(self.rt.capture(), self.rt.capture_vertical_scale):
            self.close_map()
        selection = self.opts.selection
        base, canvas = selection.load(self.folder) if selection else (self.map_frame(), None)
        if not tc.ensure_axe_equipped(self.rt, self.adapter, self.vision):
            raise OrchardError("请先装备镐斧")
        tc._ensure_walk_mode(self.rt, self.adapter, self.rt.capture())
        if selection and canvas is not None:
            live = self.map_frame()
            mark = player(live, scale=self.rt.capture_vertical_scale)
            at = locate(base, live, mark, self.rt.capture_vertical_scale)
            route = [Tree(f"T{i:02}", p, 1, 40.) for i, p in enumerate(selection.trees, 1)]
            grid, floor = terrain(canvas, selection)
        else:
            at = player(base, scale=self.rt.capture_vertical_scale)
            route = plan(base, at, self.rt.capture_vertical_scale)
            grid = floor = None
        attempted = {t.name for t in route if self.ledger.count(t)}
        navigator = Route(route, attempted, heading=self.opts.heading, interval=self.opts.interval,
                          grid=grid, floor=floor)
        self.goal = min(len(navigator.remaining), self.opts.limit)
        self.status("核对路线")
        self.rt.log(f"地图识别 {len(route)} 个目标，今日未尝试 {len(navigator.remaining)} 个，本轮上限 {self.opts.limit} 棵")
        if self.goal:
            self.save_progress()

        def travel(pulses: tuple[Pulse, ...], goal: Point) -> Point:
            self.play(pulses)
            return self.position(base, goal, canvas)

        for i in range(self.goal):
            self.status(f"前往第 {i+1} 棵")
            visit = navigator.approach(at, travel)
            measured = self.harvest(visit, navigator, travel)
            if i + 1 < self.goal:
                at = measured or self.position(base, visit.tree.foot(), canvas)
        return True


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
