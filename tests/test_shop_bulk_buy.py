"""Offline unit tests for grocery shop bulk purchase (`agent/action/shop_bulk_buy.py`)."""
from __future__ import annotations

from pathlib import Path
import unittest

import cv2
import numpy as np

from maapetit.agent.action.shop_bulk_buy import (
    ITEM_ORDER,
    ShopBulkBuyVision,
    _parse_shop_params,
    run_shop_bulk_buy,
)
from maapetit.agent.cooking_vision import CookingVision

ROOT = Path(__file__).resolve().parents[1]


def _paste_bgra(canvas: np.ndarray, bgra: np.ndarray, cx: int, cy: int) -> None:
    h, w = bgra.shape[:2]
    x0 = cx - w // 2
    y0 = cy - h // 2
    alpha = bgra[:, :, 3:4].astype(np.float32) / 255.0
    fg = bgra[:, :, :3].astype(np.float32)
    dst = canvas[y0 : y0 + h, x0 : x0 + w].astype(np.float32)
    canvas[y0 : y0 + h, x0 : x0 + w] = np.clip(fg * alpha + dst * (1.0 - alpha), 0, 255).astype(np.uint8)


def _draw_shop_card(
    canvas: np.ndarray,
    fx: int,
    fy: int,
    *,
    fw: int = 150,
    fh: int = 46,
    bgra: np.ndarray | None = None,
    sold_out: bool = False,
) -> tuple[int, int]:
    """Draw a synthetic 720p grocery card with dark price footer."""
    card_top = fy - int(round(0.92 * fw))
    card_bg = (183, 202, 203)
    cv2.rectangle(canvas, (fx, card_top), (fx + fw, fy + fh), (218, 226, 226), -1)
    cv2.rectangle(canvas, (fx + 4, card_top + 4), (fx + fw - 4, fy), card_bg, -1)
    cv2.rectangle(canvas, (fx, fy), (fx + fw, fy + fh), (64, 67, 68), -1)
    icx = fx + fw // 2
    icy = fy - int(round(0.54 * fw))
    if bgra is not None:
        _paste_bgra(canvas, bgra, icx, icy)
    else:
        cv2.circle(canvas, (icx, icy), 26, (105, 160, 120), -1)
    if sold_out:
        patch = canvas[card_top + 4 : fy, fx + 4 : fx + fw - 4].astype(np.float32) * 0.72
        canvas[card_top + 4 : fy, fx + 4 : fx + fw - 4] = patch.astype(np.uint8)
    return (icx, (card_top + fy) // 2)


def _build_shop_grid(
    templates: dict[str, np.ndarray],
    *,
    sold_out_items: set[str] | None = None,
) -> np.ndarray:
    sold_out_items = sold_out_items or set()
    canvas = np.full((720, 1280, 3), (110, 128, 145), dtype=np.uint8)
    cols = (220, 386, 552, 718)
    rows = (290, 480)
    layout = {
        (0, 2): "meat",
        (0, 3): "egg",
        (1, 0): "milk",
    }
    for r_idx, fy in enumerate(rows):
        for c_idx, fx in enumerate(cols):
            key = layout.get((r_idx, c_idx))
            bgra = templates[key] if key else None
            _draw_shop_card(canvas, fx, fy, bgra=bgra, sold_out=(key in sold_out_items))
    return canvas


def _build_purchase_modal(item_bgra: np.ndarray | None, *, at_max: bool) -> np.ndarray:
    canvas = np.full((720, 1280, 3), 50, dtype=np.uint8)
    x0, y0, mw, mh = 290, 150, 700, 415
    cv2.rectangle(canvas, (x0, y0 - 40), (x0 + mw, y0), (62, 65, 67), -1)
    cv2.rectangle(canvas, (x0, y0), (x0 + mw, y0 + mh), (218, 235, 238), -1)

    # Preview circle
    preview_cx = x0 + int(round(0.20 * mw))
    preview_cy = y0 + int(round(0.45 * mh))
    cv2.circle(canvas, (preview_cx, preview_cy), 62, (175, 160, 122), -1)
    if item_bgra is not None:
        _paste_bgra(canvas, item_bgra, preview_cx, preview_cy)

    # Quantity slider bar
    bar_x0 = x0 + int(round(0.558 * mw))
    bar_x1 = x0 + int(round(0.832 * mw))
    bar_y = y0 + int(round(0.552 * mh))
    cv2.rectangle(canvas, (bar_x0, bar_y - 11), (bar_x1, bar_y + 11), (55, 58, 60), -1)
    fill_x1 = bar_x1 if at_max else bar_x0 + 26
    cv2.rectangle(canvas, (bar_x0, bar_y - 11), (fill_x1, bar_y + 11), (95, 208, 240), -1)

    # [+] button
    plus_cx = x0 + int(round(0.880 * mw))
    plus_color = (140, 140, 140) if at_max else (55, 58, 60)
    cv2.circle(canvas, (plus_cx, bar_y), 16, plus_color, -1)

    # Cancel and Buy buttons
    for rel_x in (0.313, 0.696):
        bx = x0 + int(round(rel_x * mw))
        by = y0 + int(round(0.902 * mh))
        cv2.rectangle(canvas, (bx - 110, by - 26), (bx + 110, by + 26), (48, 52, 56), -1)
    return canvas


def _build_reward_overlay(title_bgr: np.ndarray, cont_bgr: np.ndarray) -> np.ndarray:
    canvas = np.full((720, 1280, 3), 26, dtype=np.uint8)
    th, tw = title_bgr.shape[:2]
    ch, cw = cont_bgr.shape[:2]
    canvas[145 : 145 + th, 600 : 600 + tw] = title_bgr
    canvas[640 : 640 + ch, 589 : 589 + cw] = cont_bgr
    return canvas


class TestShopBulkBuy(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.vision = ShopBulkBuyVision()
        cls.cooking_vision = CookingVision()
        tpl_dir = ROOT / "resource" / "image" / "exploration"
        cls.item_templates = {
            k: cv2.imdecode(np.fromfile(str(tpl_dir / f"shop_{k}_icon.png"), np.uint8), cv2.IMREAD_UNCHANGED)
            for k in ITEM_ORDER
        }
        cls.title_bgr = cv2.imdecode(np.fromfile(str(tpl_dir / "cook_reward_title.png"), np.uint8), cv2.IMREAD_COLOR)
        cls.cont_bgr = cv2.imdecode(np.fromfile(str(tpl_dir / "cook_reward_continue.png"), np.uint8), cv2.IMREAD_COLOR)

    def test_templates_loaded_and_bgra(self) -> None:
        self.assertTrue(self.vision.ready)
        for key, tpl in self.item_templates.items():
            self.assertEqual(tpl.shape, (74, 74, 4), f"Unexpected template shape for {key}")

    def test_find_item_card_distinguishes_meat_egg_milk_and_sold_out(self) -> None:
        grid = _build_shop_grid(self.item_templates)
        for key in ITEM_ORDER:
            hit = self.vision.find_item_card(grid, key)
            self.assertIsNotNone(hit, f"Expected card hit for {key}")
            assert hit is not None
            self.assertFalse(hit.sold_out)
            self.assertGreaterEqual(hit.score, 0.90)

        # Non-target grid returns None
        empty_grid = _build_shop_grid(self.item_templates)
        empty_grid[:, 530:] = 90
        empty_grid[330:, :] = 90
        for key in ITEM_ORDER:
            self.assertIsNone(self.vision.find_item_card(empty_grid, key))

        # Sold-out card triggers sold_out flag
        sold_grid = _build_shop_grid(self.item_templates, sold_out_items={"milk"})
        milk_hit = self.vision.find_item_card(sold_grid, "milk")
        self.assertIsNotNone(milk_hit)
        assert milk_hit is not None
        self.assertTrue(milk_hit.sold_out)

    def test_purchase_modal_slider_and_item_guard(self) -> None:
        m_min = _build_purchase_modal(self.item_templates["meat"], at_max=False)
        m_max = _build_purchase_modal(self.item_templates["meat"], at_max=True)

        modal_min = self.vision.detect_purchase_modal(m_min)
        modal_max = self.vision.detect_purchase_modal(m_max)
        self.assertIsNotNone(modal_min)
        self.assertIsNotNone(modal_max)
        assert modal_min is not None and modal_max is not None

        self.assertFalse(self.vision.is_slider_at_max(m_min, modal_min))
        self.assertTrue(self.vision.is_slider_at_max(m_max, modal_max))

        self.assertTrue(self.vision.verify_modal_item(m_min, modal_min, "meat"))
        self.assertFalse(self.vision.verify_modal_item(m_min, modal_min, "egg"))
        self.assertFalse(self.vision.verify_modal_item(m_min, modal_min, "milk"))

        reward = _build_reward_overlay(self.title_bgr, self.cont_bgr)
        self.assertTrue(self.vision.is_reward_overlay(reward, cooking_vision=self.cooking_vision))
        self.assertFalse(self.vision.is_reward_overlay(m_min, cooking_vision=self.cooking_vision))

    def test_parse_shop_params(self) -> None:
        self.assertEqual(
            _parse_shop_params(
                {
                    "from_ui": True,
                    "items": {"meat": False, "egg": True, "milk": False},
                    "use_custom_loops": True,
                    "custom_loops": "20",
                }
            ),
            (["egg"], 20),
        )
        self.assertEqual(
            _parse_shop_params(
                {
                    "from_ui": True,
                    "items": {"meat": True, "egg": True, "milk": True},
                    "loops": 10,
                    "use_custom_loops": False,
                }
            ),
            (["meat", "egg", "milk"], 10),
        )
        self.assertEqual(
            _parse_shop_params({"from_ui": True, "items": {"meat": False, "egg": False, "milk": False}}),
            ([], 10),
        )

    def test_run_shop_bulk_buy_loop_and_misbuy_protection(self) -> None:
        grid = _build_shop_grid(self.item_templates)
        reward = _build_reward_overlay(self.title_bgr, self.cont_bgr)
        modals = {
            (k, mx): _build_purchase_modal(self.item_templates[k], at_max=mx)
            for k in ITEM_ORDER
            for mx in (False, True)
        }

        class _FakeRuntime:
            def __init__(self, *, override_item: str | None = None) -> None:
                self.stopped = False
                self.state = "grid"
                self.modal_item = "meat"
                self.override_item = override_item
                self.buy_clicks = 0
                self.cancel_clicks = 0
                self.swipes = 0
                self.logs: list[str] = []

            def capture(self) -> np.ndarray:
                if self.state == "grid":
                    return grid
                if self.state == "modal_min":
                    return modals[(self.modal_item, False)]
                if self.state == "modal_max":
                    return modals[(self.modal_item, True)]
                return reward

            def click(self, x: int, y: int, *, post_delay: float = 0.0) -> bool:
                del post_delay
                if self.state == "grid":
                    for k in ITEM_ORDER:
                        m = TestShopBulkBuy.vision.find_item_card(grid, k)
                        if m and abs(x - m.center_xy[0]) <= 80 and abs(y - m.center_xy[1]) <= 80:
                            self.modal_item = self.override_item or k
                            self.state = "modal_min"
                            return True
                elif self.state in ("modal_min", "modal_max"):
                    modal = TestShopBulkBuy.vision.detect_purchase_modal(self.capture())
                    if modal:
                        if abs(x - modal.buy_xy[0]) <= 120 and abs(y - modal.buy_xy[1]) <= 50:
                            self.buy_clicks += 1
                            self.state = "reward"
                            return True
                        if abs(x - modal.cancel_xy[0]) <= 120 and abs(y - modal.cancel_xy[1]) <= 50:
                            self.cancel_clicks += 1
                            self.state = "grid"
                            return True
                elif self.state == "reward":
                    self.state = "grid"
                    return True
                return True

            def swipe(self, x1: int, y1: int, x2: int, y2: int, **_kwargs) -> bool:
                del x1, y1, x2, y2
                self.swipes += 1
                if self.state == "modal_min":
                    self.state = "modal_max"
                return True

            def scroll(self, *_args, **_kwargs) -> bool:
                return True

            def find_text(self, *_args, **_kwargs):
                return None

            def click_box(self, *_args, **_kwargs) -> bool:
                return True

            def sleep(self, _secs: float) -> None:
                pass

            def log(self, text: str, *, detail: bool = False) -> None:
                del detail
                self.logs.append(text)

        rt_ok = _FakeRuntime()
        res_ok = run_shop_bulk_buy(
            rt_ok,
            {"from_ui": True, "items": {"meat": True, "egg": True, "milk": True}, "loops": 2},
            vision=self.vision,
            cooking_vision=self.cooking_vision,
        )
        self.assertTrue(res_ok.succeeded)
        self.assertEqual(res_ok.total_deals, 6)
        self.assertEqual(rt_ok.buy_clicks, 6)
        self.assertEqual(rt_ok.swipes, 6)
        self.assertEqual(rt_ok.cancel_clicks, 0)

        # Anti-misbuy protection: mismatched modal must be canceled with 0 buys.
        rt_guard = _FakeRuntime(override_item="meat")
        res_guard = run_shop_bulk_buy(
            rt_guard,
            {"from_ui": True, "items": {"meat": False, "egg": True, "milk": False}, "loops": 3},
            vision=self.vision,
            cooking_vision=self.cooking_vision,
        )
        self.assertTrue(res_guard.succeeded)
        self.assertEqual(rt_guard.buy_clicks, 0)
        self.assertEqual(rt_guard.cancel_clicks, 1)


if __name__ == "__main__":
    unittest.main()
