"""Tests for the fixed Glenn Shop layout definition (1280x720 reference coords).

Title text is located dynamically by OCR, so the layout only stores title names.
Card slots remain fixed; these tests check the title list, the 3x4 card grid, and
the calculated card centers without requiring any image.
"""
from __future__ import annotations

import unittest

from maapetit.agent.shop_layout_vision import FIXED_SHOP_LAYOUT, SHOP_TAB_TITLES


class FixedShopLayoutTests(unittest.TestCase):
    """Tests the title names and fixed card slots used by shop_probe."""

    def test_fixed_layout_titles_and_card_centers(self):
        """Fixed layout exposes the four title names and a valid 3x4 card grid."""
        self.assertEqual(FIXED_SHOP_LAYOUT.titles, SHOP_TAB_TITLES)
        self.assertEqual(
            FIXED_SHOP_LAYOUT.titles,
            ("备忘所需", "杂货小物", "缤纷园艺", "星球建设"),
        )
        self.assertEqual(len(FIXED_SHOP_LAYOUT.titles), 4)
        self.assertEqual(len(FIXED_SHOP_LAYOUT.cards), 12)
        expected_card_cols = (667, 827, 987, 1146)
        expected_card_rows = (225, 409, 593)
        for card in FIXED_SHOP_LAYOUT.cards:
            self.assertEqual(card.center[0], expected_card_cols[card.col])
            self.assertEqual(card.center[1], expected_card_rows[card.row])
        self.assertIsNotNone(FIXED_SHOP_LAYOUT.card(2, 3))


if __name__ == "__main__":
    unittest.main()
