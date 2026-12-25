"""Macros.

``INVENTORY_TABS``, ``RANK_COLOURS`` and ``recipe_key`` are L2's, handed on for L4, which only sees this layer.
"""

from maapetit.agent.cooking.l2.cards import recipe_key
from maapetit.agent.cooking.l2.ingredients import INVENTORY_TABS
from maapetit.agent.cooking.l2.inventory import RANK_COLOURS

__all__ = ["INVENTORY_TABS", "RANK_COLOURS", "recipe_key"]
