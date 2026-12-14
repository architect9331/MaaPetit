"""B 版林区短步与画面跟踪。画面只决定是否继续移动，到站和挥斧仍依赖地图。"""
from __future__ import annotations

from dataclasses import dataclass
import math

import cv2
import numpy as np

from .img_types import Frame
from .orchard import Point, Pulse, Tree


@dataclass(frozen=True)
class Transfer:
    """同一排已检查过的短路段，第一段退出树旁，第二段走向相邻树位。"""
    tree: Tree
    next_tree: Tree
    steps: tuple[Pulse, ...]


def look_while_walking(steps: tuple[Pulse, ...]) -> tuple[Pulse, ...]:
    """遮挡时在路途中短暂调整俯仰，保持水平朝向，抵达前恢复原角度。"""
    if sum(p.duration_ms for p in steps) < 360 or len(steps) < 3 or any(p.dx or p.dy for p in steps):
        return steps
    first, last = steps[0], steps[-1]
    tilt = min(48, first.duration_ms // 2, last.duration_ms // 2)
    return (Pulse(first.right_ms, first.forward_ms, 0, tilt, first.duration_ms), *steps[1:-1],
            Pulse(last.right_ms, last.forward_ms, 0, -tilt, last.duration_ms))


class SceneTrack:
    """跟踪角色两侧树干及地表角点。剔除固定界面和角色动画，再用往返光流排除误配。"""

    def __init__(self, frame: Frame):
        view = cv2.resize(frame, (640, 360), interpolation=cv2.INTER_AREA)
        self.gray = cv2.cvtColor(view, cv2.COLOR_BGR2GRAY)
        mask = np.zeros_like(self.gray)
        mask[78:295, 82:552] = 255
        mask[115:274, 267:373] = 0  # 角色
        mask[:120, :190] = 0
        mask[166:, :164] = 0       # 到账提示
        mask[173:, 396:] = 0       # 交互、体力与工具栏
        # 低饱和树干、棕色树干和地面优先。树叶本身会抖动，不能只跟踪一处树冠。
        hue, saturation, value = cv2.split(cv2.cvtColor(view, cv2.COLOR_BGR2HSV))
        mask[(value < 15) | ((hue > 36) & (hue < 97) & (saturation > 100))] = 0
        self.points = cv2.goodFeaturesToTrack(self.gray, 128, .009, 7, mask=mask, blockSize=5)

    @property
    def usable(self) -> bool:
        return self.points is not None and len(self.points) >= 10

    def _vectors(self, current: SceneTrack) -> tuple[Frame, Frame] | None:
        if not self.usable or not current.usable:
            return None
        a = self.points
        b, ok, _ = cv2.calcOpticalFlowPyrLK(self.gray, current.gray, a, np.empty_like(a), winSize=(21, 21), maxLevel=3)
        if b is None or ok is None:
            return None
        back, reverse, _ = cv2.calcOpticalFlowPyrLK(current.gray, self.gray, b, np.empty_like(b),
                                                   winSize=(21, 21), maxLevel=3)
        if back is None or reverse is None:
            return None
        valid = ((ok[:, 0] > 0) & (reverse[:, 0] > 0)
                 & (np.linalg.norm((back-a)[:, 0], axis=1) <= 1.6))
        if np.count_nonzero(valid) < max(8, len(a) * .22):
            return None
        return a[valid, 0], (a-b)[valid, 0]

    def restored(self, current: SceneTrack) -> bool:
        """角色未移动时，两侧背景都应回到原位；画面变化过大时拒绝继续转向。"""
        pair = self._vectors(current)
        if pair is None:
            return False
        points, shifts = pair
        for mask in (points[:, 0] < 265, points[:, 0] > 375):
            if mask.sum() < 4 or np.median(np.linalg.norm(shifts[mask], axis=1)) > 3:
                return False
        return True

    def pitch_response(self, current: SceneTrack) -> float | None:
        """两侧背景须同向移动。用位移大小判断俯仰限位，不把树叶抖动当成镜头响应。"""
        pair = self._vectors(current)
        if pair is None:
            return None
        points, shifts = pair
        sides = (shifts[points[:, 0] < 265], shifts[points[:, 0] > 375])
        if min(map(len, sides)) < 5:
            return None
        left, right = (np.median(side, axis=0) for side in sides)
        dy = float((left[1] + right[1]) / 2)
        if (abs(left[1] - right[1]) > max(1.4, abs(dy)*.55)
                or abs(left[0] + right[0]) > max(3., abs(dy))):
            return None
        return dy

    def unchanged(self, current: SceneTrack) -> bool:
        """排除角色和通知区域，只有两侧同时静止才允许等一个迟到的帧。"""
        delta = cv2.absdiff(self.gray, current.gray)
        return all(float(np.mean(band > 12)) < .04 for band in (
            delta[120:265, 165:262], delta[80:170, 382:530]))

    def follows(self, current: SceneTrack, step: Pulse) -> bool:
        """画面运动应与按键方向相反。只做继续或停止的判断，不积分出绝对树位。"""
        if step.dx or step.dy:
            return False
        pair = self._vectors(current)
        if pair is None:
            return False
        points, shifts = pair
        # 低机位前进时，两侧树干向外分开。只看整幅画面的平移会把这种运动判成静止。
        if abs(step.forward_ms) > 3 * abs(step.right_ms):
            x = points[:, 0]
            along = shifts * (1 if step.forward_ms > 0 else -1)
            left, right = along[x < 265], along[x > 375]
            if (min(len(left), len(right)) >= 6
                    and np.median(left[:, 0]) > 1.25 and np.median(right[:, 0]) < -1.25
                    and np.median(along[:, 1]) < -.65 and np.mean(along[:, 1] < 0) > .62):
                return True
        center = np.median(shifts, axis=0)
        length = math.hypot(*center)
        if not 1.5 <= length <= 80:
            return False
        close = np.linalg.norm(shifts - center, axis=1) <= max(3., length * .42)
        if np.count_nonzero(close) < max(7, len(shifts) * .5):
            return False
        span = np.ptp(points[close], axis=0)
        if max(span) < 80:
            return False
        command = math.hypot(step.right_ms, step.forward_ms)
        projection = step.right_ms * center[0] - step.forward_ms * center[1]
        return bool(command and projection >= .62 * command * length)


class MovingPickup:
    """只在本棵已有回执且提示消失后提前走位。任一疑点都会取消剩余步子。"""

    def __init__(self, transfer: Transfer, expected: int):
        self.transfer = transfer
        self.expected = expected
        self.sent = 0
        self.stopped = ""
        self.anchor: SceneTrack | None = None
        self.clear_since: float | None = None
        self.waiting = False
        self.waits = 0

    def next_step(self, frame: Frame, elapsed: float, *, wood: int, prompt: bool) -> Pulse | None:
        if self.stopped or self.sent >= len(self.transfer.steps):
            return None
        if prompt:
            self.clear_since = None
            if self.sent:
                self.stopped = "拾取提示再次出现"
            return None
        if self.clear_since is None:
            self.clear_since = elapsed
        if self.expected < 1 or wood < self.expected or elapsed < 1.25 or elapsed - self.clear_since < .12:
            return None
        current = SceneTrack(frame)
        if not current.usable:
            self.stopped = "树干或地面特征不足"
            return None
        steps = self.transfer.steps
        if self.anchor is not None and not self.anchor.follows(current, steps[self.sent-1]):
            if not self.waiting and self.anchor.unchanged(current) and elapsed < 5.55:
                # 此时不能再发移动。保留原锚点，下一帧继续读到账通知并复查。
                self.waiting = True
                self.waits += 1
                return None
            self.stopped = "画面与预期位移不符"
            return None
        self.waiting = False
        self.anchor = current
        result = steps[self.sent]
        if elapsed + result.duration_ms / 1000 >= 5.95:
            self.stopped = "本次拾取窗口即将结束"
            return None
        self.sent += 1
        return result
