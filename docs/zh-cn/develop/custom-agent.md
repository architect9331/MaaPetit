# Agent 扩展开发

新增任务由「JSON 入口 + Python 自定义动作/识别器」组成。

## 新增动作的 5 步流程

### 1. 在 `action/` 编写动作类

继承 `CustomAction` 并用 `@agent_action("maapetit.<name>")` 装饰（前序硬依赖才加 `stop_on_failure=True`）：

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
            raise TaskStopped("任务已停止。")
        frame = runtime.capture()
        return frame is not None
```

### 2. 按需编写识别器

优先复用内置 `OCR` 或 `maapetit.ui_template`（见 [Pipeline 与模型约定](../protocol/pipeline-schema.md)）。确需自定义时在 `recognition/` 下使用 `@agent_recognition("maapetit.<name>")`。

### 3. 在 `main.py` 显式导入

新模块必须在 `src/maapetit/agent/main.py` 顶部显式 `import`，否则 `AgentServer` 不会注册：

```python
import maapetit.agent.action.claim_demo
```

### 4. 在 `resource/pipeline/` 声明入口节点

```json
"MaaPetit_ClaimDemo": {
  "recognition": "DirectHit",
  "action": "Custom",
  "custom_action": "maapetit.claim_demo",
  "custom_action_param": { "max_retries": 3 },
  "timeout": 90000
}
```

### 5. 声明任务、选项与双语词条

- 在 `tasks/*.json` 添加 `option` 与 `task`（新建文件须加入 `interface.json` 的 `import` 数组）。
- 在 `resource/i18n/zh_cn.json` 与 `en_us.json` 补齐 `$` 键值，跑 `uv run --frozen pytest tests/test_i18n_integrity.py`。
- 实验或采图任务设 `"group": ["developer"]` 与 `"developer_only": true`。

## 运行期规范

- **可中断等待**：禁止长阻塞 `time.sleep`；按 0.05s 步进检查 `runtime.stopped`，捕获异常时先 `except TaskStopped: raise`。
- **受保护输入**：键鼠操作统一经 `Runtime`（接入 `mouse_guard` 与 `ForegroundSession`），禁止直接调 Win32 API。
- **逻辑按键与分辨率**：按键用 `runtime.press_key("phone" | "map" | "backpack" | "interact" | "skip")`；坐标通过 `game_view.py` 兼容 `1280x720`（16:9）与原生 `16:10` 帧。
- **复用现有模块**：3D 寻路复用 `navigation/`（`beacon_nav.py`、`map_return.py`、`smooth_turn.py`）；ONNX 推理走 `ort_ctypes.py`（禁止引入 `onnxruntime` wheel）。
- **UID 遮黑**：保存任何诊断图前必须调用 `diagnostics.diagnostic_image(frame, full_frame=True)`。
