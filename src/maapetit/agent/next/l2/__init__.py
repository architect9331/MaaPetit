"""L2 combinations: detections within one observation and closed-loop actions.

``Observation`` is re-exported as the opaque handle L3 passes back to L2 detections.
"""

from maapetit.agent.next.l1 import Observation

from .cooking_catalog import CATALOG_TABS, PENDING, CatalogCard, CatalogPage, CookingCatalogVision
from .cooking_inventory import (
    Cell,
    CookingInventoryVision,
    DetectionFailed,
    PageCells,
    RankMatcher,
)
from .cooking_free import FreeCookingVision, ResultPage, TraySlot
from .cooking_picker import IngredientPicker
from .cooking_stove import CookingStoveVision, Quantity

__all__ = [
    "CATALOG_TABS", "PENDING", "CatalogCard", "CatalogPage", "Cell", "CookingCatalogVision",
    "CookingInventoryVision", "CookingStoveVision", "DetectionFailed", "FreeCookingVision", "IngredientPicker", "Observation",
    "PageCells", "Quantity", "RankMatcher", "ResultPage", "TraySlot",
]
