"""Localized cooking overlays. Keep identifiers, recognition and task records in game language."""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import locale

from maapetit.agent.client_config import mxu_config
from maapetit.agent.task_control import TaskStopped
from maapetit.paths import app_root


@dataclass(frozen=True)
class CookingText:
    words: dict[str, str] = field(default_factory=dict)

    @classmethod
    def load(cls) -> CookingText:
        root = app_root()
        try:
            settings = (mxu_config(root) or {}).get("settings")
            language = settings.get("language", "system") if isinstance(settings, dict) else "system"
            if language == "system":
                language = locale.getlocale()[0] or ""
            if str(language).lower().split("-")[0].split("_")[0] in ("vi", "vietnamese"):
                path = root / "resource" / "data" / "cooking_overlay_vi.json"
                words = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(words, dict) and all(isinstance(v, str) for v in words.values()):
                    return cls(words)
        except TaskStopped:
            raise
        except (OSError, ValueError):
            # A missing translation or a config being rewritten must not block a task.
            pass
        return cls()

    def __call__(self, source: str, **values: object) -> str:
        template = self.words.get(source, source)
        return template.format(**values) if values else template

    def detail(self, source: str, fallback: str = "详见日志") -> str:
        """The log retains the complete diagnostic, including dynamic agent details."""
        if not self.words:
            return source
        return self.words.get(source, self(fallback))
