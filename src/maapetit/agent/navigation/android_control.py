"""General Android-control facade for the Windows MaaPetit client.

PetitMeow's useful architecture idea is separation: device transport and safe
input primitives must not be buried inside one task.  This module is the PC-side
entry point for that foundation.  ``MuMuAndroidForegroundInput`` stays the
transport; task code talks to this normalized, guardable session instead of
checking ``platform_mode == 'mumu_adb'`` or reaching into controller internals.

The MaaPetit runtime normalizes screenshots to a 1280x720 reference frame, so
all coordinates crossing this API are reference-frame pixels.
"""

from __future__ import annotations

from dataclasses import dataclass, field, fields
import json
import os
from pathlib import Path
from types import TracebackType
from typing import Any

ANDROID_REFERENCE_WIDTH = 1280
ANDROID_REFERENCE_HEIGHT = 720


@dataclass(frozen=True)
class AndroidTouchLayout:
    """Touch targets in the 1280x720 MaaPetit reference frame.

    Defaults mirror the shipped MuMu 12 "Petit Planet" key map.  A user can
    override individual values in ``config/mumu_android_layout.json`` (or via
    ``MAA_PETIT_MUMU_LAYOUT``) without patching source, following PetitMeow's
    calibration-override idea.
    """

    joystick_center: tuple[int, int] = (266, 521)
    joystick_radius: int = 100
    staring_center: tuple[int, int] = (930, 300)
    staring_half_x: int = 260
    staring_half_y: int = 150
    action_button: tuple[int, int] = (1106, 524)
    secondary_button: tuple[int, int] = (969, 589)
    tool_ring_button: tuple[int, int] = (113, 137)
    interact_button: tuple[int, int] = (819, 413)
    # Optional per-user calibration for further logical actions, e.g.
    # {"backpack": [1208, 50], "events": [800, 46]}.  Empty means only the
    # shipped MuMu tool-ring / interact targets are known.
    key_targets: dict[str, tuple[int, int]] = field(default_factory=lambda: {
        # Verified on the 1280x720 MuMu HUD (2026-12-15) by tapping each icon
        # and confirming its panel opened: backpack, events, Star Bay, Gacha,
        # Lumi footprints, phone, camera and the emote/action wheel.  Other
        # logical actions intentionally have no default until calibrated.
        "backpack": (1212, 55),
        "events": (800, 50),
        "gacha": (879, 49),
        "star_bay": (970, 50),
        "footprints": (1032, 51),
        "phone": (61, 49),
        "camera": (125, 659),
        "emote": (44, 659),
        "action_wheel": (44, 659),
    })


DEFAULT_ANDROID_TOUCH_LAYOUT = AndroidTouchLayout()


def _validated_layout_value(name: str, value: Any) -> tuple[int, int] | int:
    if name in {"joystick_radius", "staring_half_x", "staring_half_y"}:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"mumu_android_layout: {name} must be a positive number")
        ivalue = int(round(value))
        if not 1 <= ivalue <= 1000:
            raise ValueError(f"mumu_android_layout: {name} out of range")
        return ivalue
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise ValueError(f"mumu_android_layout: {name} must be [x, y]")
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) for v in value):
        raise ValueError(f"mumu_android_layout: {name} must be numeric")
    x, y = (int(round(v)) for v in value)
    if not (0 <= x <= ANDROID_REFERENCE_WIDTH and 0 <= y <= ANDROID_REFERENCE_HEIGHT):
        raise ValueError(f"mumu_android_layout: {name} outside 1280x720")
    return (x, y)


def load_android_touch_layout(path: str | Path | None = None) -> AndroidTouchLayout:
    """Load default MuMu touch layout with optional per-user calibration overrides.

    Missing file is normal.  Unknown keys or invalid values are rejected so a
    typo cannot silently move a touch target.
    """
    if path is None:
        env = os.environ.get("MAA_PETIT_MUMU_LAYOUT", "").strip()
        if env:
            path = Path(env)
        else:
            try:
                from maapetit.paths import app_root
                path = app_root() / "config" / "mumu_android_layout.json"
            except Exception:
                return DEFAULT_ANDROID_TOUCH_LAYOUT
    path = Path(path)
    if not path.is_file():
        return DEFAULT_ANDROID_TOUCH_LAYOUT
    try:
        raw = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"无法读取安卓触控布局 {path}: {exc}") from exc
    if not isinstance(raw, dict):
        raise ValueError(f"安卓触控布局 {path} 必须是 JSON 对象")
    allowed = {f.name for f in fields(AndroidTouchLayout)}
    unknown = sorted(set(raw) - allowed)
    if unknown:
        raise ValueError(f"安卓触控布局 {path} 含未知键: {', '.join(unknown)}")
    values = {}
    for name, value in raw.items():
        if name == "key_targets":
            if not isinstance(value, dict):
                raise ValueError("mumu_android_layout: key_targets must be an object")
            overrides = {
                str(key).strip(): _validated_layout_value(f"key_targets.{key}", pos)
                for key, pos in value.items()
                if str(key).strip()
            }
            values[name] = {**DEFAULT_ANDROID_TOUCH_LAYOUT.key_targets, **overrides}
        else:
            values[name] = _validated_layout_value(name, value)
    return AndroidTouchLayout(**values)


def android_platform_mode(runtime: Any) -> bool:
    """Return True when the active runtime is a supported Android input session."""
    try:
        return is_android_adapter(runtime._foreground_input())
    except Exception:
        return False


def is_android_adapter(adapter: Any) -> bool:
    """The one place that knows the platform tag of the Android input adapter."""
    return getattr(adapter, "platform_mode", "") == "mumu_adb"


def scale_to_reference(
    x: float, y: float, frame_width: int, frame_height: int,
) -> tuple[int, int]:
    """Map screenshot coordinates to the 1280x720 MaaPetit reference frame."""
    if frame_width <= 0 or frame_height <= 0:
        raise ValueError("frame size must be positive")
    return (
        int(round(float(x) * ANDROID_REFERENCE_WIDTH / frame_width)),
        int(round(float(y) * ANDROID_REFERENCE_HEIGHT / frame_height)),
    )


class AndroidControlSession:
    """Small task-facing facade over an ADB/MuMu runtime.

    Use ``with AndroidControlSession.from_runtime(runtime) as control:`` in
    Android-capable actions.  Exiting the block always releases every touch,
    including the continuous aim joystick.
    """

    def __init__(self, runtime: Any):
        self.runtime = runtime
        self.adapter = runtime._foreground_input()
        if not is_android_adapter(self.adapter):
            raise RuntimeError("当前控制器不是受支持的 MuMu Android 会话。")

    @classmethod
    def from_runtime(cls, runtime: Any) -> "AndroidControlSession | None":
        if not android_platform_mode(runtime):
            return None
        return cls(runtime)

    def __enter__(self) -> "AndroidControlSession":
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> bool:
        self.adapter.release()
        return False

    def capture(self, *, stop_on_bad_frame: bool = True) -> Any:
        """Return the current normalized Android screenshot."""
        return self.runtime.capture(stop_on_bad_frame=stop_on_bad_frame)

    def tap(self, x: float, y: float, *, post_delay: float = 0.45) -> bool:
        """Tap a point in the normalized 1280x720 Android frame."""
        return bool(self.runtime.click(int(round(x)), int(round(y)), post_delay=post_delay))

    def swipe(
        self,
        begin: tuple[float, float],
        end: tuple[float, float],
        *,
        duration_ms: int = 160,
        end_hold_ms: int = 0,
    ) -> bool:
        """Swipe in normalized reference coordinates; returns False if unsupported."""
        return bool(
            self.adapter.swipe_window_pos(
                begin, end, duration_ms=duration_ms, end_hold_ms=end_hold_ms
            )
        )

    def press_key(self, logical_name: str, *, post_delay: float = 0.0) -> bool:
        """Dispatch a semantic game action through the active Android adapter."""
        return bool(self.runtime.press_key(logical_name, post_delay=post_delay))

    def pointer_down(self, button: int = 0) -> None:
        """Hold a primary/secondary touch button through the Android facade."""
        self.adapter.mouse_down(button)

    def pointer_up(self, button: int = 0) -> None:
        self.adapter.mouse_up(button)

    def release_pointer(self, button: int = 0) -> None:
        self.adapter.release_mouse(button)

    def click_pointer(self, button: int = 0, *, seconds: float = 0.05) -> bool:
        return bool(self.adapter.click_mouse(button, seconds=seconds))

    def aim_drag(self, dx: int, dy: int) -> None:
        """Move the held aim finger to a new offset from the action button."""
        self.adapter.aim_drag(dx, dy)

    def release(self) -> None:
        self.adapter.release()
