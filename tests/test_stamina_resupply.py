"""Offline unit tests for Glenn shop auto-navigation and stamina-food auto-resupply."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
import unittest

import numpy as np

from maapetit.agent.action.shop_bulk_buy import (
    ShopBulkBuyVision,
    _classify_shop_dialogue_choice,
    _ensure_grocery_tab_active,
    _is_indoors_hud,
    _npc_interact_prompt_visible,
    _open_shop_via_npc_dialogue,
)
from maapetit.agent.action.stamina_resupply import (
    StaminaResupplyResult,
    run_stamina_resupply_chain,
)

ROOT = Path(__file__).resolve().parents[1]


class _FakeChoice:
    def __init__(self, text: str, box: tuple[int, int, int, int]):
        self.text = text
        self.box = box


class GlennShopDialogueTests(unittest.TestCase):
    def test_classify_shop_dialogue_choice_blocks_sell_market_and_chat(self) -> None:
        self.assertEqual(_classify_shop_dialogue_choice("我想买东西"), "shop")
        self.assertEqual(_classify_shop_dialogue_choice("买点什么"), "shop")
        self.assertEqual(_classify_shop_dialogue_choice("杂货小物"), "shop")
        self.assertEqual(_classify_shop_dialogue_choice("找你有点事。"), "submenu")
        for forbidden in ("卖东西", "出售", "今日菜市", "菜价", "找你聊天", "充值", "现在没事了", "取消"):
            self.assertEqual(_classify_shop_dialogue_choice(forbidden), "forbidden", forbidden)

    def test_open_shop_via_npc_dialogue_walks_interact_submenu_and_shop(self) -> None:
        step = {"n": 0}
        events: list[tuple[str, object]] = []
        dummy_frame = np.zeros((720, 1280, 3), dtype=np.uint8)

        class FakeRuntime:
            stopped = False

            def capture(self):
                return dummy_frame

            def log(self, _msg: str, **_kw):
                pass

            def sleep(self, _s: float):
                pass

            def press_key(self, key: str, **_kw):
                events.append(("key", key))
                step["n"] += 1
                return True

            def click_box(self, box, **_kw):
                events.append(("click", box))
                step["n"] += 1
                return True

            def find_text(self, keywords, **_kw):
                # Shop tab appears at step >= 4
                if step["n"] >= 4 and any("杂货小物" in str(k) for k in keywords):
                    return SimpleNamespace(text="杂货小物", box=(200, 30, 100, 30))
                return None

        class FakeVision:
            @staticmethod
            def is_tab_underlined(_frame, _box):
                return True

            @staticmethod
            def find_item_card(_frame, _key):
                return None

        class FakeDetector:
            @staticmethod
            def has_dialogue_bubble(_frame):
                return step["n"] == 1

            @staticmethod
            def read_choices(_rt, _frame):
                if step["n"] == 2:
                    return [
                        _FakeChoice("找你聊天", (850, 200, 180, 40)),
                        _FakeChoice("找你有点事。", (850, 260, 180, 40)),
                    ]
                if step["n"] == 3:
                    return [
                        _FakeChoice("今日菜市", (850, 200, 180, 40)),
                        _FakeChoice("卖东西", (850, 260, 180, 40)),
                        _FakeChoice("我想买东西", (850, 320, 180, 40)),
                    ]
                return []

        ok, _, reason = _open_shop_via_npc_dialogue(
            FakeRuntime(),  # type: ignore[arg-type]
            FakeVision(),  # type: ignore[arg-type]
            "格连",
            timeout_s=10.0,
            detector=FakeDetector(),
        )
        self.assertTrue(ok, reason)
        self.assertEqual(events[0], ("key", "interact"))
        self.assertEqual(events[1], ("key", "skip"))
        self.assertEqual(events[2], ("click", (850, 260, 180, 40)))
        self.assertEqual(events[3], ("click", (850, 320, 180, 40)))

    def test_main_hud_planet_build_button_is_not_misclassified_as_wrong_shop_tab(self) -> None:
        dummy_frame = np.zeros((720, 1280, 3), dtype=np.uint8)

        class FakeHudRuntime:
            def find_text(self, keywords, **_kw):
                for kw in keywords:
                    if str(kw) in ("活动中心", "络米足迹", "背包", "星球建设"):
                        return SimpleNamespace(text=str(kw), box=(900, 30, 60, 30))
                return None

        class FakeVision:
            @staticmethod
            def find_item_card(_frame, _key):
                return None

        ok, _, reason = _ensure_grocery_tab_active(
            FakeHudRuntime(),  # type: ignore[arg-type]
            FakeVision(),  # type: ignore[arg-type]
            dummy_frame,
        )
        self.assertFalse(ok)
        self.assertEqual(reason, "shop_not_found")


class StaminaResupplyChainTests(unittest.TestCase):
    def test_full_resupply_chain_buys_cooks_stows_and_returns_to_coast(self) -> None:
        calls: list[tuple[str, object]] = []

        class FakeRuntime:
            stopped = False
            capture_horizontal_scale = 1.0

            def log(self, _msg: str, **_kw):
                pass

            def press_key(self, key, **_kw):
                calls.append(("press_key", key))
                return True

        def fake_shop(_rt, params):
            calls.append(("shop", params))
            return SimpleNamespace(succeeded=True, total_deals=20, counts={"meat": 10, "egg": 10}, stop_reason="")

        def fake_deploy(_rt, **kw):
            calls.append(("deploy", kw.get("target")))
            return SimpleNamespace(succeeded=True, placed_from_backpack=True, appliance_matched="便携炉灶", stop_reason="")

        def fake_cook(_rt, _vision, **kw):
            calls.append(("cook", (kw.get("recipe"), kw.get("max_quality"), kw.get("auto_max_batch"))))
            return SimpleNamespace(succeeded=True, rounds=20, stop_reason="ingredients_exhausted")

        def fake_stow(_rt, **kw):
            calls.append(("stow", kw.get("custom_name")))
            return SimpleNamespace(succeeded=True, stowed=True)

        def fake_recover(_rt, **kw):
            calls.append(("recover", kw.get("for_fishing")))
            return True

        res = run_stamina_resupply_chain(
            FakeRuntime(),  # type: ignore[arg-type]
            recipe="肉饼蒸蛋",
            shop_loops=10,
            max_quality="blue",
            return_to_coast=True,
            shop_runner=fake_shop,
            deploy_runner=fake_deploy,
            cook_runner=fake_cook,
            stow_runner=fake_stow,
            recover_runner=fake_recover,
            cooking_vision=object(),
        )
        self.assertIsInstance(res, StaminaResupplyResult)
        self.assertTrue(res.succeeded)
        self.assertEqual(res.meat_deals, 10)
        self.assertEqual(res.egg_deals, 10)
        self.assertEqual(res.cooked_rounds, 20)
        self.assertTrue(res.returned_to_coast)
        self.assertEqual([c[0] for c in calls], ["shop", "deploy", "cook", "stow", "press_key", "recover"])
        shop_params = calls[0][1]
        assert isinstance(shop_params, dict)
        self.assertTrue(shop_params["auto_navigate_shop"])
        self.assertEqual(shop_params["shop_npc"], "格连")
        self.assertEqual(shop_params["items"], {"meat": True, "egg": True, "milk": False})
        self.assertEqual(shop_params["loops"], 10)
        self.assertEqual(calls[2][1], ("肉饼蒸蛋", "blue", True))

    def test_resupply_aborts_before_deploy_when_shop_buys_nothing(self) -> None:
        deployed = {"called": False}

        class FakeRuntime:
            stopped = False

            def log(self, _msg: str, **_kw):
                pass

        res = run_stamina_resupply_chain(
            FakeRuntime(),  # type: ignore[arg-type]
            shop_runner=lambda _rt, _p: SimpleNamespace(succeeded=False, total_deals=0, counts={}, stop_reason="shop_nav_failed"),
            deploy_runner=lambda *_a, **_kw: deployed.__setitem__("called", True),
            cooking_vision=object(),
        )
        self.assertFalse(res.succeeded)
        self.assertEqual(res.stop_reason, "shop_nav_failed")
        self.assertFalse(deployed["called"])


    def test_is_tab_underlined_ignores_item_card_top_border_below_tab_bar(self) -> None:
        frame = np.full((720, 1280, 3), (60, 75, 70), dtype=np.uint8)
        # Active tab "备忘所需" has bright cream pill at dy=8..14 below its box (630, 86, 82, 24).
        frame[118:125, 610:732] = (210, 244, 250)
        # Inactive tab "杂货小物" at (797, 86, 80, 24) has NO pill at dy=0..22, only bright cream item card top at dy=32..36.
        frame[142:170, 760:910] = (224, 240, 244)
        self.assertTrue(ShopBulkBuyVision.is_tab_underlined(frame, (630, 86, 82, 24)))
        self.assertFalse(ShopBulkBuyVision.is_tab_underlined(frame, (797, 86, 80, 24)))

    def test_indoors_hud_detection_and_door_prompt_rejection(self) -> None:
        blank = np.zeros((720, 1280, 3), dtype=np.uint8)

        class IndoorRuntime:
            def capture(self):
                return blank

            def find_text(self, target, **_kw):
                targets = (target,) if isinstance(target, str) else tuple(target)
                if any(t in ("活动中心", "背包") for t in targets):
                    return SimpleNamespace(text="活动中心", box=(960, 40, 60, 24))
                if any(t in ("格连",) for t in targets):
                    return SimpleNamespace(text="进入格连商店", box=(860, 380, 120, 30))
                return None

        rt_in = IndoorRuntime()
        self.assertTrue(_is_indoors_hud(rt_in, blank))  # type: ignore[arg-type]
        self.assertFalse(_npc_interact_prompt_visible(rt_in, blank, ("格连",)))  # type: ignore[arg-type]

        class OutdoorRuntime:
            def capture(self):
                return blank

            def find_text(self, target, **_kw):
                targets = (target,) if isinstance(target, str) else tuple(target)
                if any(t in ("活动中心", "背包", "星球建设", "络米足迹") for t in targets):
                    return SimpleNamespace(text=targets[0], box=(960, 40, 60, 24))
                if any(t in ("格连",) for t in targets):
                    return SimpleNamespace(text="格连", box=(860, 380, 60, 30))
                return None

        rt_out = OutdoorRuntime()
        self.assertFalse(_is_indoors_hud(rt_out, blank))  # type: ignore[arg-type]
        self.assertTrue(_npc_interact_prompt_visible(rt_out, blank, ("格连",)))  # type: ignore[arg-type]

    def test_resupply_exits_indoors_before_deploying_portable_stove(self) -> None:
        events: list[tuple[str, object]] = []
        blank = np.zeros((720, 1280, 3), dtype=np.uint8)

        class IndoorAfterShopRuntime:
            stopped = False

            def log(self, _msg: str, **_kw):
                pass

            def capture(self):
                return blank

            def find_text(self, target, **_kw):
                targets = (target,) if isinstance(target, str) else tuple(target)
                if any(t in ("活动中心", "背包") for t in targets):
                    return SimpleNamespace(text="背包", box=(1200, 40, 40, 24))
                return None

            def press_key(self, key, **_kw):
                events.append(("press_key", key))
                return True

        res = run_stamina_resupply_chain(
            IndoorAfterShopRuntime(),  # type: ignore[arg-type]
            return_to_coast=True,
            shop_runner=lambda _rt, _p: (
                events.append(("shop", None))
                or SimpleNamespace(succeeded=True, total_deals=20, counts={"meat": 10, "egg": 10}, stop_reason="")
            ),
            deploy_runner=lambda _rt, **_kw: (
                events.append(("deploy", None))
                or SimpleNamespace(succeeded=True, placed_from_backpack=True, appliance_matched="烹饪台", stop_reason="")
            ),
            cook_runner=lambda _rt, _v, **_kw: (
                events.append(("cook", None))
                or SimpleNamespace(succeeded=True, rounds=20, stop_reason="max_rounds")
            ),
            stow_runner=lambda _rt, **_kw: (
                events.append(("stow", None))
                or SimpleNamespace(succeeded=True, stowed=True)
            ),
            recover_runner=lambda _rt, **kw: (events.append(("recover", kw.get("for_fishing"))) or True),
            cooking_vision=object(),
        )
        self.assertTrue(res.succeeded)
        self.assertEqual(
            events,
            [
                ("shop", None),
                ("recover", False),
                ("deploy", None),
                ("cook", None),
                ("stow", None),
                ("press_key", ord("Z")),
                ("recover", True),
            ],
        )


if __name__ == "__main__":
    unittest.main()
