"""前台林区砍树。地图扫描、人工选树执行和双排快捷路线共用一个控制器。"""
from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from contextlib import ExitStack
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path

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
    OrchardError, Point, Pulse, Receipts, Tree, aligned, locate, map_open, movement, plan,
    player, project, register, visible_score, wood_rows,
)
from maapetit.agent.orchard_map import Atlas, OX, OY, STEP, Selection, cell, ground, next_stop, publish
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
    """点击前持久化。每日按当前账号和参考地图坐标合并相邻树位。"""
    def __init__(self, folder: Path):
        self.day = server_day_key()
        self.folder = folder
        self.account = self._account()
        self.file = folder / f"daily-{self.account}.json"

    @staticmethod
    def _account() -> str:
        return hashlib.sha256(str(load_account_state().get("current_uid") or "default").encode()).hexdigest()[:16]

    def count(self, tree: Tree, *, reserve: bool = False) -> int:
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
                if n >= 3:
                    raise OrchardError("此树位今天已尝试三次")
                n += 1
                rows[key] = n
                write_json(self.file, {"day": self.day, "trees": rows})
            return n


class Controller:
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
        self.received: Counter[str] = Counter()
        self.done: list[str] = []
        self.by_tree: dict[str, dict[str, int]] = {}

    def save_progress(self) -> None:
        write_json(self.folder / "last_run.json", {
            "day": self.ledger.day,
            "map": self.opts.selection.version if self.opts.selection else "two_rows",
            "confirmed": self.by_tree,
            "total_wood": self.received.total(),
            "by_item": dict(self.received),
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
                    binding = self.adapter.bindings.get(positive if ms > 0 else negative)
                    held.append((abs(ms), binding))
                    stack.callback(tc._release_binding, self.adapter, binding)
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
                for ms, key in held:
                    if ms == end:
                        tc._release_binding(self.adapter, key)
                prev = end
            stack.pop_all()

    def hud(self) -> Frame:
        self.guard()
        frame = self.rt.capture()
        if not self.vision.is_tool_visible(frame, runtime=self.rt) or self.dialogue.detect(frame) is not None:
            raise OrchardError("当前不在可操作的游戏画面")
        return frame

    def map_frame(self, *, scan: bool = False) -> Frame:
        self.hud()
        if not self.rt.press_key("map", post_delay=1.1):
            raise OrchardError("未能打开地图")
        frame = self.rt.capture()
        if not map_open(frame, self.rt.capture_vertical_scale):
            raise OrchardError("未确认地图界面，停止输入")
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
                    self.rt.press_key("map", post_delay=.85)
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

    def walk(self, at: Point, dest: Point) -> None:
        pulses = movement(at, dest, self.opts.heading, self.opts.interval)
        for i, pulse in enumerate(pulses):
            if i:
                self.rt.sleep(.016)
            self.pulse(pulse)
        if pulses:
            self.rt.sleep(.20)

    def prompt(self, frame: Frame) -> bool:
        hit = self.pickup.detect(frame, runtime=self.rt)
        return hit is not None and hit.label == PICKUP_LABEL_PICK

    def feed(self, frame: Frame) -> Counter[str]:
        roi = scale_vertical_roi((0, 352, 310, 192), self.rt.capture_vertical_scale, anchor_y=360)
        return wood_rows(hit.text for hit in self.rt.ocr(roi=roi, frame=frame) if hit.score >= .85)

    def energy(self, frame: Frame) -> int | None:
        roi = scale_bottom_anchored_roi((1005, 557, 40, 32), self.rt.capture_vertical_scale, pad_y=2)
        readings = [int(h.text) for h in self.rt.ocr(roi=roi, frame=frame)
                    if h.text.isdecimal() and h.score >= .8 and 0 <= int(h.text) <= 100]
        return readings[0] if len(readings) == 1 else None

    def collect(self, frame: Frame) -> Counter[str]:
        if not self.prompt(frame):
            return Counter()
        tracker = Receipts(self.feed(frame))
        self.guard()
        tc._hold_binding_timed(self.adapter, "interact", 1.05)
        for i in range(26):
            self.rt.sleep(.11)
            current = self.hud()
            tracker.observe(self.feed(current))
            if i >= 14 and tracker.total.total() >= 3 and not self.prompt(current):
                break
        self.received.update(tracker.total)
        self.save_progress()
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

    def harvest(self, tree: Tree) -> None:
        frame = self.hud()
        ok, _, _ = tc._ensure_stamina(self.rt, self.adapter, self.vision, self.food, frame,
                                      auto_eat=self.opts.auto_eat, dialogue_detector=self.dialogue)
        if not ok:
            raise OrchardError("体力不足")
        self.peek(self.hud())
        self.collect(self.hud())  # 原有掉落只加入整场总量。
        self.pulse(Pulse(right_ms=tree.side * self.opts.heading * 95, duration_ms=95))
        self.rt.sleep(.19)
        frame = self.hud()
        if self.prompt(frame):
            self.collect(frame)
            frame = self.hud()
        if self.prompt(frame) or self.feed(frame):
            raise OrchardError("仍有旧掉落或通知，请先清理")
        before = self.energy(frame)
        hit = False
        for _ in range(3 - self.ledger.count(tree)):
            self.guard()
            if not self.vision.is_axe_equipped(frame, runtime=self.rt):
                raise OrchardError("未识别到镐斧")
            n = self.ledger.count(tree, reserve=True)
            self.guard()
            if not tc._tap_primary_action(self.rt, self.adapter, seconds=.13):
                raise OrchardError("挥斧输入失败")
            self.rt.sleep(1.02)
            frame = self.hud()
            now = self.energy(frame)
            if now is None or now == before:
                self.rt.sleep(.24)
                frame = self.hud()
                now = self.energy(frame)
            if now is None or (before is not None and not 0 < before - now <= 3):
                break
            hit |= before is not None
            before = now
            if now == 0 or n == 3:
                break
        items = self.collect(frame)
        if hit and items.total() < 3:
            if not self.prompt(self.hud()):
                self.pulse(Pulse(right_ms=-tree.side * self.opts.heading * 160, duration_ms=160))
                self.rt.sleep(.25)
            items.update(self.collect(self.hud()))
        if not hit or not items:
            raise OrchardError(f"{tree.name} 缺少体力下降或木材到账证据，暂不计入")
        self.done.append(tree.name)
        self.by_tree[tree.name] = dict(items)
        self.save_progress()
        self.rt.log(f"{tree.name} 到账 {items.total()} 份，已确认 {len(self.done)} 棵，本场木材 {self.received.total()} 份")

    def execute(self) -> bool:
        self.guard()
        if self.opts.mode == "orchard_scan":
            self.map_frame(scan=True)
            return True
        self.save_progress()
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
            grid = ground(canvas, selection)
        else:
            at = player(base, scale=self.rt.capture_vertical_scale)
            route = plan(base, at, self.rt.capture_vertical_scale)
            grid = None
        remaining = {t.name: t.center for t in route if self.ledger.count(t) == 0}
        self.rt.log(f"地图识别 {len(route)} 个目标，今日未尝试 {len(remaining)} 个，本轮上限 {self.opts.limit} 棵")
        while remaining and len(self.done) < self.opts.limit:
            if grid is None:
                tree = next(t for t in route if t.name in remaining)
            else:
                tree, _ = next_stop(grid, at, remaining)
            for _ in range(45):
                if aligned(at, tree, route):
                    break
                dest = tree.stand()
                if grid is not None:
                    tree, path = next_stop(grid, at, {tree.name: tree.center})
                    dest = tree.stand()
                    if path:
                        dest = path[0]
                        # 只合并共线格子，不抄近路穿过障碍。
                        x, y = cell(at)
                        prev = Point(x * STEP - OX, y * STEP - OY)
                        for waypoint in path[1:6]:
                            if (waypoint.x + prev.x, waypoint.y + prev.y) != (2 * dest.x, 2 * dest.y):
                                break
                            prev, dest = dest, waypoint
                    if not path or dest.distance(at) < 2:
                        dest = tree.stand()
                self.walk(at, dest)
                new = self.position(base, dest, canvas)
                if new.distance(at) < 2 and not aligned(new, tree, route):
                    raise OrchardError("移动无进展，请检查朝向、地形和障碍")
                if new.distance(dest) > max(12., at.distance(dest) * .8):
                    raise OrchardError("移动方向或距离与计划不符，请重新定位")
                at = new
            else:
                raise OrchardError("未能确认正对树干的站位")
            self.harvest(tree)
            del remaining[tree.name]
            if remaining and len(self.done) < self.opts.limit:
                at = self.position(base, tree.center, canvas)
        return True


def run_orchard(rt: tc.Runtime, params: Mapping[str, object]) -> bool:
    controller = None
    try:
        controller = Controller(rt, Options.parse(params))
        return controller.execute()
    except (OrchardError, OSError, json.JSONDecodeError, cv2.error) as error:
        rt.log(f"林区任务暂停，{error}")
        return False
    finally:
        if controller is not None:
            controller.adapter.release()
            if controller.opts.mode != "orchard_scan":
                details = "、".join(f"{k}×{n}" for k,n in controller.received.items()) or "无"
                rt.log(f"林区本次确认 {len(controller.done)} 棵，全部木材通知 {details}", after_stop=True)
