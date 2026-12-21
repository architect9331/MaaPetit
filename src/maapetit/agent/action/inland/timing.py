from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from maapetit.agent.coastal_vision import resolve_inland_cast_strategy
from .settings import (
    ESCAPE_CHECK_AFTER_S,
    ESCAPE_CHECK_INTERVAL_S,
    ESCAPE_EMPTY_CHECK_AFTER_S,
    ESCAPE_EMPTY_MISS_STREAK,
)
from .state import _AIM_WINDOW_DEFAULT_S


_INDEPENDENT_AIM_WINDOW_DEFAULT_S = 10.0
_BITE_TIMEOUT_DEFAULT_S = 20.0
_BITE_TIMEOUT_MIN_S = 8.0
_BITE_TIMEOUT_MAX_S = 40.0


def _inland_aim_window_default_s(cast_strategy_key: object) -> float:
    """Return the base aim window for the selected inland cast strategy."""
    if resolve_inland_cast_strategy(cast_strategy_key).aim_engine == "independent":
        return _INDEPENDENT_AIM_WINDOW_DEFAULT_S
    return _AIM_WINDOW_DEFAULT_S


def _inland_bite_timeout_s(params: Mapping[str, Any], cast_strategy_key: object) -> float:
    """Return the inland bite-wait timeout, preferring explicit params over the strategy default."""
    strategy = resolve_inland_cast_strategy(cast_strategy_key)
    default_s = strategy.default_bite_timeout_s
    if default_s is None:
        default_s = _BITE_TIMEOUT_DEFAULT_S
    raw = params["bite_timeout"] if "bite_timeout" in params else default_s
    return max(_BITE_TIMEOUT_MIN_S, min(_BITE_TIMEOUT_MAX_S, float(raw)))


def _inland_empty_escape_check_after_s(bite_timeout: float) -> float:
    """Start empty-water escape checks late enough to keep the full miss-streak confirmation."""
    confirm_reserve_s = (ESCAPE_EMPTY_MISS_STREAK + 1) * ESCAPE_CHECK_INTERVAL_S
    return max(
        ESCAPE_CHECK_AFTER_S,
        min(ESCAPE_EMPTY_CHECK_AFTER_S, float(bite_timeout) - confirm_reserve_s),
    )
