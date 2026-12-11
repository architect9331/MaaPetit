"""Build the offline ingredient-icon library from a local Gameta data dump.

The runtime never reads the archive or the network: it only reads the PNGs this
script writes:

    resource/data/ingredient_icons/<hash>.png
    resource/data/ingredient_icons.json

Inputs (all overridable, nothing personal is baked in):

    --archive    the game data .7z that holds raw/assets/pp/<hash>.webp
    --db         the dump's db/json folder (item tables)
    --payloads   the dump's raw/payloads folder (per-quality art)
    --7zr        the 7-Zip executable used to pull files out of the archive
    --raw        a cache folder for the extracted .webp files
    --out        the worktree to write into (default: this repository)

Environment variables of the same name prefixed with MAAPETIT_GAMETA_ (e.g.
MAAPETIT_GAMETA_DB) are used when a flag is omitted.  Entries that had to be
cut out of screenshots by hand are merged from
``resource/data/ingredient_icons_manual.json`` and never overwritten.
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import subprocess
import sys

from PIL import Image

ARCHIVE_PREFIX = "raw/assets/pp/"
TABLES = ("crops", "fish", "shore-creatures", "flowers", "materials")
PAYLOAD_TABLES = TABLES
ICON_HEIGHT = 64


def env_path(name: str) -> pathlib.Path | None:
    value = (os.environ.get(f"MAAPETIT_GAMETA_{name}") or "").strip()
    return pathlib.Path(value) if value else None


def collect_tables(db_root: pathlib.Path) -> dict[str, dict]:
    """name -> entry (slug, icon hash, quality tag, table) from the item tables."""
    found: dict[str, dict] = {}
    for table in TABLES:
        for path in sorted((db_root / table).glob("*.json")):
            payload = json.loads(path.read_text(encoding="utf-8-sig"))
            data = payload.get("data") or {}
            name = str(data.get("name") or "").strip()
            icon = str(data.get("icon") or "")
            tag = str(data.get("tag") or "").strip()
            if name and "/pp/" in icon:
                found.setdefault(
                    name,
                    {
                        "slug": data.get("slug") or payload.get("slug") or "",
                        "icon": icon.rsplit("/", 1)[-1].removesuffix(".webp"),
                        "quality": tag,
                        "table": table,
                    },
                )
            for variant in data.get("variants") or []:
                vname = str(variant.get("name") or "").strip()
                vicon = str(variant.get("icon") or "")
                if vname and "/pp/" in vicon:
                    found.setdefault(
                        vname,
                        {
                            "slug": data.get("slug") or "",
                            "icon": vicon.rsplit("/", 1)[-1].removesuffix(".webp"),
                            "quality": str(variant.get("tag") or ""),
                            "table": table + "/variant",
                        },
                    )
    return found


def _text(array: list, index) -> str:
    if isinstance(index, int) and 0 <= index < len(array):
        value = array[index]
        return value if isinstance(value, str) else ""
    return index if isinstance(index, str) else ""


def collect_payloads(payload_root: pathlib.Path) -> dict[str, dict]:
    """name -> entry from the prerendered payloads, which list every quality variant."""
    found: dict[str, dict] = {}
    for table in PAYLOAD_TABLES:
        for path in sorted(payload_root.glob(f"**/zh-hans/{table}/**/_payload.json")):
            try:
                array = json.loads(path.read_text(encoding="utf-8-sig").lstrip("\ufeff"))
            except (OSError, ValueError):
                continue
            if not isinstance(array, list):
                continue
            for value in array:
                if not isinstance(value, dict):
                    continue
                name = _text(array, value.get("name"))
                icon = _text(array, value.get("icon"))
                if not name or not icon or "/pp/" not in icon:
                    continue
                found.setdefault(
                    name,
                    {
                        "slug": _text(array, value.get("slug")) or "",
                        "icon": icon.rsplit("/", 1)[-1].removesuffix(".webp"),
                        "quality": _text(array, value.get("tag")) or "",
                        "table": table + "/payload",
                    },
                )
    return found


def extract(archive: pathlib.Path, seven_zip: str, raw: pathlib.Path, hashes: list[str]) -> int:
    raw.mkdir(parents=True, exist_ok=True)
    missing = [digest for digest in hashes if not (raw / f"{digest}.webp").exists()]
    if not missing:
        return 0
    listing = raw / "files.txt"
    listing.write_text("".join(ARCHIVE_PREFIX + digest + ".webp\n" for digest in missing), encoding="utf-8")
    result = subprocess.run(
        [seven_zip, "e", str(archive), f"@{listing}", "-o" + str(raw), "-y", "-sccUTF-8"],
        capture_output=True,
    )
    if result.returncode not in (0, 1):  # 1 = some entries were missing
        raise SystemExit("7z failed: " + result.stdout.decode("utf-8", "replace")[-800:])
    return len(missing)


def convert(entry: dict, raw: pathlib.Path, out_dir: pathlib.Path) -> str:
    source = raw / f"{entry['icon']}.webp"
    target = out_dir / f"{entry['icon']}.png"
    if not source.is_file():
        return ""
    if not target.is_file():
        with Image.open(source) as image:
            image = image.convert("RGBA")
            width, height = image.size
            size = (max(1, round(width * ICON_HEIGHT / height)), ICON_HEIGHT)
            image.resize(size, Image.LANCZOS).save(target, optimize=True)
    return f"ingredient_icons/{target.name}"


def main() -> None:
    if not sys.stdout.isatty() and hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    repo = pathlib.Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--archive", type=pathlib.Path, default=env_path("ARCHIVE"))
    parser.add_argument("--db", type=pathlib.Path, default=env_path("DB"))
    parser.add_argument("--payloads", type=pathlib.Path, default=env_path("PAYLOADS"))
    parser.add_argument("--7zr", dest="seven_zip", default=env_path("7ZR") or shutil.which("7zr"))
    parser.add_argument("--raw", type=pathlib.Path, default=env_path("RAW"))
    parser.add_argument("--out", type=pathlib.Path, default=repo)
    args = parser.parse_args()

    missing = [name for name in ("archive", "db", "payloads", "seven_zip") if not getattr(args, name)]
    if missing:
        raise SystemExit(
            "missing input(s): "
            + ", ".join(missing)
            + "\npass --archive/--db/--payloads/--7zr (or the MAAPETIT_GAMETA_* variables)."
        )
    raw = args.raw or (args.out / "resource" / "data" / "ingredient_icons_raw")
    data_dir = args.out / "resource" / "data"
    icon_dir = data_dir / "ingredient_icons"
    icon_dir.mkdir(parents=True, exist_ok=True)

    items = collect_tables(args.db)
    for name, entry in collect_payloads(args.payloads).items():
        items[name] = entry
    manual = data_dir / "ingredient_icons_manual.json"
    if manual.is_file():
        for name, entry in json.loads(manual.read_text(encoding="utf-8-sig")).items():
            items[name] = entry

    hashes = sorted({entry["icon"] for entry in items.values() if "/" not in str(entry["icon"])})
    extracted = extract(args.archive, args.seven_zip, raw, hashes)
    kept: dict[str, dict] = {}
    for name, entry in sorted(items.items()):
        if str(entry.get("icon", "")).startswith("ingredient_icons/"):
            kept[name] = entry  # a hand-cut icon, already in place
            continue
        relative = convert(entry, raw, icon_dir)
        if relative:
            kept[name] = {
                "slug": entry.get("slug", ""),
                "quality": entry.get("quality", ""),
                "source": entry.get("table", ""),
                "icon": relative,
            }
    (data_dir / "ingredient_icons.json").write_text(json.dumps(kept, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"items {len(items)} icons {len(kept)} newly extracted {extracted} -> {icon_dir}")
    if len(kept) < len(items):
        print("missing files:", [name for name in items if name not in kept][:10])


if __name__ == "__main__":
    main()
