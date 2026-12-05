"""Offline regression tests for resident auto-pickup snowball & blacklist/whitelist filtering."""
from __future__ import annotations

import unittest

try:
    from tests._support import ensure_runtime_stubs
except ImportError:
    from _support import ensure_runtime_stubs

ensure_runtime_stubs()
from daily.exploration import (  # noqa: E402
    DEFAULT_PICKUP_BLACKLIST,
    PickupDetector,
    parse_pickup_keywords,
)


class TestPickupFilter(unittest.TestCase):
    def test_parse_pickup_keywords_delimiters_and_dedup(self) -> None:
        parsed = parse_pickup_keywords("拾取雪球, 采集木头、拾取雪球； 拔草  收获")
        self.assertEqual(parsed, ("拾取雪球", "采集木头", "拔草", "收获"))
        self.assertEqual(parse_pickup_keywords(""), ())
        self.assertEqual(parse_pickup_keywords(None), ())

    def test_default_blocks_snowball_and_npc_dialogue(self) -> None:
        detector = PickupDetector(blacklist=DEFAULT_PICKUP_BLACKLIST)
        self.assertTrue(detector.is_blacklisted("拾取雪球"))
        self.assertTrue(detector.is_blacklisted("拾取 · 雪球"))
        self.assertFalse(detector.is_whitelisted("拾取雪球"))
        self.assertFalse(detector.is_whitelisted("对话"))
        self.assertFalse(detector.is_whitelisted("交谈"))
        self.assertFalse(detector.is_whitelisted("查看"))

        self.assertTrue(detector.is_whitelisted("拾取"))
        self.assertTrue(detector.is_whitelisted("拾取贝壳"))
        self.assertTrue(detector.is_whitelisted("采集"))
        self.assertTrue(detector.is_whitelisted("收获番茄"))

    def test_blacklist_overrides_whitelist(self) -> None:
        detector = PickupDetector(
            blacklist="拾取雪球, 摸鱼",
            extra_whitelist="摸鱼, 敲钟",
        )
        self.assertTrue(detector.is_whitelisted("敲钟"))
        self.assertFalse(detector.is_whitelisted("摸鱼"))
        self.assertFalse(detector.is_whitelisted("拾取雪球"))


if __name__ == "__main__":
    unittest.main()
