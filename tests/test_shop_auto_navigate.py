"""Offline unit tests for Glenn shop auto-navigation and tab underline fixes."""
from __future__ import annotations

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


class _FakeChoice:
    def __init__(self, text: str, box: tuple[int, int, int, int]):
        self.text = text
        self.box = box


class ShopAutoNavigateTests(unittest.TestCase):
    def test_classify_shop_dialogue_choice_blocks_sell_market_and_chat(self) -> None:
        self.assertEqual(_classify_shop_dialogue_choice("我想买东西"), "shop")
        self.assertEqual(_classify_shop_dialogue_choice("我想买点什么。"), "shop")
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

            def sleep(self, _sec: float):
                pass

            def press_key(self, key, **_kw):
                events.append(("key", key))
                if key == "interact" and step["n"] == 0:
                    step["n"] = 1
                return True

            def click_box(self, box, **_kw):
                events.append(("click", box))
                if box == (860, 360, 220, 42):
                    step["n"] = 2
                elif box == (860, 310, 220, 42):
                    step["n"] = 3
                return True

            def find_text(self, target, **_kw):
                targets = (target,) if isinstance(target, str) else tuple(target)
                if step["n"] == 3 and any("杂货小物" in str(t) for t in targets):
                    return SimpleNamespace(text="杂货小物", box=(450, 50, 110, 32))
                return None

        class FakeVision:
            def is_tab_underlined(self, _frame, _box):
                return step["n"] == 3

            def find_item_card(self, _frame, _key):
                return None

        class FakeDetector:
            def has_dialogue_bubble(self, _frame):
                return step["n"] in (1, 2)

            def read_choices(self, _rt, _frame):
                if step["n"] == 1:
                    return [
                        _FakeChoice("卖东西", (860, 310, 220, 42)),
                        _FakeChoice("找你有点事。", (860, 360, 220, 42)),
                    ]
                if step["n"] == 2:
                    return [
                        _FakeChoice("我想买点什么。", (860, 310, 220, 42)),
                        _FakeChoice("今日菜价", (860, 360, 220, 42)),
                    ]
                return []

        ok, _frame, reason = _open_shop_via_npc_dialogue(
            FakeRuntime(),  # type: ignore[arg-type]
            FakeVision(),  # type: ignore[arg-type]
            "格连",
            timeout_s=5.0,
            detector=FakeDetector(),
        )
        self.assertTrue(ok)
        self.assertEqual(reason, "")
        self.assertEqual(events[0], ("key", "interact"))
        self.assertIn(("click", (860, 360, 220, 42)), events)
        self.assertIn(("click", (860, 310, 220, 42)), events)

    def test_main_hud_planet_build_button_is_not_misclassified_as_wrong_shop_tab(self) -> None:
        dummy_frame = np.zeros((720, 1280, 3), dtype=np.uint8)

        class MainHudRuntime:
            def find_text(self, target, **_kw):
                targets = (target,) if isinstance(target, str) else tuple(target)
                for hud_label in ("活动中心", "络米足迹", "星球建设", "背包"):
                    if any(hud_label in str(t) for t in targets):
                        return SimpleNamespace(text=hud_label, box=(1060, 40, 80, 24))
                return None

        class EmptyVision:
            def find_item_card(self, _frame, _key):
                return None

        ok, _frame, reason = _ensure_grocery_tab_active(
            MainHudRuntime(),  # type: ignore[arg-type]
            EmptyVision(),  # type: ignore[arg-type]
            dummy_frame,
            allow_switch=True,
        )
        self.assertFalse(ok)
        self.assertEqual(reason, "shop_not_found")

    def test_is_tab_underlined_ignores_item_card_top_border_below_tab_bar(self) -> None:
        frame = np.full((720, 1280, 3), (60, 75, 70), dtype=np.uint8)
        frame[118:125, 610:732] = (210, 244, 250)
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


if __name__ == "__main__":
    unittest.main()
