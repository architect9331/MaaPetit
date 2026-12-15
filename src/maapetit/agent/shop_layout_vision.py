"""格连商店界面的布局定义（1280×720 参考坐标）。

顶部标题通过 ``shop_title_vision`` 的 OCR 文字定位后再点击，因此这里只保留
标题名称；卡片内容会变化，但 3 行 × 4 列的相对位置固定，仍使用实测坐标
逐张移动鼠标并触发详情浮层，不再额外做画面布局检测。
"""
from __future__ import annotations

from dataclasses import dataclass

# 格连商店标签页标题（自左向右）；实际点击坐标由 OCR 实时识别结果决定。
SHOP_TAB_TITLES: tuple[str, ...] = ("备忘所需", "杂货小物", "缤纷园艺", "星球建设")


@dataclass(frozen=True)
class CardSlot:
    """商品网格中单张卡片的固定位置。"""

    # row/col 从 0 开始：row 0 为最上方一行，col 0 为最左侧一列。
    row: int
    col: int
    # (x, y, w, h)，均以 1280×720 画面为参考坐标系。
    box: tuple[int, int, int, int]

    @property
    def center(self) -> tuple[int, int]:
        """返回卡片中心点；扫描时会移动鼠标到这里触发悬停识别。"""
        x, y, w, h = self.box
        return (x + w // 2, y + h // 2)


@dataclass(frozen=True)
class ShopLayout:
    """标题名称列表与卡片固定槽位。"""

    titles: tuple[str, ...]
    cards: tuple[CardSlot, ...]

    def card(self, row: int, col: int) -> CardSlot | None:
        """按行列坐标查找卡片槽位；不存在时返回 None。"""
        for slot in self.cards:
            if slot.row == row and slot.col == col:
                return slot
        return None


# 实测自格连商店界面（1280×720 参考坐标）的固定卡片布局。
# 标题坐标不再固定保存：每次扫描前由 OCR 识别标题文字并返回实际中心点。
FIXED_SHOP_LAYOUT = ShopLayout(
    titles=SHOP_TAB_TITLES,
    cards=(
        # 第一行（row 0），4 列卡片。
        CardSlot(0, 0, (592, 138, 151, 174)),
        CardSlot(0, 1, (752, 138, 150, 174)),
        CardSlot(0, 2, (912, 138, 150, 174)),
        CardSlot(0, 3, (1071, 138, 150, 174)),
        # 第二行（row 1），整体向下移动到 y≈322。
        CardSlot(1, 0, (592, 322, 151, 175)),
        CardSlot(1, 1, (752, 322, 150, 175)),
        CardSlot(1, 2, (912, 322, 150, 175)),
        CardSlot(1, 3, (1071, 322, 150, 175)),
        # 第三行（row 2），整体向下移动到 y≈506。
        CardSlot(2, 0, (592, 506, 151, 175)),
        CardSlot(2, 1, (752, 506, 150, 175)),
        CardSlot(2, 2, (912, 506, 150, 175)),
        CardSlot(2, 3, (1071, 506, 150, 175)),
    ),
)
