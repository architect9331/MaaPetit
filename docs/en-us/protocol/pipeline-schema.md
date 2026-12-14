# Pipeline & Model Spec

MaaFramework loads `resource/` as a single `default` resource bundle. JSON nodes declare task entries, `pipeline_override` parameter carriers, and HUD OCR; 3D navigation, vision loops, and guarded input live in Python custom actions.

## Pipeline Files

- [resource/pipeline/common.json](../../../resource/pipeline/common.json): Task entry nodes, message sink, full-screen OCR, and main-screen detection
- [resource/pipeline/exploration.json](../../../resource/pipeline/exploration.json): Resident Assist loop and switch/filter parameter carriers
- [resource/pipeline/start_game.json](../../../resource/pipeline/start_game.json): Launcher startup, update prompts, and login detection
- [resource/pipeline/game_keys.json](../../../resource/pipeline/game_keys.json): Logical keybind dispatchers (`PressConfiguredKeyAction`)
- [resource/pipeline/runtime_options.json](../../../resource/pipeline/runtime_options.json): Focus-lost, display profile, mouse motion, DirectML, and reconnect carriers
- [resource/pipeline/auto_recovery.json](../../../resource/pipeline/auto_recovery.json): Auto-recovery entry node

## Coordinates & Node Patterns

- **Coordinates**: `display_short_side` is `720`. All `roi` rectangles (`[x, y, width, height]`) and `resource/image/` templates assume `1280x720` (16:9); 16:10 fullscreen keeps native dimensions and remaps anchors via `agent/game_view.py`.
- **Entry nodes**: `recognition: "DirectHit"` + `action: "Custom"` + millisecond `timeout` + `custom_action_param`.
- **Carrier nodes**: Bind `maapetit.feature_settings`; Python reads merged overrides via `client_config.node_action_params()`.
- **Message sink**: `MaaPetit_Daily_Message` binds `LogMessageAction` to emit step focus updates to the UI.

## Custom Actions & Recognition

### Custom Actions (`src/maapetit/agent/action/`)

- **Lifecycle & helpers**: `maapetit.start_game` (`stop_on_failure=True`), `maapetit.close_game`, `maapetit.auto_recovery`, `maapetit.feature_settings`, `maapetit.game_key`, `PressConfiguredKeyAction`, `LogMessageAction`
- **Routine & navigation**: `maapetit.claim_mail`, `maapetit.claim_events`, `maapetit.claim_bazaar_daily`, `maapetit.claim_footprints`, `maapetit.redeem_codes`, `maapetit.claim_encyclopedia`, `maapetit.auto_navigate`
- **Gameplay**: `maapetit.fishing`, `maapetit.coastal_fishing`, `maapetit.bazaar_bridge_fishing`, `maapetit.auto_cook`, `maapetit.shop_bulk_buy`, `maapetit.tree_chopping`, `maapetit.exploration`
- **Developer**: `maapetit.daily_module`, `InspectUIAction`

> [!NOTE]
> `LogMessageAction`, `InspectUIAction`, `PressConfiguredKeyAction`, `maapetit.feature_settings`, and `maapetit.game_key` belong to `_TELEMETRY_SILENT_ACTIONS` and do not emit task telemetry.

### Custom Recognition (`maapetit.ui_template`)

Brightness/color-filtered template matcher (`agent/recognition/ui_template.py`) for translucent HUD overlays:

| Param | Type | Default | Notes |
| --- | --- | --- | --- |
| `template` | `string \| string[]` | Required | Path relative to `resource/image/` (no `..`) |
| `roi` | `[int, int, int, int]` | Full frame | Crop `[x, y, width, height]` |
| `threshold` | `float \| float[]` | `0.8` | `cv2.TM_CCORR_NORMED` threshold in `[0, 1]` |
| `gray_limit` | `[int, int]` | `[210, 255]` | Binary threshold when `color` is unset |
| `color` | `[[int,int,int], [int,int,int]]` | `null` | Optional HSV lower/upper bounds |
| `mask` | `bool` | `false` | Use template PNG alpha channel as mask |

## ONNX Models

- **PP-OCRv6 small**: `resource/model/ocr/{det.onnx, rec.onnx, keys.txt}`, pinned by size and SHA-256 in [build/resource-models.lock.json](../../../build/resource-models.lock.json) (checked by `scripts/release.py check`).
- **Fish & coastal models**: `resource/model/fish/fish_det.onnx` and `resource/model/coastal/{coastal_seg.onnx, reticle_cls.onnx}`, loaded via `ort_ctypes.py` against `maafw/onnxruntime_maa.dll`.
