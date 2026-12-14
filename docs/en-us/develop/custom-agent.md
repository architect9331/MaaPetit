# Custom Agent Guide

A task consists of JSON entry declarations plus Python custom actions/recognitions.

## 5-Step Workflow

### 1. Add an Action under `action/`

Subclass `CustomAction` with `@agent_action("maapetit.<name>")` (only set `stop_on_failure=True` for hard prerequisites like `start_game`):

```python
from maa.custom_action import CustomAction
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.registration import agent_action
from maapetit.agent.task_control import TaskStopped

@agent_action("maapetit.claim_demo")
class ClaimDemoAction(CustomAction):
    def run(self, context, argv) -> bool:
        runtime = Runtime(context)
        params = parse_custom_param(argv.custom_action_param)
        if runtime.stopped:
            raise TaskStopped("Task stopped.")
        frame = runtime.capture()
        return frame is not None
```

### 2. Add a Recognition (If Needed)

Prefer built-in `OCR` or `maapetit.ui_template` (see [Pipeline & Model Spec](../protocol/pipeline-schema.md)). For custom logic, add a `@agent_recognition("maapetit.<name>")` class under `recognition/`.

### 3. Import in `main.py`

Explicitly import every new module at the top of `src/maapetit/agent/main.py` so `AgentServer` registers it:

```python
import maapetit.agent.action.claim_demo
```

### 4. Declare an Entry Node in `resource/pipeline/`

```json
"MaaPetit_ClaimDemo": {
  "recognition": "DirectHit",
  "action": "Custom",
  "custom_action": "maapetit.claim_demo",
  "custom_action_param": { "max_retries": 3 },
  "timeout": 90000
}
```

### 5. Declare Task, Options & i18n

- Add `option` and `task` entries in `tasks/*.json` (register new files in `interface.json` `import`).
- Add `$` keys to both `resource/i18n/zh_cn.json` and `en_us.json`, then run `uv run --frozen pytest tests/test_i18n_integrity.py`.
- Mark experimental or capture tasks with `"group": ["developer"]` and `"developer_only": true`.

## Runtime Rules

- **Cooperative stop**: Never block on long `time.sleep`; poll `runtime.stopped` in ~0.05s steps and always re-raise `TaskStopped` before catching `Exception`.
- **Guarded input**: Route all clicks and keys through `Runtime` (`mouse_guard` + `ForegroundSession`); never call raw Win32 input APIs.
- **Logical keys & aspect**: Use `runtime.press_key("phone" | "map" | "backpack" | "interact" | "skip")` and `game_view.py` helpers to support both `1280x720` (16:9) and native `16:10` frames.
- **Reuse existing modules**: Use `navigation/` (`beacon_nav.py`, `map_return.py`, `smooth_turn.py`) for movement and `ort_ctypes.py` for ONNX inference (never add `onnxruntime` wheels).
- **Mask UIDs**: Always mask the bottom-right player UID with `diagnostics.diagnostic_image(frame, full_frame=True)` before saving debug frames.
