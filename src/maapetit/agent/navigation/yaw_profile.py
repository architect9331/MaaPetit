"""Publish and reuse the local, visually verified horizontal calibration."""

from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any

from maapetit.paths import app_root


class YawError(RuntimeError):
    pass


@dataclass(frozen=True)
class YawProfile:
    name: str
    polarity: int
    positive: float
    negative: float
    pulse: int

    def __post_init__(self) -> None:
        if (type(self.polarity) is not int or self.polarity not in (-1, 1) or type(self.pulse) is not int
                or not 4 <= self.pulse <= 96
                or not all(rate > 0 and 2 <= self.pulse / rate <= 12
                           for rate in (self.positive, self.negative))):
            raise YawError("invalid_yaw_profile")

    def rate(self, direction: int) -> float:
        return self.positive if direction * self.polarity > 0 else self.negative

_ACTIVE = "active.json"
_REFERENCE = "segmented_session_bev"
_UNAVAILABLE = "本机双向水平校准缺失或无效。请先运行「水平灵敏度一键校准」。"


def _validated_profile(name: str, data: dict[str, Any]) -> YawProfile:
    errors = data["validation_errors"]
    if (data["schema"] != 2 or data["reference"] != _REFERENCE
            or data["failure"] is not None or len(errors) != 4
            or not all(abs(error) <= 2.5 for error in errors)
            or not 0 <= data["repeatability_error"] <= 0.20):
        raise ValueError("invalid calibration")
    rates = data["units_per_degree"]
    return YawProfile(name, data["polarity"], float(rates["1"]), float(rates["-1"]),
                      data["max_calibrated_dx"])


@lru_cache(maxsize=8)
def _read_snapshot(path: Path, stamp: tuple[int, int, int, int]) -> YawProfile:
    """Decode each file revision once in this Agent process."""
    return _validated_profile(path.name, json.loads(path.read_text(encoding="utf-8")))


def _load_file(path: Path) -> YawProfile:
    info = path.stat()
    return _read_snapshot(path, (info.st_ino, info.st_ctime_ns, info.st_mtime_ns, info.st_size))


_RECORD_ERRORS = (OSError, ValueError, TypeError, KeyError, OverflowError, YawError)


def load_yaw_profile() -> YawProfile:
    """Take one immutable snapshot at task entry, observing other Agents' writes."""
    directory = app_root() / "config" / "yaw-calibration"
    try:
        try:
            return _load_file(directory / _ACTIVE)
        except FileNotFoundError:
            # Schema 2 UUID records predate active.json. Adopt the newest valid
            # record in place so a read cannot race a new calibration's publish.
            candidates = []
            for path in directory.glob("*.json"):
                try:
                    candidates.append((path.stat().st_mtime_ns, path))
                except FileNotFoundError:
                    continue
            for _, path in sorted(candidates, reverse=True):
                try:
                    return _load_file(path)
                except _RECORD_ERRORS:
                    continue
    except _RECORD_ERRORS as error:
        raise YawError(_UNAVAILABLE) from error
    raise YawError(_UNAVAILABLE)


def publish_yaw_profile(report: dict[str, Any], *, max_dx: int, min_inliers: int,
                        check_active: Callable[[], None]) -> YawProfile:
    """Validate, then atomically replace the single published record."""
    directory = app_root() / "config" / "yaw-calibration"
    path = directory / _ACTIVE
    # JSON round-trip normalizes the signed input keys just as in legacy records.
    serialized = json.dumps({**report, "schema": 2, "reference": _REFERENCE,
                             "min_inliers": min_inliers, "max_calibrated_dx": max_dx}, indent=2)
    profile = _validated_profile(path.name, json.loads(serialized))
    directory.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False) as temp:
            temporary = Path(temp.name)
            temp.write(serialized)
        check_active()
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return profile
