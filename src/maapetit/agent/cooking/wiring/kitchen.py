"""Shared assembly of the cooking components over one L1 adapter.

The task modules (``inventory_scan``, ``recipe_scan``, ``auto_cook``)
call these per callback. Every component built for one callback shares the adapter passed
in, so an input sent through any of them makes the others' observations stale. The read-only
pictures come from ``cooking.l2.resources``, loaded once per process and shared by every
callback; what changes during a run is built anew for each.
"""

from __future__ import annotations

from pathlib import Path

from maapetit.agent.cooking.l2.catalog import CookingCatalogVision, DishAtlas
from maapetit.agent.cooking.l2.free import FreeCookingVision
from maapetit.agent.cooking.l2.inventory import CookingInventoryVision
from maapetit.agent.cooking.l2.picker import IngredientPicker
from maapetit.agent.cooking.l2.resources import INGREDIENT_ATLAS, ingredient_pictures
from maapetit.agent.cooking.l2.stove import CookingStoveVision
from maapetit.agent.cooking.l3.catalog import RecipeCatalogMacros
from maapetit.agent.cooking.l3.free import FreeCookMacros
from maapetit.agent.cooking.l3.inventory import CookingMacros
from maapetit.agent.cooking.l3.slots import SlotMacros
from maapetit.agent.cooking.l3.stove import StoveMacros
from maapetit.agent.next.l1 import BasicOps

ATLAS = INGREDIENT_ATLAS


def inventory_vision(ops: BasicOps, atlas_path: Path = ATLAS) -> CookingInventoryVision:
    return CookingInventoryVision(ops, ingredient_pictures(atlas_path))


def inventory_macros(ops: BasicOps, atlas_path: Path = ATLAS) -> CookingMacros:
    """The free-cooking ingredient list (inventory scan)."""
    return CookingMacros(inventory_vision(ops, atlas_path))


def catalog_macros(ops: BasicOps, atlas_path: Path = ATLAS) -> RecipeCatalogMacros:
    """The recipe list, with the free-cooking list beside it (recipe scan, auto cook)."""
    return RecipeCatalogMacros(CookingCatalogVision(ops, DishAtlas.load()), inventory_vision(ops, atlas_path))


class Kitchen:
    """What auto cook works with, over one adapter. The cooking screen is built at once; the
    recipe list, the slot picker (with the ingredient pictures) and free cooking are built the
    first time they are needed, so cooking the selected dish loads none of them. One stove
    vision serves the cooking screen, the slot macros and free cooking; one dish atlas the recipe
    list and free cooking (which tells a dish by its picture on 获得物品)."""

    def __init__(self, ops: BasicOps, atlas_path: Path = ATLAS):
        self._ops = ops
        self._atlas_path = atlas_path
        self._vision = CookingStoveVision(ops)
        self._inventory: CookingInventoryVision | None = None
        self._picker: list[IngredientPicker | None] = []  # empty until built; None without pictures
        self._catalog: RecipeCatalogMacros | None = None
        self._free: FreeCookMacros | None = None
        self._dishes: list[DishAtlas | None] = []  # empty until loaded; None when it cannot be read
        self.stove = StoveMacros(self._vision, slots=self._slot_macros)

    def _inventory_vision(self) -> CookingInventoryVision:
        if self._inventory is None:
            self._inventory = inventory_vision(self._ops, self._atlas_path)
        return self._inventory

    def _dish_atlas(self) -> DishAtlas | None:
        if not self._dishes:
            self._dishes.append(DishAtlas.load())
        return self._dishes[0]

    def _slot_picker(self) -> IngredientPicker | None:
        # The slot picker needs the ingredient pictures; without them chosen ingredients are refused.
        if not self._picker:
            pictures = ingredient_pictures(self._atlas_path) if self._atlas_path.exists() else None
            self._picker.append(IngredientPicker(self._ops, self._inventory_vision(), pictures)
                                if pictures is not None else None)
        return self._picker[0]

    def _slot_macros(self) -> SlotMacros | None:
        picker = self._slot_picker()
        return SlotMacros(self._vision, picker) if picker is not None else None

    @property
    def catalog(self) -> RecipeCatalogMacros:
        if self._catalog is None:
            self._catalog = RecipeCatalogMacros(CookingCatalogVision(self._ops, self._dish_atlas()),
                                                self._inventory_vision())
        return self._catalog

    @property
    def free(self) -> FreeCookMacros:
        if self._free is None:
            self._free = FreeCookMacros(FreeCookingVision(self._ops, self._inventory_vision(), self._vision,
                                                          self._slot_picker(), self._dish_atlas()))
        return self._free


def kitchen(ops: BasicOps, atlas_path: Path = ATLAS) -> Kitchen:
    return Kitchen(ops, atlas_path)
