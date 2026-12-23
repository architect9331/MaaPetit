"""Read-only pictures the components match against, loaded once per agent process.

Each loader reads its file on the first call and hands every later call, from any task, the same
object. Its arrays are read-only (``flags.writeable = False``), so no component can change what
another one sees. Everything that changes during a run (the adapter, observations, readings,
counters, templates scaled to one window) still belongs to the components built for one callback.

The wiring entries call these and pass the result to the components they build; no component
opens a resource file of its own.

- ``ingredient_pictures()``: ``cuisine_ingredient_icons.npz`` as an ``IngredientAtlas`` plus the
  RGBA icons by name (ingredient list, ``RankMatcher``, slot picker).
- ``dish_icons()``: ``cuisine_dish_icons.npz`` by dish name (recipe cards, ``DishAtlas``).
- ``living_items()``: ``living_items.json``, all furniture and clothing, with their icons from the
  optional icon pack or from what the client downloaded (backpack, ``ItemMatcher``).
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from functools import cache, lru_cache
import json
from pathlib import Path
from types import MappingProxyType
from zipfile import BadZipFile

import cv2
import numpy as np

from maapetit.agent.img_types import Frame
from maapetit.agent.runtime_paths import data_directory
from maapetit.paths import app_root

from .cooking_ingredients import IngredientAtlas

INGREDIENT_ATLAS = app_root() / "resource" / "data" / "cuisine_ingredient_icons.npz"
DISH_ATLAS = app_root() / "resource" / "data" / "cuisine_dish_icons.npz"
LIVING_LIST = app_root() / "resource" / "data" / "living_items.json"
LIVING_ALIKE = app_root() / "resource" / "data" / "living_alike.json"
# The BWIKI has these icons under another name than the handbook has the item.
ICON_NAMES = {"三角眉": "三角簇眉"}
COMPLETE = 0.98  # of the icons: a few items have none anywhere
LIVING_SECTIONS = ("furniture", "clothing")  # as numbered in the pack


def _downloaded(*parts: str) -> Path:
    """Where the client keeps what it downloads. It can lie outside the program's folder, so it is
    looked up when it is needed."""
    return data_directory(app_root()).joinpath("cache", *parts)


def living_pack() -> Path:
    """The optional icon pack, once the user has installed it."""
    return _downloaded("resource-packs", "living-icons.npz")


def client_icons() -> Path:
    """The single icons the client downloaded."""
    return _downloaded("aggregator", "icons")


def _read_only(array: Frame) -> Frame:
    array.flags.writeable = False
    return array


@dataclass(frozen=True, eq=False)
class IngredientPictures:
    """The ingredient atlas, shared by every task of the process. Nothing in it changes."""

    atlas: IngredientAtlas  # names an icon (``identify``), its arrays read-only
    names: tuple[str, ...]
    icons: Frame  # RGBA, one per name, read-only
    by_name: Mapping[str, Frame]  # name -> its row of ``icons``


def _crop_qualities(prices: Path) -> dict[str, int]:
    """Quality rank of every crop by name; empty when there is no price table beside the atlas."""
    if not prices.is_file():
        return {}
    return {item["name"]: item["quality"] for item in json.loads(prices.read_bytes())["items"]
            if item["category"] == "crop"}


@cache
def _ingredient_pictures(path: Path) -> IngredientPictures:
    with np.load(path, allow_pickle=False) as data:
        names = tuple(str(name) for name in data["names"])
        icons = _read_only(np.asarray(data["icons"]))
    atlas = IngredientAtlas(names, icons, _crop_qualities(path.with_name("material_prices.json")))
    for template in atlas.templates:
        _read_only(template)
    for background in atlas.backgrounds.values():
        _read_only(background)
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


@dataclass(frozen=True, eq=False)
class LivingItems:
    """All furniture, or all clothing, of the game in the backpack's default order: best quality
    first, then by the game's id, walls and floors last. Nothing in it changes."""

    names: tuple[str, ...]  # as the handbook has them
    quality: Frame  # 1 to 5, one per name
    # Where the icon of each is: the picture itself from the pack, a file the client downloaded, or
    # nowhere on this computer.
    pictures: tuple[bytes | Path | None, ...]
    complete: bool = True  # whether (nearly) all icons are here, from the pack or one by one
    # Items of one quality whose icons are nearly the same: place -> the others' places, and how
    # alike the icons are (as ``item_matching.likeness`` measures it).
    alike: Mapping[int, tuple[tuple[int, float], ...]] = field(default_factory=dict)

    def icons(self) -> Iterator[Frame | None]:
        """The RGBA icon of every item, unpacked while the caller goes through them."""
        for picture in self.pictures:
            yield _icon(picture)


def _icon(picture: bytes | Path | None) -> Frame | None:
    """An RGBA icon; None when there is none, or none that can be read."""
    try:
        data = picture.read_bytes() if isinstance(picture, Path) else picture
    except OSError:
        return None
    icon = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_UNCHANGED) if data else None
    return icon if icon is not None and icon.ndim == 3 and icon.shape[2] == 4 else None


@cache
def _living_list(path: Path) -> Mapping[str, tuple[tuple[str, ...], Frame]]:
    listed = json.loads(path.read_bytes())
    return MappingProxyType({key: (tuple(name for name, _ in listed[key]),
                                   _read_only(np.array([quality for _, quality in listed[key]], np.uint8)))
                             for key in LIVING_SECTIONS})


@cache
def _living_alike(path: Path, listed: Path) -> Mapping[str, Mapping[int, tuple[tuple[int, float], ...]]]:
    pairs, sections = json.loads(path.read_bytes()), _living_list(listed)
    result = {}
    for key in LIVING_SECTIONS:
        places = {name: place for place, name in enumerate(sections[key][0])}
        alike: dict[int, list[tuple[int, float]]] = {}
        for one, other, percent in pairs[key]:
            if one in places and other in places:
                alike.setdefault(places[one], []).append((places[other], percent / 100))
                alike.setdefault(places[other], []).append((places[one], percent / 100))
        result[key] = MappingProxyType({place: tuple(others) for place, others in alike.items()})
    return MappingProxyType(result)


@lru_cache(maxsize=2)  # a pack installed anew takes the place of the one before
def _living_pack(path: Path, _changed: int) -> Mapping[tuple[str, str], bytes]:
    with np.load(path, allow_pickle=False) as data:
        sections, names = data["section"].tolist(), data["names"].tolist()
        ends, pictures = data["ends"].tolist(), data["pictures"].tobytes()
    if not len(sections) == len(names) == len(ends) or [0, *ends] != sorted([0, *ends]) or ends[-1:] != [len(pictures)]:
        raise ValueError(f"{path.name} is not an icon pack")
    return MappingProxyType({(LIVING_SECTIONS[section], name): pictures[start:end]
                             for section, name, start, end in zip(sections, names, [0, *ends], ends)})


def living_items(listed: Path = LIVING_LIST, pack: Path | None = None, icons: Path | None = None,
                 alike: Path = LIVING_ALIKE) -> Mapping[str, LivingItems]:
    """``furniture`` and ``clothing``. The list comes with the program, the icons do not: they are in
    ``pack`` (``living_pack``) when the user has installed it (read again when the file changed), and
    what it lacks may be among the single icons the client downloaded into ``icons``
    (``client_icons``) for its own pages."""
    pack, icons = pack or living_pack(), icons or client_icons()
    try:
        packed = _living_pack(pack.resolve(), pack.stat().st_mtime_ns)
    except (OSError, ValueError, KeyError, IndexError, BadZipFile):  # not installed, or not usable
        packed = None
    listed = Path(listed).resolve()
    look_alikes = _living_alike(Path(alike).resolve(), listed)
    single = {path.stem: path for path in icons.glob("*.png")} if icons.is_dir() else {}
    found = {}
    for key, (names, quality) in _living_list(listed).items():
        pictures = tuple((packed or {}).get((key, name)) or single.get(ICON_NAMES.get(name, name)) for name in names)
        complete = sum(picture is not None for picture in pictures) >= COMPLETE * len(names)
        found[key] = LivingItems(names, quality, pictures, complete, look_alikes[key])
    return MappingProxyType(found)
