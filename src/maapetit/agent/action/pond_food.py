"""Low-stamina food on a bridge. No sleeps or OCR in the walking loop."""

import time

import cv2
import numpy as np

from maapetit.agent.stamina import StaminaService
from maapetit.agent.task_control import task_time

# Normalized 12 x 16 silhouettes from the recorded HUD. Include 7/8/9
# to confirm recovery without confusing a low 6 with an 8.
_DIGITS = (
    "0f0 3f8 7fc 79e f1e e0e e0e e0f e0f e0e e0e e0e f1e 7fc 3fc 1f8",
    "01e 03f fff fff 03f 03f 01f 01f 01f 01f 01f 01f 01f 01f 01f 01e",
    "1fc ffe ffe f1f 00f 00f 00f 00e 01e 03c 078 1f0 3e0 fff fff fff",
    "3f8 ffc 7fe 61e 00e 01e 03c 0f8 0fc 0fe 00f 00f 40f 7ff ffe 7fc",
    "01e 03e 03e 07e 0fe 0fe 1ce 3ce 38e 70e fff fff fff 01e 00e 00e",
    "ffe ffe ffe f80 f80 f80 ffc ffe ffe 00f 00f 00f 00f f3f ffe ffc",
    "00e 07e 0fe 1e0 3c0 380 3bc ffe fff f8f f87 f87 387 3ff 1fe 0fc",
    "fff fff fff 00f 00e 01e 01e 03c 03c 038 078 078 0f0 0f0 0e0 1e0",
    "0f8 1fe 3fe 38f 387 38f 3de 1fc 1fe 38f f07 f07 f07 fdf 3fe 1fc",
    "0f0 3fc 3fe f8e f0f f07 f0f fdf 3ff 3ff 00e 00e 01c 07c 3f8 3e0",
)
_GLYPHS = np.array(
    [
        [[int(bit) for bit in f"{int(row, 16):012b}"] for row in digit.split()]
        for digit in _DIGITS
    ],
    np.uint8,
)


def six_digit(frame, key, scale=1.0, zero=False):
    """Recognize an isolated HUD digit, including a restored 7, 8 or 9."""
    if key is None:
        return None
    x = key[0] - round(87 * scale)
    y = key[1] - 51
    width = round(48 * scale)
    if (
        x < 0
        or y < 0
        or width < 1
        or x + width > frame.shape[1]
        or y + 39 > frame.shape[0]
    ):
        return None
    roi = frame[y : y + 39, x : x + width, :3]
    if width != 48:
        roi = cv2.resize(roi, (48, 39))
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    orange = cv2.inRange(
        hsv,
        np.array((2, 95, 100), dtype=np.uint8),
        np.array((22, 255, 255), dtype=np.uint8),
    )
    orange[cv2.subtract(roi[:, :, 2], roi[:, :, 1]) < 43] = 0
    white = cv2.inRange(
        hsv,
        np.array((0, 0, 180), dtype=np.uint8),
        np.array((180, 88, 255), dtype=np.uint8),
    )
    mask = cv2.bitwise_or(orange, white)
    # The bright arc lies to the right of the number.
    mask[:, 39:] = 0
    _, labels, stats, _ = cv2.connectedComponentsWithStats(mask)
    for i, (xx, yy, w, h, area) in enumerate(stats[1:], 1):
        if not (
            4 <= w <= 16
            and 13 <= h <= 20
            and 35 <= area <= 155
            and 21 <= xx + w / 2 <= 30
            and 18 <= yy + h / 2 <= 25
        ):
            continue
        row = mask[yy : yy + h]
        if np.count_nonzero(row[:, :xx]) + np.count_nonzero(row[:, xx + w :]) > 14:
            continue
        shape = (labels[yy : yy + h, xx : xx + w] == i).astype(np.uint8)
        norm = cv2.resize(shape, (12, 16), interpolation=cv2.INTER_NEAREST)
        scores = (_GLYPHS & norm).sum((1, 2)) / (_GLYPHS | norm).sum((1, 2))
        second, best = np.argsort(scores)[-2:]
        if scores[best] < 0.69 or scores[best] - scores[second] < 0.055:
            return None
        if best == 0 and not zero:
            return None
        return int(best)
    return None


class SixTravelFood:
    """Two consecutive readings on the long crossing, one food tap at most."""

    read_digit = staticmethod(six_digit)
    window_end = 1.25
    # The food HUD can be hidden for an entire first cast after the crossing.
    # This is only a receipt timeout. It never schedules another key press.
    confirm_seconds = 20.0

    def __init__(self, session):
        self.session = session
        self.service = StaminaService(
            session.rt,
            session.food,
            auto_eat=session.auto_eat,
            metrics=session.count.eat_metrics,
        )
        self.last = None
        self.streak = 0
        self.last_seen = -100.0
        self.last_try = -100.0
        self.pending = None
        self.last_probe = -100.0
        self.last_leg = -1
        self.restore_sample = None

    def _observe(self, frame, *, moving=False, elapsed=0.0):
        s = self.session
        if not s.auto_eat or not s.food.ready or s.rt.stopped:
            return
        now = time.monotonic()
        if now - self.last_probe < 0.055:
            return
        self.last_probe = now
        status, key = s.food._inspect_with_key(frame)
        if self.pending is not None and now - self.pending > self.confirm_seconds:
            self.pending = self.restore_sample = None
            s.route.event("travel_food unconfirmed")
        if not key or (not status.food_configured and self.pending is None):
            self.streak = 0
            self.restore_sample = None
            return
        digit = self.read_digit(frame, key, s.food.horizontal_scale(), status.hunger_zero)
        if self.pending is not None:
            # A visible, light-coloured nonempty numeric display is positive
            # evidence of recovery. A disappearing HUD alone is not.
            if now - self.pending >= 0.25:
                x, y = key
                scale = s.food.horizontal_scale()
                roi = frame[
                    y - 44 : y - 16, x - round(87 * scale) : x - round(39 * scale)
                ]
                bright = cv2.inRange(
                    cv2.cvtColor(roi, cv2.COLOR_BGR2HSV),
                    np.array((0, 0, 180), dtype=np.uint8),
                    np.array((180, 88, 255), dtype=np.uint8),
                )
                # Exclude the bright curved stamina bar. Two distinct pale glyphs
                # at their HUD baselines suffice even if the display fades immediately.
                if bright.shape[1] != 48:
                    bright = cv2.resize(
                        bright, (48, 28), interpolation=cv2.INTER_NEAREST
                    )
                glyphs = [
                    (int(x0), int(width))
                    for x0, y0, width, height, area in cv2.connectedComponentsWithStats(
                        bright
                    )[2][1:]
                    if 3 <= y0 <= 10
                    and 4 <= width <= 16
                    and 12 <= height <= 20
                    and 34 <= area <= 155
                    and x0 + width <= 38
                ]
                pair = any(
                    3 <= x0 <= 15 and 17 <= x1 <= 28 and 10 <= x1 - x0 <= 18
                    for x0, _ in glyphs
                    for x1, _ in glyphs
                )
                # A single pale shape might be the gauge. Require the same
                # recognized high digit in two distinct, closely spaced frames.
                previous, self.restore_sample = self.restore_sample, None
                if status.hunger_zero or status.low_stamina_toast:
                    return
                confirmed = pair and digit is None
                if len(glyphs) == 1 and digit in (7, 8, 9):
                    self.restore_sample = (digit, now, frame)
                    confirmed = (
                        previous is not None
                        and previous[0] == digit
                        and 0 < now - previous[1] <= 0.42
                        and previous[2] is not frame
                    )
                if confirmed:
                    self.restore_sample = None
                    s.count.eats += 1
                    s.route.event("travel_food restored")
                    self.pending = None
                    self.on_confirmed()
                return
        if digit is None or digit > 6:
            self.streak = 0
            return
        self.streak = (
            self.streak + 1
            if digit == self.last and 0 < now - self.last_seen < 0.42
            else 1
        )
        self.last, self.last_seen = digit, now
        if not (
            moving
            and 0.06 <= elapsed < self.window_end
            and self.streak >= 2
            and s.route.leg != self.last_leg
            and now - self.last_try > 8
            and s.adapter.foreground()
        ):
            return
        if s.dialog.detect(frame) is not None:
            return
        from maapetit.agent.fishing_vision import has_fishing_blocking_popup_cue

        if has_fishing_blocking_popup_cue(frame):
            return
        if not self.before_press():
            return
        self.last_try = now
        self.last_leg = s.route.leg
        self.streak = 0
        self.restore_sample = None
        ok = self.service.try_portable_food(frame)
        if ok:
            self.pending = now
        s.route.event(
            f"travel_food low={digit} key_sent={int(bool(ok))} leg={s.route.leg}"
        )

    def observe(self, frame, *, moving=False, elapsed=0.0):
        s = self.session
        r = s.route
        if (
            frame is None
            or s.rt.stopped
            or r.hold_generation is None
            or r.hold_generation != s.adapter.generation
            or not s.adapter.foreground()
        ):
            self.streak = 0
            return
        if self.pending is not None and (
            s.count.eats != self.eats_before
            or r.leg not in (self.last_leg, self.last_leg + 1)
            or s.adapter.generation != self.sent_generation
        ):
            self.pending = self.restore_sample = None
            r.event("travel_food expired_or_superseded")
            return
        if moving and (r.station.double or s.adapter.buttons or s.stop.timed_stop()):
            self.streak = 0
            return
        if moving and self.pending is None:
            if frame is getattr(self, "previous_frame", None):
                return
            self.previous_frame = frame
        if moving and self.pending is None and getattr(self, "leg", None) != r.leg:
            self.streak = 0
            self.leg = r.leg
        self._observe(frame, moving=moving, elapsed=elapsed)

    def before_press(self):
        s = self.session
        s.route.check_motion()
        self.eats_before = s.count.eats
        self.sent_generation = s.adapter.generation
        self.sent_at = task_time.monotonic()
        return not s.adapter.buttons and not s.stop.timed_stop()

    def on_confirmed(self):
        s = self.session
        s.count.eat_metrics.grace_until = max(
            s.count.eat_metrics.grace_until, self.sent_at + 5.0
        )
        s.rt.log(f"换边途中体力为 {self.last}，已进食并确认恢复。")
