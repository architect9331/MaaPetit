from __future__ import annotations

from typing import TYPE_CHECKING

from maapetit.agent.cast_aim_reach import CastAimReachMap, CastAimReachStore, default_reach
from maapetit.agent.daily.runtime import Runtime

if TYPE_CHECKING:
    from .audit import _FishAudit


def _load_inland_reach_map(
    runtime: Runtime, *, audit: _FishAudit | None = None
) -> CastAimReachMap | None:
    """Load the cached pond reach map, falling back to the built-in default when unavailable."""
    viewport = getattr(runtime, "frame_viewport", None)
    content_size = getattr(viewport, "content_size", None)
    if not isinstance(content_size, (tuple, list)) or len(content_size) != 2:
        if audit is not None:
            audit.note_reach_map(stage="load", source=None, cache="miss", reason="no_content_size", ok=False)
        return None
    try:
        width, height = content_size
        if int(width) <= 0 or int(height) <= 0:
            if audit is not None:
                audit.note_reach_map(stage="load", source=None, cache="miss", reason="invalid_content_size", ok=False)
            return None
        size = (int(width), int(height))
    except (TypeError, ValueError):
        if audit is not None:
            audit.note_reach_map(stage="load", source=None, cache="miss", reason="invalid_content_size", ok=False)
        return None
    cache_error = ""
    try:
        cached = CastAimReachStore("pond", size).load()
    except (OSError, TypeError, ValueError) as exc:
        cached = None
        cache_error = type(exc).__name__
    if cached is not None:
        if audit is not None:
            audit.note_reach_map(
                stage="load", source=cached.source, cache="hit", ok=bool(cached.valid), reach_map=cached
            )
        return cached
    fallback = default_reach("pond", size)
    if audit is not None:
        audit.note_reach_map(
            stage="load",
            source=fallback.source if fallback is not None else None,
            cache="miss",
            reason=f"cache_error:{cache_error}" if cache_error else "cache_miss",
            ok=bool(fallback is not None and fallback.valid),
            reach_map=fallback,
        )
    return fallback
