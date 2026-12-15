"""Offline tests for the key pipeline (steps + timed OCR section with saved results).

These tests use fake runtimes and patched OCR/publish functions; they do not require
the game, a real Maa session, or network access. They cover ordered steps and key
events, timed OCR during presses, suppression of intermediate logs, gate/hold_until stop behavior,
shop_probe title and card scanning, result cleanup, history persistence, and the
publish_shop_items step.
"""
from __future__ import annotations

from types import SimpleNamespace
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from maapetit.agent.action.shop_item_scan import ShopItemScanAction
from maapetit.agent.shop_item_scan import (
    ShopItemScanRunner,
    KeyStep,
    PipelineResult,
    collect_unique_texts,
    prune_prefix_texts,
)
from maapetit.agent.aggregator_publish import (
    AggregatorConnectionError,
    ShopPublishResult,
)
from maapetit.agent.shop_item_vision import ShopItemRecognition
from maapetit.agent.shop_layout_vision import FIXED_SHOP_LAYOUT


class _FakeRuntime:
    """Records key actions and serves canned OCR hits; clock advances on sleep."""

    def __init__(self, texts=("购买",), on_ocr=None):
        self.stopped = False
        self.pressed: list[tuple[str, float | None, float]] = []
        self.sleeps: list[float] = []
        self.events: list[tuple[str, ...]] = []
        self.logs: list[str] = []
        self.clicks: list[tuple[int, int]] = []
        self.moves: list[tuple[int, int]] = []
        self.ocr_calls = 0
        self._texts = list(texts)
        self._on_ocr = on_ocr
        self._adapter = None

    def press_key(self, target, *, post_delay=0.0):
        self.pressed.append((str(target), None, float(post_delay)))
        self.events.append(("press", str(target)))
        return True

    def hold_key(self, target, seconds):
        self.pressed.append((str(target), float(seconds), 0.0))
        return True

    def sleep(self, seconds):
        self.sleeps.append(float(seconds))

    def log(self, text, **kwargs):
        self.logs.append(str(text))

    def click(self, x, y, *, post_delay=0.45, hold_alt=False):
        self.clicks.append((int(x), int(y)))
        return True

    def move(self, x, y):
        self.moves.append((int(x), int(y)))
        return True

    def _foreground_input(self):
        if self._adapter is None:
            self._adapter = _FakeAdapter(self.events)
        return self._adapter

    def ocr(self, *, roi=(0, 0, 1280, 720), frame=None, anchor="auto"):
        self.ocr_calls += 1
        self.events.append(("ocr",))
        if self._on_ocr is not None:
            self._on_ocr(self.ocr_calls)
        return [SimpleNamespace(text=t) for t in self._texts]


class _FakeAdapter:
    """Minimal foreground-input adapter that records key down/up events."""

    _KNOWN = ("forward", "left", "backward", "right", "slow_walk", "interact",
              "sprint", "jump", "skip")

    def __init__(self, events):
        self.events = events
        self.held: list[str] = []

    def _down(self, binding):
        self.held.append(binding.name)
        self.events.append(("down", binding.name))

    def _up(self, binding):
        if binding.name in self.held:
            self.held.remove(binding.name)
            self.events.append(("up", binding.name))

    @property
    def bindings(self):
        runtime = self

        class _Bindings:
            def get(self, name):
                if name not in _FakeAdapter._KNOWN:
                    raise ValueError(f"unknown key: {name}")
                return SimpleNamespace(name=name)

        return _Bindings()


class ShopItemScanTests(unittest.TestCase):
    """Behavior tests for ShopItemScanRunner and its text-cleaning helpers."""

    def test_steps_run_in_order_and_record_keys(self):
        """Runs steps in order and records press/hold key events."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="t", history_dir=tmp)
            result = runner.run(
                [
                    {"action": "forward", "seconds": 1.5},
                    {"action": "sprint"},
                    {"action": "interact", "post_delay": 0.5},
                ]
            )
        self.assertEqual(result.steps_run, 3)
        self.assertEqual(rt.pressed, [
            ("forward", 1.5, 0.0),
            ("sprint", None, 0.0),
            ("interact", None, 0.5),
        ])

    def test_recognize_section_saves_samples_and_does_not_alter_flow(self):
        """Samples OCR during a section without changing later step order."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="shop", history_dir=tmp)
            result = runner.run(
                [
                    {"action": "forward", "seconds": 0.5},
                    {
                        "recognize": {"text": "购买", "roi": [0, 0, 640, 360]},
                        "interval_s": 1.0,
                        "duration_s": 3.0,
                    },
                    {"action": "interact", "post_delay": 0.2},
                ]
            )
            self.assertTrue(Path(result.history_path).is_file())
            # key flow is unchanged by OCR hits: forward then interact still ran.
            self.assertEqual([p[0] for p in rt.pressed], ["forward", "interact"])
        self.assertGreaterEqual(len(result.samples), 1)
        self.assertTrue(any(s["matched"] for s in result.samples))
        self.assertEqual(result.samples[0]["texts"], ["购买"])

    def test_on_match_presses_f_when_interact_text_seen(self):
        """Presses the on_match key once when the expected text appears."""
        rt = _FakeRuntime(texts=("进入格连商店",))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="enter", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "recognize": {"text": "进入格连商店", "roi": [800, 300, 400, 300]},
                        "interval_s": 1.0,
                        "duration_s": 5.0,
                        "on_match": {"action": "interact", "post_delay": 0.9},
                        "stop_on_match": True,
                    }
                ]
            )
        self.assertEqual([p[0] for p in rt.pressed], ["interact"])
        self.assertTrue(any(s.get("triggered") for s in result.samples))
        self.assertEqual(result.steps_run, 1)

    def test_matches_when_ocr_splits_text_across_segments(self):
        """Matches text when OCR splits it into adjacent fragments."""
        rt = _FakeRuntime(texts=("进入", "格连商店"))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="split", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "recognize": {"text": "进入格连商店"},
                        "interval_s": 1.0,
                        "duration_s": 1.0,
                        "on_match": {"action": "interact"},
                        "stop_on_match": True,
                    }
                ]
            )
        self.assertTrue(any(s.get("triggered") for s in result.samples))
        self.assertEqual([p[0] for p in rt.pressed], ["interact"])

    def test_on_match_not_triggered_when_text_missing(self):
        """Does not trigger on_match when the expected text is absent."""
        rt = _FakeRuntime(texts=("背包",))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="miss", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "recognize": {"text": "进入格连商店"},
                        "interval_s": 1.0,
                        "duration_s": 1.0,
                        "on_match": {"action": "interact"},
                    }
                ]
            )
        self.assertEqual(rt.pressed, [])
        self.assertFalse(any(s.get("triggered") for s in result.samples))

    def test_gate_fails_when_shop_prompt_missing(self):
        """Fails the pipeline when the gate prompt is never recognized."""
        rt = _FakeRuntime(texts=("背包",))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="gate_fail", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "gate": {"text": "进入格连商店"},
                        "interval_s": 0.05,
                        "duration_s": 0.3,
                    },
                    {"action": "interact"},
                ]
            )
        self.assertTrue(result.failed)
        self.assertIn("进入格连商店", result.failure_reason)
        self.assertEqual(rt.pressed, [])  # subsequent steps must not run
        self.assertEqual(result.steps_run, 1)

    def test_gate_passes_and_continues_flow(self):
        """Passes the gate and continues executing the remaining steps."""
        rt = _FakeRuntime(texts=("进入格连商店",))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="gate_ok", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "gate": {"text": "进入格连商店"},
                        "interval_s": 0.05,
                        "duration_s": 1.0,
                    },
                    {"action": "interact"},
                ]
            )
        self.assertFalse(result.failed)
        self.assertEqual([p[0] for p in rt.pressed], ["interact"])

    def test_wait_step_sleeps_requested_seconds(self):
        """Sleeps for the configured wait duration through the runtime."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="wait", history_dir=tmp)
            result = runner.run([{"wait": 10.0}, {"action": "interact"}])
        self.assertFalse(result.failed)
        self.assertIn(10.0, rt.sleeps)
        self.assertEqual([p[0] for p in rt.pressed], ["interact"])

    def test_keys_step_holds_all_keys_simultaneously(self):
        """Holds all keys simultaneously for a multi-key step."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="keys", history_dir=tmp)
            result = runner.run([{"keys": ["right", "backward"], "seconds": 2.0}])
        self.assertFalse(result.failed)
        self.assertEqual(
            rt.events,
            [("down", "right"), ("down", "backward"), ("up", "backward"), ("up", "right")],
        )
        self.assertIn(2.0, rt.sleeps)

    def test_hold_with_recognize_samples_while_keys_are_held(self):
        """Samples OCR while keys are held."""
        rt = _FakeRuntime(texts=("胡萝卜",))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="hold_read", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "keys": ["right"],
                        "seconds": 0.3,
                        "recognize": {"text": "", "roi": [0, 0, 1280, 720]},
                        "interval_s": 0.05,
                    }
                ]
            )
        self.assertFalse(result.failed)
        names = [e[0] for e in rt.events]
        self.assertEqual(names[0], "down")
        self.assertEqual(names[-1], "up")
        self.assertIn("ocr", names)
        self.assertGreaterEqual(len(result.samples), 1)
        self.assertEqual(result.samples[0]["texts"], ["胡萝卜"])

    def test_recognized_text_is_not_logged_during_scan(self):
        """Keeps intermediate OCR text out of the runtime log."""
        rt = _FakeRuntime(texts=("胡萝卜",))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="live", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "recognize": {"text": "", "roi": [0, 0, 1280, 720]},
                        "interval_s": 0.05,
                        "duration_s": 0.25,
                    }
                ]
            )
        self.assertEqual(rt.logs, [])
        self.assertGreaterEqual(len(result.samples), 1)

    def test_start_recognize_keeps_sampling_across_subsequent_holds(self):
        """Keeps start_recognize sampling active across subsequent hold steps."""
        rt = _FakeRuntime(texts=("购买",))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="persist", history_dir=tmp)
            result = runner.run(
                [
                    {"start_recognize": {"text": "购买"}, "interval_s": 0.05},
                    {"action": "right", "seconds": 0.2},
                    {"keys": ["left", "backward"], "seconds": 0.2},
                ]
            )
            self.assertTrue(Path(result.history_path).is_file())
        self.assertFalse(result.failed)
        self.assertGreaterEqual(len(result.samples), 2)
        self.assertEqual(rt.logs, [])
        names = [e[0] for e in rt.events]
        self.assertIn("ocr", names)
        self.assertIn(("down", "right"), rt.events)
        self.assertIn(("down", "left"), rt.events)

    def test_start_recognize_shop_item_mode_records_item_name(self):
        """Uses shop-item OCR in start_recognize mode and stores the item name."""
        rt = _FakeRuntime()
        recognition = ShopItemRecognition("胡萝卜", ["胡萝卜", "购买"], "fallback")
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="persist_shop", history_dir=tmp)
            with patch(
                "maapetit.agent.shop_item_scan.recognize_shop_item",
                return_value=recognition,
            ):
                result = runner.run(
                    [
                        {"start_recognize": {"mode": "shop_item"}, "interval_s": 0.05},
                        {"keys": ["right", "forward"], "seconds": 0.15},
                    ]
                )
        self.assertFalse(result.failed)
        self.assertEqual(result.samples[0]["texts"], ["胡萝卜"])
        self.assertEqual(result.samples[0]["method"], "fallback")
        self.assertEqual(rt.ocr_calls, 0)
        self.assertEqual(rt.logs, [])

    def test_hold_until_releases_key_then_presses_f_on_match(self):
        """Releases held keys before pressing on_match after hold_until succeeds."""
        rt = _FakeRuntime(texts=("打开货柜",))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="hold_until", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "hold_until": {
                            "keys": ["backward"],
                            "recognize": {"text": "打开货柜"},
                            "interval_s": 0.05,
                            "timeout_s": 2.0,
                            "on_match": {"action": "interact", "post_delay": 0.5},
                        }
                    }
                ]
            )
        self.assertFalse(result.failed)
        names = [e[0] for e in rt.events]
        self.assertEqual(names[0], "down")
        # 命中后先松开方向键，再按 F
        up_index = rt.events.index(("up", "backward"))
        press_index = rt.events.index(("press", "interact"))
        self.assertLess(up_index, press_index)
        self.assertIn("ocr", names)
        self.assertIn(("interact", None, 0.5), rt.pressed)

    def test_hold_until_times_out_without_pressing(self):
        """Ends hold_until on timeout without pressing the on_match key."""
        rt = _FakeRuntime(texts=("背包",))
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="hold_timeout", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "hold_until": {
                            "keys": ["backward"],
                            "recognize": {"text": "打开货柜"},
                            "interval_s": 0.05,
                            "timeout_s": 0.25,
                            "on_match": {"action": "interact"},
                        }
                    }
                ]
            )
        self.assertFalse(result.failed)
        self.assertNotIn("interact", [p[0] for p in rt.pressed])
        self.assertIn(("up", "backward"), rt.events)

    def test_shop_item_mode_uses_shop_ocr_and_records_item_name(self):
        """Uses shop item OCR for recognize mode and stores the result."""
        rt = _FakeRuntime()
        recognition = ShopItemRecognition(
            "优雅紫色连衣裙", ["优雅紫色连衣裙", "购买", "1,100"], "fallback"
        )
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="shop", history_dir=tmp)
            with patch(
                "maapetit.agent.shop_item_scan.recognize_shop_item",
                return_value=recognition,
            ):
                result = runner.run(
                    [
                        {
                            "keys": ["right"],
                            "seconds": 0.2,
                            "recognize": {"mode": "shop_item"},
                            "interval_s": 0.05,
                        }
                    ]
                )
        self.assertFalse(result.failed)
        self.assertEqual(result.samples[0]["texts"], ["优雅紫色连衣裙"])
        self.assertEqual(result.samples[0]["method"], "fallback")
        self.assertEqual(result.samples[0]["raw_texts"], ["优雅紫色连衣裙", "购买", "1,100"])
        # mode=shop_item must not call the generic OCR path
        self.assertEqual(rt.ocr_calls, 0)

    def test_collect_unique_texts_merges_shop_items_and_dedupes(self):
        """Merges OCR samples and shop items with stable deduplication."""
        texts = collect_unique_texts(
            [{"texts": ["测试商品A", "测试商品B"]}, {"texts": ["测试商品B", "测试商品C"]}],
            ["测试商品B", "测试商品D"],
        )
        self.assertEqual(
            texts,
            ["测试商品A", "测试商品B", "测试商品C", "测试商品D"],
        )

    def test_collect_unique_texts_filters_short_and_navigation_texts(self):
        """Filters short texts and navigation prompts from merged results."""
        texts = collect_unique_texts(
            [
                {
                    "texts": [
                        "格连",
                        "打开货柜",
                        "进入格连商店",
                        "回收服饰",
                        "查看展牌",
                        "购买",
                        "短",
                        "测试商品",
                        "测试商品",
                        "杂货小物",
                    ]
                }
            ],
            ["格连", "测试商品", "打开货柜"],
        )
        self.assertEqual(texts, ["测试商品", "杂货小物"])

    def test_collect_unique_texts_prunes_shorter_prefixes(self):
        """Removes a shorter result when it is a prefix of a longer result."""
        texts = collect_unique_texts(
            [{"texts": ["殿黄恐龙", "殿黄恐龙睡衣", "殿黄恐龙鞋"]}],
            ["殿黄恐龙", "其他商品"],
        )
        self.assertEqual(texts, ["殿黄恐龙睡衣", "殿黄恐龙鞋", "其他商品"])

    def test_prune_prefix_texts_handles_order_and_non_prefix_pairs(self):
        """Preserves non-prefix pairs and input order when pruning prefixes."""
        self.assertEqual(
            prune_prefix_texts(
                ["殿黄恐龙睡衣", "殿黄恐龙", "殿黄恐龙鞋", "殿黄恐龙", "其他商品"]
            ),
            ["殿黄恐龙睡衣", "殿黄恐龙鞋", "其他商品"],
        )

    def test_publish_shop_items_step_posts_cleaned_items(self):
        """Publishes cleaned items and passes identity fields from the step."""
        rt = _FakeRuntime()
        outcome = ShopPublishResult(
            published_items=["测试商品"],
            entries=[{"id": "id-0", "ownerToken": "token-0"}],
            state_path="config/aggregator/publish_state.json",
        )
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(
                rt,
                name="publish",
                history_dir=tmp,
                publish_identity={
                    "starCode": "T2HUK2VA",
                    "authorUid": "123456789",
                    "authorName": "昵称",
                },
            )
            with patch(
                "maapetit.agent.shop_item_scan.recognize_shop_item",
                return_value=ShopItemRecognition(
                    "测试商品", ["测试商品"], "fallback"
                ),
            ), patch(
                "maapetit.agent.shop_item_scan.publish_shop_items",
                return_value=outcome,
            ) as publish_mock:
                result = runner.run(
                    [
                        {
                            "start_recognize": {"mode": "shop_item"},
                            "interval_s": 0.05,
                        },
                        {"action": "right", "seconds": 0.15},
                        {"publish_shop_items": {"catalog_check": False}},
                    ]
                )
        args, kwargs = publish_mock.call_args
        self.assertEqual(args[0], ["测试商品"])
        self.assertEqual(kwargs["star_code"], "T2HUK2VA")
        self.assertEqual(kwargs["author_uid"], "123456789")
        self.assertEqual(kwargs["author_name"], "昵称")
        self.assertFalse(kwargs["catalog_check"])
        self.assertFalse(result.failed)
        self.assertTrue(result.publish_uploaded)
        self.assertIn("识别结果：测试商品", rt.logs)
        self.assertIn("扫描内容完毕，正在上传聚合站。", rt.logs)
        self.assertLess(
            rt.logs.index("识别结果：测试商品"),
            rt.logs.index("扫描内容完毕，正在上传聚合站。"),
        )

    def test_publish_shop_items_skips_without_star_code(self):
        """Skips publish entirely when no star code is configured."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="publish_skip", history_dir=tmp)
            with patch(
                "maapetit.agent.shop_item_scan.publish_shop_items"
            ) as publish_mock:
                result = runner.run([{"publish_shop_items": {}}])
        publish_mock.assert_not_called()
        self.assertFalse(result.failed)
        self.assertFalse(result.publish_uploaded)
        self.assertEqual(rt.logs, [])

    def test_shop_probe_clicks_ocr_title_centers_and_scans_fixed_cards(self):
        """Clicks title centers found by OCR and scans fixed card centers."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="probe_fixed", history_dir=tmp)
            # OCR centers are supplied by the mock; cards still come from the fixed grid.
            title_centers = [(640, 95), (810, 95), (975, 95), (1140, 95)]
            with patch(
                "maapetit.agent.shop_item_scan.recognize_shop_item",
                return_value=ShopItemRecognition("测试商品", [], "fallback"),
            ), patch(
                "maapetit.agent.shop_item_scan.recognize_shop_title",
                side_effect=title_centers,
            ):
                result = runner.run(
                    [{"shop_probe": {"settle_s": 0.0, "hover_s": 0.0}}]
                )
        self.assertFalse(result.failed)
        self.assertEqual(rt.clicks, title_centers)
        self.assertEqual(
            len(rt.moves),
            len(FIXED_SHOP_LAYOUT.titles) * len(FIXED_SHOP_LAYOUT.cards),
        )
        self.assertEqual(result.shop_items, ["测试商品"])
        self.assertEqual(rt.logs, [])

    def test_shop_probe_scan_scope_limits_titles_and_cards(self):
        """Limits scanned titles and cards according to the scan config."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="probe_scope", history_dir=tmp)
            title_centers = [(836, 96), (1160, 96)]
            with patch(
                "maapetit.agent.shop_item_scan.recognize_shop_item",
                return_value=ShopItemRecognition("测试商品", [], "fallback"),
            ), patch(
                "maapetit.agent.shop_item_scan.recognize_shop_title",
                side_effect=title_centers,
            ):
                result = runner.run(
                    [
                        {
                            "shop_probe": {
                                "settle_s": 0.0,
                                "hover_s": 0.0,
                                "scan": {
                                    "杂货小物": [[0, 0], [0, 1]],
                                    "星球建设": "all",
                                },
                            }
                        }
                    ]
                )
        self.assertFalse(result.failed)
        self.assertEqual(rt.clicks, title_centers)
        self.assertEqual(len(rt.moves), 2 + 12)
        self.assertEqual(rt.logs, [])

    def test_shop_probe_skips_title_when_title_text_not_recognized(self):
        """Skips titles whose OCR text was not recognized."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="probe_missing", history_dir=tmp)
            with patch(
                "maapetit.agent.shop_item_scan.recognize_shop_title",
                return_value=None,
            ):
                result = runner.run(
                    [
                        {
                            "shop_probe": {
                                "settle_s": 0.0,
                                "hover_s": 0.0,
                                "scan": {"杂货小物": [[0, 0]]},
                            }
                        }
                    ]
                )
        self.assertFalse(result.failed)
        self.assertEqual(rt.clicks, [])
        self.assertEqual(rt.moves, [])
        self.assertEqual(rt.logs, [])

    def test_recognize_section_stops_when_task_stopped(self):
        """Stops the recognition section when the task is marked stopped."""
        holder = {}

        class _StoppingRuntime(_FakeRuntime):
            def sleep(self, seconds):
                holder["rt"].stopped = True

        rt = _StoppingRuntime()
        holder["rt"] = rt
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(rt, name="s", history_dir=tmp)
            result = runner.run(
                [
                    {
                        "recognize": {"text": "x"},
                        "interval_s": 0.5,
                        "duration_s": 999.0,
                    },
                    {"action": "interact"},
                ]
            )
        self.assertTrue(result.stopped)
        # The key step after the section must NOT run once stopped.
        self.assertEqual(rt.pressed, [])

    def test_history_accumulates_across_runs(self):
        """Appends history records across multiple runs."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            for _ in range(2):
                ShopItemScanRunner(rt, name="acc", history_dir=tmp).run(
                    [
                        {
                            "recognize": {"text": "购买"},
                            "interval_s": 1.0,
                            "duration_s": 1.0,
                        }
                    ]
                )
            path = Path(tmp) / "acc.json"
            import json
            entries = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(len(entries), 2)
        self.assertEqual(entries[0]["name"], "acc")

    def test_action_logs_only_final_result_and_upload_status(self):
        """Action replaces intermediate OCR logs with final summary and upload status."""
        rt = _FakeRuntime()
        result = PipelineResult(
            samples=[{"texts": ["测试商品"]}],
            shop_items=["测试商品"],
            publish_uploaded=True,
        )
        with patch(
            "maapetit.agent.action.shop_item_scan.Runtime", return_value=rt
        ), patch(
            "maapetit.agent.action.shop_item_scan.parse_custom_param",
            return_value={"steps": [{}]},
        ), patch(
            "maapetit.agent.action.shop_item_scan.ShopItemScanRunner"
        ) as runner_cls:
            runner_cls.return_value.run.return_value = result
            ok = ShopItemScanAction.run.__wrapped__(
                ShopItemScanAction(),
                None,
                SimpleNamespace(custom_action_param="{}"),
            )
        self.assertTrue(ok)
        self.assertEqual(
            rt.logs,
            ["识别结果：测试商品", "是否上传到聚合站：是"],
        )

    def test_action_reports_not_uploaded_when_publish_skipped(self):
        """Action reports no upload when no publish step produced an upload."""
        rt = _FakeRuntime()
        result = PipelineResult()
        with patch(
            "maapetit.agent.action.shop_item_scan.Runtime", return_value=rt
        ), patch(
            "maapetit.agent.action.shop_item_scan.parse_custom_param",
            return_value={"steps": [{}]},
        ), patch(
            "maapetit.agent.action.shop_item_scan.ShopItemScanRunner"
        ) as runner_cls:
            runner_cls.return_value.run.return_value = result
            ok = ShopItemScanAction.run.__wrapped__(
                ShopItemScanAction(),
                None,
                SimpleNamespace(custom_action_param="{}"),
            )
        self.assertTrue(ok)
        self.assertEqual(
            rt.logs,
            ["识别结果：（未识别到文字）", "是否上传到聚合站：否"],
        )

    def test_publish_connection_failure_keeps_pre_upload_summary(self):
        """Connection failures flag the publish error after logging the summary."""
        rt = _FakeRuntime()
        with tempfile.TemporaryDirectory() as tmp:
            runner = ShopItemScanRunner(
                rt,
                name="publish_conn",
                history_dir=tmp,
                publish_identity={
                    "starCode": "T2HUK2VA",
                    "authorUid": "123456789",
                    "authorName": "昵称",
                },
            )
            with patch(
                "maapetit.agent.shop_item_scan.recognize_shop_item",
                return_value=ShopItemRecognition("测试商品", ["测试商品"], "fallback"),
            ), patch(
                "maapetit.agent.shop_item_scan.publish_shop_items",
                side_effect=AggregatorConnectionError("timed out"),
            ):
                result = runner.run(
                    [
                        {"start_recognize": {"mode": "shop_item"}, "interval_s": 0.05},
                        {"action": "right", "seconds": 0.1},
                        {"publish_shop_items": {"catalog_check": False}},
                    ]
                )
        self.assertTrue(result.failed)
        self.assertTrue(result.publish_connection_failed)
        self.assertFalse(result.publish_uploaded)
        self.assertEqual(
            result.failure_reason,
            "聚合站连接失败，请检查网络后重新运行。",
        )
        self.assertIn("识别结果：测试商品", rt.logs)
        self.assertIn("扫描内容完毕，正在上传聚合站。", rt.logs)

    def test_action_logs_only_upload_status_when_summary_already_logged(self):
        """Action does not duplicate the summary already printed before upload."""
        rt = _FakeRuntime()
        result = PipelineResult(publish_uploaded=True, summary_logged=True)
        with patch(
            "maapetit.agent.action.shop_item_scan.Runtime", return_value=rt
        ), patch(
            "maapetit.agent.action.shop_item_scan.parse_custom_param",
            return_value={"steps": [{}]},
        ), patch(
            "maapetit.agent.action.shop_item_scan.ShopItemScanRunner"
        ) as runner_cls:
            runner_cls.return_value.run.return_value = result
            ok = ShopItemScanAction.run.__wrapped__(
                ShopItemScanAction(),
                None,
                SimpleNamespace(custom_action_param="{}"),
            )
        self.assertTrue(ok)
        self.assertEqual(rt.logs, ["是否上传到聚合站：是"])

    def test_action_reports_connection_failure_and_returns_false(self):
        """Connection failure logs the requested message and fails the action."""
        rt = _FakeRuntime()
        result = PipelineResult(
            failed=True,
            failure_reason="聚合站连接失败，请检查网络后重新运行。",
            publish_connection_failed=True,
            summary_logged=True,
        )
        with patch(
            "maapetit.agent.action.shop_item_scan.Runtime", return_value=rt
        ), patch(
            "maapetit.agent.action.shop_item_scan.parse_custom_param",
            return_value={"steps": [{}]},
        ), patch(
            "maapetit.agent.action.shop_item_scan.ShopItemScanRunner"
        ) as runner_cls:
            runner_cls.return_value.run.return_value = result
            ok = ShopItemScanAction.run.__wrapped__(
                ShopItemScanAction(),
                None,
                SimpleNamespace(custom_action_param="{}"),
            )
        self.assertFalse(ok)
        self.assertEqual(rt.logs, ["聚合站连接失败，请检查网络后重新运行。"])

if __name__ == "__main__":
    unittest.main()
