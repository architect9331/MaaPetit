# Pipeline & Model Spec

MaaFramework loads everything under `resource/` as a single resource bundle (`default`). Unlike purely declarative MAA projects where every click is chained in JSON, MaaPetit uses compact JSON entry nodes to receive `pipeline_override` parameters and delegates 3D movement, vision loops, and cooperative pause guards to Python custom actions.

## `resource/` Directory Layout

```text
resource/
├── icon.png                     # Application & tray icon
├── i18n/
│   ├── zh_cn.json               # Simplified/Traditional Chinese UI dictionary
│   └── en_us.json               # English (and fallback JA/KO) UI dictionary
├── image/                       # Cropped 720p UI templates (such as bite_icon.png)
├── model/
│   ├── coastal/
│   │   ├── coastal_seg.onnx     # Coastline / water segmentation model
│   │   └── reticle_cls.onnx     # Fishing cast-reticle classifier
│   ├── fish/
│   │   └── fish_det.onnx        # Fish shadow & golden-rim detector
│   ├── inland/
│   │   └── inland_seg.onnx      # Inland lake / white-line 3-class segmenter
│   └── ocr/
│       ├── det.onnx             # PP-OCRv6 small text detection
│       ├── rec.onnx             # PP-OCRv6 small text recognition
│       └── keys.txt             # Character dictionary
└── pipeline/
    ├── auto_recovery.json       # AutoRecovery entry
    ├── common.json              # task entries, main-screen OCR, message sink
    ├── exploration.json         # Resident Assist entry + carrier nodes
    ├── game_keys.json           # configurable keybind dispatchers
    ├── gathering.json           # island map init/update, motion calibration & movement keys
    ├── runtime_options.json     # FocusLost, DisplayProfile, MouseMotion, DirectML, NetworkReconnect & PlayerPositionCalibration carriers
    └── start_game.json          # launcher & login OCR state machine
```

## Coordinate System (`720p` Short Side)

`interface.json` sets `"display_short_side": 720` on all controllers, scaling captured frames so the shorter side is `720` pixels (`1280x720` in default `Windowed16x9` 16:9 mode). All `roi` rectangles (`[x, y, width, height]`) and template crops inside `resource/pipeline/*.json` and `resource/image/` use `1280x720` coordinates assuming a `16:9` viewport.

`src/maapetit/agent/game_view.py` derives the layout from the actual capture aspect ratio (`GameDisplayProfile` is only a hint for error messages): 16:10 frames keep a `vertical_scale < 1` residual distortion, while 21:9 ultrawide frames (aspect ratio 1.95–2.62, e.g. `2560x1080` or `3440x1440`) keep a `horizontal_scale < 1` horizontal squeeze and remap centred panels versus edge-anchored HUD via `panel_x` / `hud_x` / `anchor_roi` after normalization to `1280x720`. Unsupported aspect ratios trigger `GameFrameSizeError`, which `ForegroundSession.validate_frame()` turns into `TaskStopped` before any recovery click can fire.

## Pipeline JSON Files & Node Patterns

MaaFramework merges all `resource/pipeline/*.json` files into one flat namespace prefixed with `MaaPetit_`:

### 1. Custom Action Entry Nodes (`common.json`, `exploration.json`, `gathering.json`, `start_game.json`, `auto_recovery.json`)

Each user-facing task points its `entry` at a `DirectHit` node that invokes a Python `@agent_action` handler with optional default `custom_action_param` values and an outer `timeout` in milliseconds:

```json
{
  "MaaPetit_CoastalFishing": {
    "recognition": "DirectHit",
    "action": "Custom",
    "custom_action": "maapetit.coastal_fishing",
    "custom_action_param": {
      "max_catches": 0,
      "bite_timeout": 18.0,
      "reel_timeout": 45.0,
      "auto_eat": true,
      "target_quality": "all",
      "record_harvest": true,
      "coast_offset_px": 140
    },
    "timeout": 7200000
  }
}
```

When a user changes an option in the UI, the option's `pipeline_override` overwrites specific keys inside `custom_action_param`. Inside Python, handlers read the merged dictionary with `client_config.parse_custom_param(argv.custom_action_param)`.

### 2. Settings Carrier Nodes (`runtime_options.json`, `exploration.json`)

Global options that affect every task (such as `FocusLostBehavior`, `GameDisplayProfile`, `MouseMotionSpeed`, `DirectMLAcceleration`, `NetworkReconnect`, `PlayerPositionCalibration`, and the Resident Assist toggles) target carrier nodes bound to `"custom_action": "maapetit.feature_settings"`:

- `runtime_options.json`: `MaaPetit_FocusLost` (`mode: "pause"`), `MaaPetit_DisplayProfile` (`profile: "Windowed16x9"`), `MaaPetit_MouseMotion` (`speed: "instant"`), `MaaPetit_DirectMLAcceleration` (`enabled: false`), `MaaPetit_NetworkReconnect` (`enabled: true`, `max_retries: 3`, `max_wait_seconds: 90`), `MaaPetit_PlayerPositionCalibration` (`mode: "image_recognition"`).
- `exploration.json`: `MaaPetit_Assist_Dialogue`, `MaaPetit_Assist_DialogueChoice`, `MaaPetit_Assist_Pickup`, `MaaPetit_Assist_PickupFilter`, `MaaPetit_Assist_Fishing`, `MaaPetit_Assist_AutoEat`, `MaaPetit_Assist_AutoJump`, `MaaPetit_Assist_AutoSprint`, `MaaPetit_Assist_AutoCatch`, `MaaPetit_Assist_AutoBug`, `MaaPetit_Assist_Rhythm`, `MaaPetit_Assist_Cooking`, `MaaPetit_Assist_Crafting`, `MaaPetit_Assist_Footprints`, `MaaPetit_Assist_Encyclopedia`, `MaaPetit_Assist_HarvestStats`.

These carrier nodes return `RunResult(success=True)` if executed directly; their primary role is holding overridden `custom_action_param` JSON so any active Python session can query `client_config.node_action_params(context, "MaaPetit_FocusLost")` via `context.get_node_data()`.

### 3. Configurable Keybind Nodes (`game_keys.json`)

`game_keys.json` defines seven key nodes (`MaaPetit_Key_Phone`, `MaaPetit_Key_Map`, `MaaPetit_Key_Backpack`, `MaaPetit_Key_Menu`, `MaaPetit_Key_Interact`, `MaaPetit_Key_Jump`, `MaaPetit_Key_Skip`), all wired to `PressConfiguredKeyAction` with `{ "action": "<slot>", "key": "<default>" }`. `gathering.json` also defines five movement and sprint key nodes (`MaaPetit_Key_Forward`, `MaaPetit_Key_Backward`, `MaaPetit_Key_Left`, `MaaPetit_Key_Right`, `MaaPetit_Key_Sprint`) wired to `PressConfiguredKeyAction`. Python helpers read or invoke these nodes so user keybind overrides apply consistently across menus and exploration.

### 4. Declarative OCR & Combinator Nodes (`common.json`, `start_game.json`)

- `common.json` provides reusable OCR probes (`MaaPetit_Daily_OCR`, `MaaPetit_MainDetected`, `MaaPetit_RewardLayer`), an Escape helper (`MaaPetit_ReturnMain`, virtual key `27`), a template recognition prototype (`MaaPetit_UITemplate`), and `MaaPetit_Daily_Message` (`LogMessageAction`), which Python tasks call via `context.run_task("MaaPetit_Daily_Message", ...)` to push live `Node.Action.Starting` status lines to the client UI.
- `start_game.json` uses MaaFramework v5 `And` (`all_of`, `box_index`) and `Or` (`any_of`) recognition combinators (`MaaPetit_StartGame_UpdateDialog`, `MaaPetit_StartGame_UpdateConfirm`, `MaaPetit_StartGame_UpdateNext`, `MaaPetit_StartGame_RestartConfirm`) to detect in-game resource update prompts, click confirm buttons, and wait for login or main-screen arrival.

## Registered Custom Actions & Recognitions

All Python extensions register through decorators in `src/maapetit/agent/registration.py` (`@agent_action` and `@agent_recognition`) when `src/maapetit/agent/main.py` imports the action and recognition modules. The decorators enforce shared cross-cutting behavior:

- Enters `task_session(context, task_id)` to handle focus-lost pausing, resume re-capture, and initial frame-dimension validation.
- Maps `TaskStopped`—and any post-stop `NavigationError` other than `GameWindowClosed`—to `False` (or `None` for recognitions) with outcome `"stopped"`, without treating it as an unhandled exception; other unhandled exceptions and falsy action returns also return `False` (`None` for recognitions) so exceptions never cross ctypes boolean callbacks.
- On an unhandled exception (`action_exception` / `recognition_exception`), calls `session.evidence.save()` with the scene frame and traceback tail (last 3,000 characters), and actions also push a `MaaPetit_Daily_Message` notice; on a falsy action return (`action_failed`), calls `session.evidence.save()` with the frame and `node`/`action`/`phase` metadata (without a traceback tail) only when the task is not stopped, no evidence has been saved yet, and `name` is not in `{"maapetit.daily_config", "maapetit.feature_settings"}`; `TaskStopped` saves no failure evidence.
- Tracks node duration and metrics, emits anonymous `task_summary` events for non-silent actions, and calls `context.tasker.post_stop()` on failure when `stop_on_failure=True`.

The codebase registers `maapetit.*` namespaced custom actions, PascalCase utility/placeholder custom actions, and the `maapetit.ui_template` custom recognition.

### Custom Actions (`@agent_action`, Excerpt)

The table below is an excerpt; the complete action registry is authoritative in the `@agent_action` registrations under `src/maapetit/agent/action/`.

| Registration Name | Python Class | Source File | Flags / Telemetry | Responsibility |
| --- | --- | --- | --- | --- |
| `maapetit.start_game` | `StartGameAction` | `src/maapetit/agent/action/start_game.py` | `stop_on_failure=True` | Launches official launcher/game, handles patches and login, aborts queue on failure |
| `maapetit.close_game` | `CloseGameAction` | `src/maapetit/agent/action/close_game.py` | Standard | Closes game window gracefully, with optional timeout force-kill |
| `maapetit.claim_mail` | `ClaimMailAction` | `src/maapetit/agent/action/claim_tasks.py` | Standard | Opens Mailbox, claims attachments, optionally deletes read mail |
| `maapetit.claim_events` | `ClaimEventsAction` | `src/maapetit/agent/action/claim_tasks.py` | Standard | Claims Event Center check-ins and available event tabs |
| `maapetit.claim_footprints` | `ClaimFootprintsAction` | `src/maapetit/agent/action/claim_tasks.py` | Standard | Claims Loomi Footprints daily tasks and milestone rewards |
| `maapetit.claim_encyclopedia` | `ClaimEncyclopediaAction` | `src/maapetit/agent/action/claim_tasks.py` | Standard | Claims new discovery rewards across Encyclopedia categories |
| `maapetit.claim_bazaar_daily` | `ClaimBazaarDailyAction` | `src/maapetit/agent/action/claim_tasks.py` | Standard | Travels to Galactic Bazaar and completes daily social claims |
| `maapetit.auto_navigate` | `AutoNavigateAction` | `src/maapetit/agent/action/claim_tasks.py` | Standard | 3D navigation to Galactic Bazaar (via Elsasani), Elsasani, or custom Neighbor |
| `maapetit.redeem_codes` | `RedeemCodesAction` | `src/maapetit/agent/action/claim_tasks.py` | Standard | Redeems built-in launch codes and user-supplied gift codes |
| `maapetit.coastal_fishing` | `CoastalFishingAction` | `src/maapetit/agent/action/coastal_fishing.py` | Standard | Coastal patrol sprint, coastline segmentation, smooth 180-deg turn, `M`-map return to sea, and fishing (supports `patrol_only: true` via `MaaPetit_CoastalPatrolTest`) |
| `maapetit.bazaar_bridge_fishing` | `BazaarBridgeFishingAction` | `src/maapetit/agent/action/bazaar_bridge_fishing.py` | Standard | Galactic Bazaar H-bridge patrol fishing with player-competition avoidance |
| `maapetit.auto_cook` | `AutoCookAction` | `src/maapetit/agent/action/cooking.py` | Standard | Continuous stovetop cooking with configurable ingredient quality range (`blue`/`purple`/`gold`) and confirmation modal handling |
| `maapetit.exploration` | `ExplorationAction` | `src/maapetit/agent/action/exploration.py` | Standard | Resident Assist background loop driving the enabled exploration helpers |
| `maapetit.feature_settings` | `FeatureSettingsAction` | `src/maapetit/agent/action/daily_config.py` | Telemetry-silent | No-op carrier action storing `pipeline_override` settings on `runtime_options.json` carrier nodes (`MaaPetit_FocusLost`, `MaaPetit_DisplayProfile`, `MaaPetit_MouseMotion`, `MaaPetit_DirectMLAcceleration`, `MaaPetit_NetworkReconnect`, `MaaPetit_PlayerPositionCalibration`) and `MaaPetit_Assist_*` |
| `maapetit.daily_module` | `DailyModuleAction` | `src/maapetit/agent/action/daily_tasks.py` | Standard | Dispatches single `[daily]` placeholder modules (`crop_market`, `galactic_bazaar`) |
| `maapetit.game_key` | `GameKeyAction` | `src/maapetit/agent/action/game_key.py` | Telemetry-silent | Resolves and sends configured logical game key actions |
| `PressConfiguredKeyAction` | `PressConfiguredKeyAction` | `src/maapetit/agent/action/game_key.py` | Telemetry-silent | Sends the key configured on `MaaPetit_Key_*` nodes in `game_keys.json` and `gathering.json` |
| `LogMessageAction` | `LogMessageAction` | `src/maapetit/agent/action/daily_config.py` | Telemetry-silent | Writes `message` to `message_log` via `MaaPetit_Daily_Message` |
| `DailyRoutineAction` | `DailyRoutineAction` | `src/maapetit/agent/action/daily_tasks.py` | `stop_on_failure=True` | Orchestrator for the `[daily]` development placeholder (`MaaPetit_DailyRoutine`) |
| `InspectUIAction` | `InspectUIAction` | `src/maapetit/agent/action/daily_tasks.py` | Telemetry-silent | Captures tagged UI frames and OCR dumps for `inspect_daily_ui` (`developer` group) |

> [!NOTE]
> `src/maapetit/agent/registration.py` also lists `"maapetit.daily_config"` in `_TELEMETRY_SILENT_ACTIONS` alongside `LogMessageAction`, `InspectUIAction`, `PressConfiguredKeyAction`, `maapetit.feature_settings`, and `maapetit.game_key` as a reserved silent name.

### Custom Recognition (`maapetit.ui_template`)

`UITemplateRecognition` (`src/maapetit/agent/recognition/ui_template.py`) performs brightness-thresholded or HSV color-filtered template matching via `cv2.matchTemplate(..., cv2.TM_CCORR_NORMED)` against assets inside `resource/image/`.

| Parameter | Type | Default | Constraints & Behavior |
| --- | --- | --- | --- |
| `roi` | `[int, int, int, int]` | Full frame | `[x, y, width, height]`; must stay within frame bounds |
| `template` | `string \| string[]` | Required | Relative path(s) inside `resource/image/` (path traversal outside `resource/image/` is rejected) |
| `threshold` | `float \| float[]` | `0.8` | Match threshold in `[0, 1]`; scalar expands to match `template` list length |
| `gray_limit` | `[int, int]` | `[210, 255]` | Binary grayscale threshold `[low, high]` (`0 <= low < high <= 255`) used when `color` is omitted |
| `color` | `[[int,int,int], [int,int,int]]` | `null` | Optional HSV bounds `[[h_low, s_low, v_low], [h_high, s_high, v_high]]` within `(180, 255, 255)` |
| `mask` | `boolean` | `false` | Uses the template PNG alpha channel as a `matchTemplate` mask |
| `scale_x` | `float` | `1.0` | Anisotropic horizontal template scale in `[0.2, 5.0]` for 21:9 ultrawide captures; when not `1.0`, echoed in `detail.scale_x` |

On match, `analyze()` returns `CustomRecognition.AnalyzeResult(box=[x, y, w, h], detail={"score": ..., "template": ..., "method": 3, ...})`.

## ONNX Model Manifest & Lock Verification

`resource/model/` contains the following model and dictionary files:

| Path | Size (Bytes) | Runtime Engine | Role |
| --- | --- | --- | --- |
| `resource/model/ocr/det.onnx` | `9,893,172` | MaaFramework ONNX Runtime | PP-OCRv6 small text box detection |
| `resource/model/ocr/rec.onnx` | `21,146,753` | MaaFramework ONNX Runtime | PP-OCRv6 small text line recognition |
| `resource/model/ocr/keys.txt` | `93,655` | MaaFramework ONNX Runtime | PP-OCRv6 character vocabulary |
| `resource/model/fish/fish_det.onnx` | `12,706,988` | `src/maapetit/agent/coastal_ai.py` (`FishDetectorAI`) | YOLOv8n (640x384) fish detection: class 0 ordinary fish shadow/school, class 1 gold-rimmed high-quality fish |
| `resource/model/coastal/coastal_seg.onnx` | `7,650,710` | `src/maapetit/agent/coastal_ai.py` (`CoastalSegmenterAI`) | 3-class coastal segmentation: 0 background/inland (grass, snow, rocks, town), 1 open fish-bearing ocean, 2 wooden piers/ramps |
| `resource/model/coastal/reticle_cls.onnx` | `224,536` | `src/maapetit/agent/coastal_ai.py` (`ReticleClassifierAI`) | 4-class cast reticle crop classifier (`none` / `miss` / `solid` / `red`) |
| `resource/model/inland/inland_seg.onnx` | `7,650,710` | `src/maapetit/agent/inland_ai.py` (`InlandSegmenterAI`) | 3-class inland lake segmentation: 0 land/grass/soil/buildings/HUD, 1 white route line, 2 inland water |

All four vision/segmentation/classification models above run through `src/maapetit/agent/ort_ctypes.py`, which loads MaaFramework's bundled ONNX Runtime across platforms (Windows `onnxruntime_maa.dll`, Linux `libonnxruntime_maa.so` / `libonnxruntime.so.1` / `libonnxruntime.so`, macOS `libonnxruntime_maa.dylib` / `libonnxruntime.dylib`) and falls back to `cv2.dnn` when unavailable.

### `build/resource-models.lock.json`

The three PP-OCRv6 small files from `MaaXYZ/MaaCommonAssets` (`OCR/ppocr_v6/small`, revision `dabcd4681ac990dc4361de26416d986abd80e4aa`, MIT / Apache-2.0) are pinned by exact byte size and SHA-256 in `build/resource-models.lock.json`:

- `resource/model/ocr/det.onnx`: `66c0f34caaf432553710fd9973a7134d8cf924db7109310c3d2562dcc39b209d`
- `resource/model/ocr/keys.txt`: `769e7fa79bb297b5f18d8dbd149e364a45bc61f2b3f574e5ea836f0b261c23a6`
- `resource/model/ocr/rec.onnx`: `7dcf6298d77d2a6eb44c1ebeed990826ca895a9c68d955a3eace00763d052949`

`python scripts/release.py check` verifies both `st_size` and `sha256` of every entry in `build/resource-models.lock.json` before allowing a build or CI pass. Updating any OCR asset requires updating `build/resource-models.lock.json` and license notices in `THIRD_PARTY_NOTICES.md` in the same commit.
