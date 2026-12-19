"""Shared assembly of the cooking components over one L1 adapter.

The task modules (``cooking_inventory_scan``, ``cooking_recipe_scan``)
call these per callback. Every component built for one callback shares the adapter passed
in, so an input sent through any of them makes the others' observations stale.
"""

from __future__ import annotations

from pathlib import Path

from maapetit.agent.next.l1 import BasicOps
from maapetit.agent.next.l2 import CookingInventoryVision
from maapetit.agent.next.l2.cooking_catalog import CookingCatalogVision, DishAtlas
from maapetit.agent.next.l3 import CookingMacros, RecipeCatalogMacros
from maapetit.agent.recipe_vision import IngredientAtlas
from maapetit.paths import app_root

ATLAS = app_root() / "resource" / "data" / "cuisine_ingredient_icons.npz"


def inventory_vision(ops: BasicOps, atlas_path: Path = ATLAS) -> CookingInventoryVision:
    return CookingInventoryVision(ops, IngredientAtlas(atlas_path), icons_path=atlas_path)


def inventory_macros(ops: BasicOps, atlas_path: Path = ATLAS) -> CookingMacros:
    """The free-cooking ingredient list (inventory scan)."""
    return CookingMacros(inventory_vision(ops, atlas_path))


def catalog_macros(ops: BasicOps, atlas_path: Path = ATLAS) -> RecipeCatalogMacros:
    """The recipe list, with the free-cooking list beside it (recipe scan)."""
    return RecipeCatalogMacros(CookingCatalogVision(ops, DishAtlas.load()), inventory_vision(ops, atlas_path))

