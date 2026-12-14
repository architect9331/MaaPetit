# Pipeline 与模型约定

`resource/` 由 MaaFramework 作为 `default` 资源集统一加载。JSON 节点负责任务入口、`pipeline_override` 参数载体与基础 OCR；3D 寻路、视觉与输入控制交由 Python Agent 自定义动作执行。

## 目录组织

- [resource/pipeline/common.json](../../../resource/pipeline/common.json)：任务入口节点、通用消息回传、全屏 OCR 与主界面/奖励检测
- [resource/pipeline/exploration.json](../../../resource/pipeline/exploration.json)：常驻辅助主循环与开关/过滤参数载体
- [resource/pipeline/start_game.json](../../../resource/pipeline/start_game.json)：启动器拉起、更新弹窗与登录识别
- [resource/pipeline/game_keys.json](../../../resource/pipeline/game_keys.json)：逻辑按键动作节点（绑定 `PressConfiguredKeyAction`）
- [resource/pipeline/runtime_options.json](../../../resource/pipeline/runtime_options.json)：失焦、画面比例、拟人鼠标、DirectML 与重连参数载体
- [resource/pipeline/auto_recovery.json](../../../resource/pipeline/auto_recovery.json)：自动复位入口节点

## 坐标与节点形态

- **坐标系**：`display_short_side` 固定为 `720`。16:9 下所有 `roi`（`[x, y, width, height]`）和 `resource/image/` 模板均以 `1280x720` 为基准；16:10 全屏模式保留原生尺寸，由 `agent/game_view.py` 重映射锚点。
- **入口节点**：`recognition: "DirectHit"` + `action: "Custom"` + 毫秒级 `timeout` + `custom_action_param`。
- **载体节点**：绑定 `maapetit.feature_settings`，Python 侧通过 `client_config.node_action_params()` 读取合并后的参数。
- **状态回传**：`MaaPetit_Daily_Message` 绑定 `LogMessageAction`，向客户端回传焦点步骤消息。

## 自定义动作与识别器

### 自定义 Action（`src/maapetit/agent/action/`）

- **启停与辅助**：`maapetit.start_game`（`stop_on_failure=True`）、`maapetit.close_game`、`maapetit.auto_recovery`、`maapetit.feature_settings`、`maapetit.game_key`、`PressConfiguredKeyAction`、`LogMessageAction`
- **日常与寻路**：`maapetit.claim_mail`、`maapetit.claim_events`、`maapetit.claim_bazaar_daily`、`maapetit.claim_footprints`、`maapetit.redeem_codes`、`maapetit.claim_encyclopedia`、`maapetit.auto_navigate`
- **玩法与生产**：`maapetit.fishing`、`maapetit.coastal_fishing`、`maapetit.bazaar_bridge_fishing`、`maapetit.auto_cook`、`maapetit.shop_bulk_buy`、`maapetit.tree_chopping`、`maapetit.exploration`
- **开发与调试**：`maapetit.daily_module`、`InspectUIAction`

> [!NOTE]
> `LogMessageAction`、`InspectUIAction`、`PressConfiguredKeyAction`、`maapetit.feature_settings`、`maapetit.game_key` 列入 `_TELEMETRY_SILENT_ACTIONS`，不触发任务遥测上报。

### 自定义 Recognition（`maapetit.ui_template`）

用于半透明 HUD 背景下的高亮/色彩过滤模板匹配（`agent/recognition/ui_template.py`）：

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `template` | `string \| string[]` | 必填 | 相对 `resource/image/` 路径（禁止 `..`） |
| `roi` | `[int, int, int, int]` | 全图 | 裁剪区域 `[x, y, width, height]` |
| `threshold` | `float \| float[]` | `0.8` | `cv2.TM_CCORR_NORMED` 阈值 `[0, 1]` |
| `gray_limit` | `[int, int]` | `[210, 255]` | 未设 `color` 时的灰度二值化范围 |
| `color` | `[[int,int,int], [int,int,int]]` | `null` | 可选 HSV 过滤上下界 |
| `mask` | `bool` | `false` | 提取模板 PNG Alpha 通道作掩码 |

## 模型清单

- **PP-OCRv6 small**：`resource/model/ocr/{det.onnx, rec.onnx, keys.txt}`，由 [build/resource-models.lock.json](../../../build/resource-models.lock.json) 锁定大小与 SHA-256（由 `scripts/release.py check` 校验）。
- **鱼影与海岸模型**：`resource/model/fish/fish_det.onnx`、`resource/model/coastal/{coastal_seg.onnx, reticle_cls.onnx}`，通过 `ort_ctypes.py` 调用 `maafw/onnxruntime_maa.dll` 推理。
