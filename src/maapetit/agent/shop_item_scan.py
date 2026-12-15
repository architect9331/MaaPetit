"""按键流水线：按步骤顺序执行按键，并在指定区间内按固定间隔识别、保存结果。

设计要点：
- 识别默认只做「记录」，**不影响**流水线控制流；步骤按顺序照常执行到底。
- 识别区间用 step 列表中的 ``recognize`` 步骤表示：进入该区间后按
  ``interval_s`` 周期调用 OCR，直到区间预算 ``duration_s`` 用尽（或任务停止）。
- 识别结果累积写入 ``config/shop_item_scan/<name>.json``，供其它功能读取。
- 全部等待走 ``task_time`` 可中断睡眠，禁止长阻塞。
- 额外支持 ``gate``（入口判断，失败即终止）、``wait``（停顿）、``keys``（多键同时按住）
  以及「按住 keys 的同时并行识别」。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
import json
import time
from pathlib import Path
from typing import Any, Callable, Sequence

from maapetit.paths import app_root
from maapetit.agent.scheduling import PeriodicSchedule
from maapetit.agent.shop_item_vision import ShopItemRecognition, recognize_shop_item
from maapetit.agent.shop_layout_vision import FIXED_SHOP_LAYOUT
from maapetit.agent.shop_title_vision import recognize_shop_title
from maapetit.agent.aggregator_publish import (
    AggregatorConnectionError,
    AggregatorPublishError,
    publish_shop_items,
)
from maapetit.agent.task_control import TaskStopped

ROOT = app_root()
DEFAULT_HISTORY_DIR = "config/shop_item_scan"

# 单次 OCR 采样上限，避免单条记录过大。
MAX_SAMPLES_PER_SECTION = 500
# 单次识别的 ROI 默认值（1280x720 参考坐标系）。
FULL_ROI = (0, 0, 1280, 720)

# 识别后数据清洗：丢弃过短文本与导航/交互提示文字。
MIN_RECOGNIZED_TEXT_LEN = 4
IGNORED_RECOGNITION_TEXTS = frozenset(
    {"格连", "打开货柜", "进入格连商店", "回收服饰", "查看展牌"}
)


def is_valid_recognition_text(text: Any) -> bool:
    """过滤空文本、过短文本以及已知的导航/交互提示词。"""
    value = str(text).strip()
    return len(value) >= MIN_RECOGNIZED_TEXT_LEN and value not in IGNORED_RECOGNITION_TEXTS


def _now_iso() -> str:
    """返回带本地时区的秒级 ISO 时间戳，写入历史记录用。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def prune_prefix_texts(texts: Sequence[str]) -> list[str]:
    """去除是另一结果前缀的较短结果（如 殿黄恐龙 / 殿黄恐龙睡衣）。

    「殿黄恐龙鞋」与「殿黄恐龙睡衣」互不为前缀，均保留。
    """
    items: list[str] = []
    for raw in texts:
        value = str(raw).strip()
        if value and value not in items:
            items.append(value)
    return [
        item
        for item in items
        if not any(other != item and other.startswith(item) for other in items)
    ]


def collect_unique_texts(
    samples: Sequence[dict[str, Any]],
    shop_items: Sequence[str],
) -> list[str]:
    """合并 OCR 采样与商品名识别结果，保序去重并去除前缀重复项。"""
    texts: list[str] = []
    for sample in samples:
        for text in sample.get("texts") or []:
            value = str(text).strip()
            if is_valid_recognition_text(value) and value not in texts:
                texts.append(value)
    for raw in shop_items:
        value = str(raw).strip()
        if is_valid_recognition_text(value) and value not in texts:
            texts.append(value)
    return prune_prefix_texts(texts)


@dataclass
class KeyStep:
    """``steps`` 中的一项：按键、识别区间、入口判断、等待或多键按住。"""

    key: str | None = None
    keys: tuple[str, ...] | None = None
    seconds: float | None = None
    post_delay: float = 0.0
    # 识别区间字段
    recognize: dict[str, Any] | None = None
    interval_s: float = 1.0
    duration_s: float = 0.0
    # 命中识别文本后可选触发一次按键（默认不触发，只记录结果）。
    on_match: dict[str, Any] | None = None
    stop_on_match: bool = False
    # 入口判断：未识别到文本则流水线失败终止。
    gate: dict[str, Any] | None = None
    # 纯等待（秒）。
    wait: float = 0.0
    # 从该步骤起开启持续识别：后续按住步骤期间按 interval_s 周期识别。
    start_recognize: dict[str, Any] | None = None
    # 按住 keys 直到识别到指定文字：命中后松开按键、停止识别并可触发 on_match。
    hold_until: dict[str, Any] | None = None
    # 商店标题点击 + 卡片悬停识别的测试步骤。
    shop_probe: dict[str, Any] | None = None
    # 将已识别到的商品自动发布到聚合站。
    publish_shop_items: dict[str, Any] | None = None


@dataclass
class PipelineResult:
    """流水线执行结果（可选返回给调用方）。"""

    steps_run: int = 0
    samples: list[dict[str, Any]] = field(default_factory=list)
    # shop_probe 阶段识别到的商品名（已去重，保持出现顺序）。
    shop_items: list[str] = field(default_factory=list)
    history_path: str = ""
    # 本次运行是否至少成功上传了一个商品到聚合站。
    publish_uploaded: bool = False
    # 上传前是否已经输出过最终识别结果，避免动作结束时重复输出。
    summary_logged: bool = False
    # 上传是否因网络连接失败（超时/SSL/连接中断）而失败。
    publish_connection_failed: bool = False
    stopped: bool = False
    failed: bool = False
    failure_reason: str = ""


class ShopItemScanRunner:
    """按步骤顺序执行按键，并在识别区间内按间隔采样记录。"""

    def __init__(
        self,
        runtime,
        *,
        name: str = "default",
        history_dir: str | Path | None = None,
        publish_identity: dict[str, str] | None = None,
    ) -> None:
        self.runtime = runtime
        self.name = (name or "default").strip() or "default"
        self.history_dir = Path(history_dir) if history_dir else ROOT / DEFAULT_HISTORY_DIR
        self.publish_identity = publish_identity or {}
        self.samples: list[dict[str, Any]] = []
        self.shop_items: list[str] = []
        self.publish_uploaded = False
        self.summary_logged = False
        self.publish_connection_failed = False
        self._active_recognition: dict[str, Any] | None = None

    # ── 历史文件 ────────────────────────────────────────────────────────
    @property
    def history_path(self) -> Path:
        return self.history_dir / f"{self.name}.json"

    def _append_history(self, entry: dict[str, Any]) -> None:
        """向历史 JSON 数组追加一条记录；采用临时文件原子替换。

        读取或写入失败时直接忽略：历史记录只是诊断数据，不能阻断按键流水线。
        """
        path = self.history_path
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            # 历史文件按列表保存；格式损坏或非列表时从空列表重新开始。
            existing: list[dict[str, Any]] = []
            if path.is_file():
                try:
                    loaded = json.loads(path.read_text(encoding="utf-8"))
                    if isinstance(loaded, list):
                        existing = loaded
                except (OSError, ValueError):
                    existing = []
            existing.append(entry)
            # 先写临时文件再替换，避免中途退出时留下半个 JSON。
            tmp = path.with_suffix(".tmp")
            tmp.write_text(
                json.dumps(existing, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            tmp.replace(path)
        except OSError:
            # 历史写入失败不应阻断流水线。
            pass

    # ── 执行 ─────────────────────────────────────────────────────────────
    def run(
        self,
        steps: Sequence[KeyStep | dict[str, Any]],
        *,
        on_sample: Callable[[dict[str, Any]], None] | None = None,
    ) -> PipelineResult:
        """执行完整步骤列表并返回本次运行的汇总结果。

        每个步骤按配置优先级分派到 gate/start_recognize/hold_until/shop_probe/
        publish_shop_items/wait/keys/recognize/单键流程。单个步骤的普通异常会转换为
        ``failed`` 结果并停止后续步骤；``TaskStopped`` 则向上抛出，交由外层任务控制。
        """
        result = PipelineResult(history_path=str(self.history_path))
        # 先把 JSON 字典统一转换为 KeyStep；解析失败会直接抛给调用方。
        parsed = [self._coerce_step(item) for item in steps]
        self._active_recognition = None
        self.publish_uploaded = False
        self.summary_logged = False
        self.publish_connection_failed = False
        started_recognition = False

        for step in parsed:
            # 每一步开始前检查任务停止；停止时保留已完成的采样并结束。
            if self._stopped():
                result.stopped = True
                break
            try:
                if step.gate is not None:
                    passed = self._run_gate(step)
                    result.steps_run += 1
                    if not passed:
                        # gate 是入口条件：长时间未识别到指定文字即判定整个任务失败。
                        result.failed = True
                        result.failure_reason = (
                            f"未识别到「{self._gate_text(step.gate)}」"
                        )
                        break
                elif step.start_recognize is not None:
                    # 开启后，后续按住类步骤（keys/单键长按）会自动并行采样，
                    # 直到 hold_until 命中或任务结束。
                    self._active_recognition = {
                        "cfg": step.start_recognize,
                        "interval_s": step.interval_s,
                    }
                    started_recognition = True
                    result.steps_run += 1
                elif step.hold_until is not None:
                    self._run_hold_until(step.hold_until, on_sample)
                    result.steps_run += 1
                elif step.shop_probe is not None:
                    self._run_shop_probe(step.shop_probe)
                    result.steps_run += 1
                elif step.publish_shop_items is not None:
                    self._run_publish_shop_items(step.publish_shop_items)
                    result.steps_run += 1
                elif step.wait > 0:
                    self._sleep(step.wait)
                    result.steps_run += 1
                elif step.keys is not None:
                    self._run_keys_step(step, on_sample)
                    result.steps_run += 1
                elif step.recognize is not None:
                    self._run_recognize_section(step, on_sample)
                    result.steps_run += 1
                else:
                    self._run_key_step(step, on_sample)
                    result.steps_run += 1
            except TaskStopped:
                # 停止信号必须继续向上传递，不能被当成本步骤失败吞掉。
                raise
            except Exception as error:
                # 其他异常（配置错误、OCR 异常等）记录为失败并终止当前流水线。
                result.failed = True
                result.failure_reason = str(error) or error.__class__.__name__
                break

        # 如果本次运行曾开启持续识别，结束时补写一条汇总历史。
        if started_recognition:
            cfg = (
                self._active_recognition.get("cfg")
                if self._active_recognition is not None
                else {"mode": "shop_item"}
            )
            self._append_history(
                {
                    "at": _now_iso(),
                    "name": self.name,
                    "start_recognize": dict(cfg or {}),
                    "samples": list(self.samples),
                }
            )

        result.samples = list(self.samples)
        result.shop_items = list(self.shop_items)
        result.publish_uploaded = self.publish_uploaded
        result.summary_logged = self.summary_logged
        result.publish_connection_failed = self.publish_connection_failed
        return result

    def _coerce_step(self, item: KeyStep | dict[str, Any]) -> KeyStep:
        """把 JSON 字典步骤规范化为 KeyStep，并校验必要字段。

        JSON 中同一对象只能表达一种步骤类型；这里按固定优先级判断，
        例如带 gate 的对象不会同时被解释为按键步骤。
        """
        if isinstance(item, KeyStep):
            return item
        if not isinstance(item, dict):
            raise ValueError("流水线步骤必须是对象。")

        # 优先级 1：入口判断（gate）。
        if item.get("gate") is not None:
            gate = item.get("gate")
            if not isinstance(gate, dict):
                raise ValueError("gate 必须是对象。")
            return KeyStep(
                gate=gate,
                interval_s=float(item.get("interval_s", 1.0)),
                duration_s=float(item.get("duration_s", 0.0)),
            )

        # 优先级 2：按住直到识别到指定文字（命中后松开并可选触发按键）。
        if item.get("hold_until") is not None:
            hold_until = item.get("hold_until")
            if not isinstance(hold_until, dict):
                raise ValueError("hold_until 必须是对象。")
            return KeyStep(hold_until=hold_until)

        # 优先级 3：商店标题点击 + 卡片悬停识别（shop_probe）。
        if item.get("shop_probe") is not None:
            shop_probe = item.get("shop_probe")
            if not isinstance(shop_probe, dict):
                raise ValueError("shop_probe 必须是对象。")
            return KeyStep(shop_probe=shop_probe)

        # 优先级 4：自动发布商品到聚合站（publish_shop_items）。
        if item.get("publish_shop_items") is not None:
            publish_cfg = item.get("publish_shop_items")
            if not isinstance(publish_cfg, dict):
                raise ValueError("publish_shop_items 必须是对象。")
            return KeyStep(publish_shop_items=publish_cfg)

        # 优先级 5：持续识别开始（后续按住步骤期间并行识别）。
        if item.get("start_recognize") is not None:
            start_recognize = item.get("start_recognize")
            if not isinstance(start_recognize, dict):
                raise ValueError("start_recognize 必须是对象。")
            return KeyStep(
                start_recognize=start_recognize,
                interval_s=float(item.get("interval_s", 1.0)),
            )

        # 优先级 6：纯等待。
        if item.get("wait") is not None:
            return KeyStep(wait=float(item.get("wait", 0.0)))

        # 优先级 7：多键同时按住（可选并行识别）。
        if item.get("keys") is not None:
            raw_keys = item.get("keys")
            if not isinstance(raw_keys, (list, tuple)) or not raw_keys:
                raise ValueError("keys 必须是非空数组。")
            recognize = item.get("recognize")
            if recognize is not None and not isinstance(recognize, dict):
                raise ValueError("recognize 必须是对象。")
            return KeyStep(
                keys=tuple(str(k) for k in raw_keys),
                seconds=(
                    float(item["seconds"]) if item.get("seconds") is not None else None
                ),
                post_delay=float(item.get("post_delay", 0.0)),
                recognize=recognize,
                interval_s=float(item.get("interval_s", 1.0)),
            )

        # 优先级 8：仅识别区间（不需要按住按键）。
        if item.get("recognize") is not None:
            recognize = item.get("recognize")
            if not isinstance(recognize, dict):
                raise ValueError("recognize 必须是对象。")
            on_match = item.get("on_match")
            if on_match is not None and not isinstance(on_match, dict):
                raise ValueError("on_match 必须是对象。")
            return KeyStep(
                recognize=recognize,
                interval_s=float(item.get("interval_s", 1.0)),
                duration_s=float(item.get("duration_s", 0.0)),
                on_match=on_match,
                stop_on_match=bool(item.get("stop_on_match", False)),
            )

        # 兜底：普通按键步骤，兼容 name/action/key/value 几种写法。
        key = item.get("name") or item.get("action") or item.get("key") or item.get("value")
        if not key:
            raise ValueError("按键步骤缺少 name/action/key。")
        return KeyStep(
            key=str(key),
            seconds=(
                float(item["seconds"]) if item.get("seconds") is not None else None
            ),
            post_delay=float(item.get("post_delay", 0.0)),
        )

    def _stopped(self) -> bool:
        """读取 runtime.stopped；测试替身或异常情况下返回 False。"""
        try:
            return bool(self.runtime.stopped)
        except Exception:
            return False

    def _sleep(self, seconds: float) -> None:
        """可中断睡眠：统一走 runtime.sleep，避免直接阻塞主循环。"""
        if seconds > 0:
            self.runtime.sleep(seconds)

    def _run_key_step(
        self,
        step: KeyStep,
        on_sample: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        """执行单个按键步骤；长按时复用多键按住逻辑以支持并行识别。"""
        target = str(step.key)
        if step.seconds is not None:
            seconds = float(step.seconds)
            # 如果本步骤没有显式配置识别，但之前 start_recognize 已开启，
            # 就把持续识别配置附加到这一次长按上。
            cfg = step.recognize
            interval = step.interval_s
            if cfg is None and self._active_recognition is not None:
                cfg = self._active_recognition.get("cfg")
                interval = float(self._active_recognition.get("interval_s", interval))
            if cfg is not None:
                self._run_keys_step(
                    KeyStep(
                        keys=(target,),
                        seconds=seconds,
                        interval_s=interval,
                        recognize=cfg,
                    ),
                    on_sample,
                )
                return
            self.runtime.hold_key(target, seconds)
        else:
            self.runtime.press_key(target, post_delay=step.post_delay)

    def _run_keys_step(
        self,
        step: KeyStep,
        on_sample: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        """同时按住多个按键 seconds 秒；带 recognize（或已开启持续识别）时在按住期间按间隔识别。

        按下和抬起直接使用 runtime 的前台输入 adapter；无论识别是否抛异常，
        finally 都按相反顺序释放按键，避免按键黏在按下状态。
        """
        keys = [str(k) for k in (step.keys or ())]
        if not keys:
            return
        seconds = float(step.seconds or 0.0)
        if seconds <= 0:
            for k in keys:
                self.runtime.press_key(k, post_delay=step.post_delay)
            return

        # 显式 recognize 优先于全局持续识别配置。
        cfg = step.recognize
        interval = step.interval_s
        if cfg is None and self._active_recognition is not None:
            cfg = self._active_recognition.get("cfg")
            interval = float(self._active_recognition.get("interval_s", interval))

        # 先解析所有绑定再按下，避免中途因未知按键只按下了一部分。
        adapter = self.runtime._foreground_input()
        bindings = [adapter.bindings.get(k) for k in keys]
        try:
            for binding in bindings:
                adapter._down(binding)
            if cfg is not None:
                self._poll_section(cfg, interval, seconds, on_sample)
            else:
                self._sleep(seconds)
        finally:
            for binding in reversed(bindings):
                try:
                    adapter._up(binding)
                except Exception:
                    pass

    def _run_hold_until(
        self,
        cfg: dict[str, Any],
        on_sample: Callable[[dict[str, Any]], None] | None = None,
    ) -> bool:
        """按住 keys 直到识别到指定文字；命中后松开按键、停止识别，并可选执行 on_match。

        ``recognize`` 定义 OCR 条件和 ``timeout_s``；超时或任务停止时停止轮询，
        但无论是否命中，按键都会在 finally 中释放。命中后的 on_match 只在松开按键后执行。
        """
        keys = [str(k) for k in (cfg.get("keys") or ())]
        if not keys:
            raise ValueError("hold_until 需要 keys 数组。")
        recognize = cfg.get("recognize")
        if not isinstance(recognize, dict):
            raise ValueError("hold_until 需要 recognize 对象。")
        interval_s = float(cfg.get("interval_s", 1.0))
        timeout_s = float(cfg.get("timeout_s", 0.0))
        on_match = cfg.get("on_match")
        if on_match is not None and not isinstance(on_match, dict):
            raise ValueError("hold_until 的 on_match 必须是对象。")

        matched = False

        def handle(sample: dict[str, Any]) -> bool:
            nonlocal matched
            if on_sample is not None:
                try:
                    on_sample(sample)
                except Exception:
                    pass
            if sample.get("matched"):
                matched = True
                sample["triggered"] = True
                return True
            return False

        adapter = self.runtime._foreground_input()
        bindings = [adapter.bindings.get(k) for k in keys]
        try:
            # 先全部按下，再在按住期间轮询 OCR，直到 handle 返回 True 或超时。
            for binding in bindings:
                adapter._down(binding)
            self._poll_section(recognize, interval_s, timeout_s, handle)
        finally:
            for binding in reversed(bindings):
                try:
                    adapter._up(binding)
                except Exception:
                    pass

        if matched:
            # 命中后停止持续识别（若之前已开启），再执行 on_match 按键。
            # on_match 本身不参与本步骤的结果；解析失败时忽略，保持主流程继续。
            self._active_recognition = None
            if on_match is not None:
                try:
                    self._run_key_step(self._coerce_step(on_match))
                except (ValueError, TypeError, KeyError):
                    pass
        return matched

    def _run_shop_probe(self, cfg: dict[str, Any]) -> None:
        """先 OCR 识别标题文字再点击 → 逐张悬停卡片并调用 shop_ocr 识别商品名。

        配置字段：``settle_s`` 点击标题后的等待，``hover_s`` 悬停卡片后的等待，
        ``title_timeout_s``/``title_interval_s`` 标题 OCR 的重试参数；可选 ``scan``
        映射用于只扫描指定标题及其行列。标题识别失败时跳过该标题，不做固定坐标盲点。
        """
        settle_s = max(0.0, float(cfg.get("settle_s", 0.8)))
        hover_s = max(0.0, float(cfg.get("hover_s", 0.5)))
        title_timeout_s = max(0.0, float(cfg.get("title_timeout_s", 5.0)))
        title_interval_s = max(0.05, float(cfg.get("title_interval_s", 0.2)))
        # scan 为可选过滤："all"/"*" 表示该标题扫描全部卡片；
        # 数组形式表示只扫描指定的 (row, col)，非法坐标会被跳过。
        scan_cfg = cfg.get("scan")
        scan_map: dict[str, list[tuple[int, int]] | None] | None = None
        if isinstance(scan_cfg, dict):
            scan_map = {}
            for name, spec in scan_cfg.items():
                if isinstance(spec, str) and spec.strip().lower() in ("all", "*"):
                    scan_map[str(name)] = None
                elif isinstance(spec, (list, tuple)):
                    coords: list[tuple[int, int]] = []
                    for pair in spec:
                        if isinstance(pair, (list, tuple)) and len(pair) >= 2:
                            try:
                                coords.append((int(pair[0]), int(pair[1])))
                            except (TypeError, ValueError):
                                continue
                    scan_map[str(name)] = coords
        layout = FIXED_SHOP_LAYOUT

        # 只遍历布局中配置的标题；scan_map 存在时还需命中过滤表。
        titles = list(layout.titles)
        if scan_map is not None:
            titles = [t for t in titles if t in scan_map]
        records: list[dict[str, Any]] = []
        for title in titles:
            if self._stopped():
                break
            # 每个标题都重新 OCR 定位；只有找到文字才点击，未找到则直接跳过该标题。
            center = recognize_shop_title(
                self.runtime,
                title,
                timeout_s=title_timeout_s,
                interval_s=title_interval_s,
            )
            if center is None:
                continue
            tx, ty = center
            self.runtime.click(tx, ty)
            self._sleep(settle_s)

            # 默认扫描该界面的全部 3×4 卡片；scan 配置了坐标列表时只保留指定槽位。
            cards = list(FIXED_SHOP_LAYOUT.cards)
            if scan_map is not None:
                spec = scan_map.get(title)
                if spec is not None:
                    wanted = set(spec)
                    cards = [c for c in cards if (c.row, c.col) in wanted]

            # 逐张卡片：移入中心 → 等待详情浮层出现 → 调用 F8 同款商品名识别。
            for card in cards:
                if self._stopped():
                    break
                mx, my = card.center
                self.runtime.move(mx, my)
                self._sleep(hover_s)
                recognition = self._capture_shop_item()
                # 只把通过最小长度/提示词过滤的名称加入最终商品列表；
                # raw_texts 仍会完整写入 records，便于问题排查。
                item_name = recognition.item_name or ""
                if is_valid_recognition_text(item_name) and item_name not in self.shop_items:
                    self.shop_items.append(item_name)
                # 每张卡片单独留档，记录源标题、行列、中心坐标、识别分支和原始 OCR。
                records.append(
                    {
                        "title": title,
                        "row": card.row,
                        "col": card.col,
                        "center": [mx, my],
                        "item_name": item_name or None,
                        "raw_texts": recognition.raw_texts,
                        "method": recognition.method,
                    }
                )

        # 扫描结束后去掉被更长结果包含的前缀项（如「殿黄恐龙」被「殿黄恐龙睡衣」覆盖）。
        self.shop_items = prune_prefix_texts(self.shop_items)
        self._append_history(
            {
                "at": _now_iso(),
                "name": self.name,
                "titles": list(titles),
                "items": records,
            }
        )

    def _run_publish_shop_items(self, cfg: dict[str, Any]) -> None:
        """将最终识别结果发布到聚合站商店频道（复用同一接口与校验）。

        没有配置星空码时静默跳过；有效商品由 ``collect_unique_texts`` 统一清理。
        ``catalog_check`` 控制是否查询商品目录过滤未知名称，发布异常会转换成 RuntimeError
        交给上层记录为流水线失败，而不是在发布器内部吞掉。
        """
        identity = self.publish_identity or {}
        star_code = str(identity.get("starCode") or "").strip()
        if not star_code:
            # 没有配置星空码时不发布；识别信息会在任务结束时统一输出。
            return
        # 发布使用与最终日志相同的清理结果，避免把短文本/导航词当成商品。
        items = collect_unique_texts(self.samples, self.shop_items)
        if not items:
            return
        # 上传前先输出最终识别内容，网络失败时也能看到已识别结果。
        self._log("识别结果：" + " / ".join(items))
        self.summary_logged = True
        self._log("扫描内容完毕，正在上传聚合站。")
        # 目录查询与 batch 请求都在 aggregator_publish 中完成；这里只负责日志和历史。
        try:
            outcome = publish_shop_items(
                items,
                star_code=star_code,
                author_uid=str(identity.get("authorUid") or ""),
                author_name=str(identity.get("authorName") or ""),
                catalog_check=bool(cfg.get("catalog_check", True)),
            )
        except AggregatorConnectionError as error:
            self.publish_connection_failed = True
            raise RuntimeError("聚合站连接失败，请检查网络后重新运行。") from error
        except AggregatorPublishError as error:
            raise RuntimeError(f"聚合站发布失败：{error}") from error
        if outcome.published_items:
            self.publish_uploaded = True
        # 只向历史写入可公开的摘要与条目 id，不把 ownerToken 写入历史文件。
        self._append_history(
            {
                "at": _now_iso(),
                "name": self.name,
                "publish": {
                    "published_items": list(outcome.published_items),
                    "skipped_items": list(outcome.skipped_items),
                    "ids": [entry["id"] for entry in outcome.entries],
                    "state_path": outcome.state_path,
                },
            }
        )

    # ── 入口判断 ─────────────────────────────────────────────────────────
    @staticmethod
    def _gate_text(gate: dict[str, Any]) -> str:
        return str(gate.get("text") or "").strip()

    def _run_gate(self, step: KeyStep) -> bool:
        """轮询 gate 条件，命中返回 True；超时或停止返回 False。"""
        cfg = step.gate or {}
        expected = self._gate_text(cfg)
        if not expected:
            raise ValueError("gate 必须提供 text。")
        matched = False

        def handle(sample: dict[str, Any]) -> bool:
            # gate 只关心是否命中，命中后让轮询提前结束。
            nonlocal matched
            if sample.get("matched"):
                matched = True
                return True
            return False

        # 无论超时还是提前命中，都记录本次 gate 结果和采样，便于诊断入口判断。
        self._poll_section(cfg, step.interval_s, step.duration_s, handle)
        self._append_history(
            {
                "at": _now_iso(),
                "name": self.name,
                "gate": expected,
                "matched": matched,
                "samples": list(self.samples),
            }
        )
        return matched

    # ── 识别区间 ─────────────────────────────────────────────────────────
    def _run_recognize_section(
        self,
        step: KeyStep,
        on_sample: Callable[[dict[str, Any]], None] | None,
    ) -> None:
        """执行一段纯识别区间；可选 on_match 只触发一次，stop_on_match 控制提前结束。"""
        cfg = step.recognize or {}
        expected: str = str(cfg.get("text") or "")
        matched_once = False

        def handle(sample: dict[str, Any]) -> bool:
            # matched_once 保证同一段识别区间最多执行一次 on_match 按键。
            nonlocal matched_once
            if on_sample is not None:
                try:
                    on_sample(sample)
                except Exception:
                    pass
            if sample.get("matched") and step.on_match is not None and not matched_once:
                matched_once = True
                sample["triggered"] = True
                try:
                    self._run_key_step(self._coerce_step(step.on_match))
                except (ValueError, TypeError, KeyError):
                    pass
                if step.stop_on_match or self._stopped():
                    return True
            return False

        self._poll_section(cfg, step.interval_s, step.duration_s, handle)
        self._append_history(
            {
                "at": _now_iso(),
                "name": self.name,
                "expected": expected,
                "samples": self.samples,
            }
        )

    def _poll_section(
        self,
        cfg: dict[str, Any],
        interval_s: float,
        duration_s: float,
        on_sample: Callable[[dict[str, Any]], bool | None] | None = None,
    ) -> None:
        """按 interval 周期 OCR，直到 duration_s 用尽、命中回调返回 True 或任务停止。"""
        cfg = cfg or {}
        interval = max(0.05, float(interval_s))
        duration = max(0.0, float(duration_s))
        expected: str = str(cfg.get("text") or "")
        roi = self._resolve_roi(cfg.get("roi"))
        mode = str(cfg.get("mode") or "").strip().lower()
        started = time.monotonic()
        # duration<=0 表示不设总预算（由命中回调或任务停止结束）。
        deadline = started + duration if duration > 0 else started

        # PeriodicSchedule requires positive intervals AND positive cooldowns;
        # an unused tiny cooldown keeps the scheduler contract satisfied.
        # 这里把 interval 作为采样最小间隔；循环中再按小步睡眠以便及时响应停止。
        schedule = PeriodicSchedule({"ocr": interval}, {"ocr": 0.01}, now=time.monotonic())
        while not self._stopped():
            now = time.monotonic()
            if duration > 0 and now >= deadline:
                break
            if "ocr" not in schedule.due(now):
                # 距离下次采样还有间隔：分段睡眠，保证可中断。
                wait = max(0.05, min(interval * 0.25, 0.25))
                if duration > 0:
                    wait = min(wait, max(0.0, deadline - now))
                self._sleep(wait)
                continue

            if mode == "shop_item":
                recognition = self._capture_shop_item()
                hits = [recognition.item_name] if recognition.item_name else []
                sample = {
                    "at": _now_iso(),
                    "elapsed_s": round(now - started, 2),
                    "texts": hits,
                    "raw_texts": recognition.raw_texts,
                    "method": recognition.method,
                    "matched": self._match_expected(expected, hits),
                }
            else:
                hits = self._capture_texts(roi)
                sample = {
                    "at": _now_iso(),
                    "elapsed_s": round(now - started, 2),
                    "texts": hits,
                    "matched": self._match_expected(expected, hits),
                }
            # 保留最近 MAX_SAMPLES_PER_SECTION 条，防止长时间识别把历史/内存撑大。
            self.samples.append(sample)
            if len(self.samples) > MAX_SAMPLES_PER_SECTION:
                self.samples = self.samples[-MAX_SAMPLES_PER_SECTION:]
            # 回调返回 True 表示本区间目标已满足；回调异常不应打断流水线。
            should_stop = False
            if on_sample is not None:
                try:
                    should_stop = bool(on_sample(sample))
                except Exception:
                    should_stop = False
            if should_stop:
                break
            schedule.checked("ocr", time.monotonic(), acted=False)

    def _log(self, text: str) -> None:
        """优先使用 runtime.log；测试替身缺少日志方法时静默忽略。"""
        log = getattr(self.runtime, "log", None)
        if callable(log):
            try:
                log(text)
            except Exception:
                pass

    @staticmethod
    def _match_expected(expected: str, hits: Sequence[str]) -> bool | None:
        """匹配识别文本；空文本不做匹配（返回 None）。OCR 可能拆词，按整行再拼一次。"""
        if not expected:
            return None
        if any(expected in text for text in hits):
            return True
        joined = "".join(text.strip() for text in hits)
        return expected in joined

    def _resolve_roi(self, raw: Any) -> tuple[int, int, int, int]:
        """解析 [x,y,w,h] ROI；格式错误时使用全画面 1280×720 兜底。"""
        if isinstance(raw, (list, tuple)) and len(raw) == 4:
            try:
                return (int(raw[0]), int(raw[1]), int(raw[2]), int(raw[3]))
            except (TypeError, ValueError):
                return FULL_ROI
        return FULL_ROI

    def _capture_texts(self, roi: tuple[int, int, int, int]) -> list[str]:
        """捕获一帧并 OCR，返回文本列表（异常时返回空列表）。"""
        try:
            hits = self.runtime.ocr(roi=roi)
            return [h.text for h in hits if getattr(h, "text", "")]
        except Exception:
            return []

    def _capture_shop_item(self) -> ShopItemRecognition:
        """按 shop_ocr.rs 的流程识别格连商店商品名（异常时返回未识别）。"""
        try:
            return recognize_shop_item(self.runtime)
        except Exception:
            return ShopItemRecognition(None, [], "error")
