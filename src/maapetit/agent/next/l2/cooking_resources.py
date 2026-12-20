"""Read-only pictures the cooking components match against, loaded once per agent process.

Each loader reads its file on the first call and hands every later call, from any task, the same
object. Its arrays are read-only (``flags.writeable = False``), so no component can change what
another one sees. Everything that changes during a run (the adapter, observations, readings,
counters, templates scaled to one window) still belongs to the components built for one callback.

The wiring entries call these and pass the result to the components they build; no component
opens a resource file of its own.

- ``ingredient_pictures()``: ``cuisine_ingredient_icons.npz`` as the stable edition's
  ``IngredientAtlas`` plus the RGBA icons by name (ingredient list, ``RankMatcher``, slot picker).
  The stable ``IngredientAtlas`` opens the file itself, so this one load opens it twice.
- ``dish_icons()``: ``cuisine_dish_icons.npz`` by dish name (recipe cards, ``DishAtlas``).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from types import MappingProxyType

import numpy as np

from maapetit.agent.img_types import Frame
from maapetit.agent.recipe_vision import IngredientAtlas
from maapetit.paths import app_root

INGREDIENT_ATLAS = app_root() / "resource" / "data" / "cuisine_ingredient_icons.npz"
DISH_ATLAS = app_root() / "resource" / "data" / "cuisine_dish_icons.npz"


def _read_only(array: Frame) -> Frame:
    array.flags.writeable = False
    return array


@dataclass(frozen=True, eq=False)
class IngredientPictures:
    """The ingredient atlas, shared by every task of the process. Nothing in it changes."""

    atlas: IngredientAtlas  # the stable edition's matcher (``identify``), its arrays read-only
    names: tuple[str, ...]
    icons: Frame  # RGBA, one per name, read-only
    by_name: Mapping[str, Frame]  # name -> its row of ``icons``


@cache
def _ingredient_pictures(path: Path) -> IngredientPictures:
    atlas = IngredientAtlas(path)
    for template in atlas.templates:
        _read_only(template)
    for background in atlas.backgrounds.values():
        _read_only(background)
    with np.load(path, allow_pickle=False) as data:
        names = tuple(str(name) for name in data["names"])
        icons = _read_only(np.asarray(data["icons"]))
    return IngredientPictures(atlas, names, icons, MappingProxyType(dict(zip(names, icons))))


@cache
def _dish_icons(path: Path) -> Mapping[str, Frame]:
    with np.load(path, allow_pickle=False) as data:
        icons = _read_only(np.asarray(data["icons"]))
        return MappingProxyType({str(name): icon for name, icon in zip(data["names"], icons)})


def ingredient_pictures(path: Path = INGREDIENT_ATLAS) -> IngredientPictures:
    """The ingredient atlas at ``path``, read on the first call of the process."""
    return _ingredient_pictures(Path(path).resolve())


def dish_icons(path: Path = DISH_ATLAS) -> Mapping[str, Frame]:
    """Dish name -> RGBA picture from the dish atlas at ``path``, read on the first call of the
    process. A file that cannot be read raises (``OSError``, ``ValueError``, ``KeyError``) and is
    tried again on the next call."""
    return _dish_icons(Path(path).resolve())
