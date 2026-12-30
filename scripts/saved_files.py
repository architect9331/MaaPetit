"""Keep what a release saves. Players have such files from then on, and every later version has to read them.

What is saved today stands in the cases that the languages share: ``stored`` by the host, ``found`` as the agent leaves it
(``tests/fixtures/records``, ``tests/fixtures/tasks``, and the stories of the inventory), and in ``tests/fixtures/saved/today``
what the client keeps by itself and the settings of the program. Their tests hold them to it. ``publish_release.py`` puts what
is new of that into ``tests/fixtures/saved/<release>``, where a test of each language goes on reading it. New is a part that no
release before had, or a word in it: a kind, or an id that we gave ourselves. Ids of the game, names and numbers are all alike.
A file of a release is never changed, and CI refuses that.

The folder ``renamed-dishes`` is of no release: files like theirs, with dishes that the game has renamed since they were
saved (``resource/data/cuisine_renamed.json``). Nor is ``odd-settings``: what can stand among the settings because somebody
edited the file, and what the program makes of it (``client/tests/settingsFile.test.ts``).

By hand: python scripts/saved_files.py v1.2.3
"""
from __future__ import annotations

import argparse
from collections.abc import Iterator
import json
from pathlib import Path
import re
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
SAVED = "tests/fixtures/saved"
TODAY = "today"
CASES = ("tests/fixtures/records", "tests/fixtures/tasks", "tests/fixtures/cooking")
ACCOUNT = re.compile(r"(?<=/)\d{9}(?=\.json$)")


def read(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def forms(saved: Any, place: str = "") -> set[str]:
    """Every part of what was saved, and every word that stands there."""
    if isinstance(saved, dict):
        parts = [(name if re.fullmatch(r"[a-zA-Z_]+", name) else "*", part) for name, part in saved.items()]
        return {f"{place}{{}}"}.union(*(forms(part, f"{place}.{name}") for name, part in parts))
    if isinstance(saved, list):
        return {f"{place}[]"}.union(*(forms(part, f"{place}[]") for part in saved))
    word = saved if isinstance(saved, str) and re.fullmatch(r"[a-z][a-z0-9_:-]*", saved) else type(saved).__name__
    return {f"{place}: {word}"}


def in_cases(case: Any) -> Iterator[tuple[str, Any]]:
    """The files that a case speaks of, each as path and content. A story of the inventory says only what stands of it in the backpack.

    What is ``left_out`` in a case stands for a later version, and is nothing that we save."""
    if isinstance(case, list):
        for part in case:
            yield from in_cases(part)
    elif isinstance(case, dict) and "left_out" not in case.get("answers", {}):
        for name, part in case.items():
            if name in ("stored", "found") and isinstance(part, list):
                yield part[0], part[1]
            elif name == "stored":
                yield "config/backpack/CN/500000001.json", {
                    "schema_version": 1, "sections": {"ingredients": part}, "updated_at": part.get("updated_at")}
            else:
                yield from in_cases(part)


def parts_of(place: str, saved: Any) -> dict[str, Any]:
    """What a file has that comes and goes by itself: all accounts are alike, and in the client's own files every key is one."""
    return {ACCOUNT.sub("*", place): saved} if place.startswith("config/") else {f"{place} {key}": value for key, value in saved.items()}


def keep(release: str, root: Path = ROOT) -> list[Path]:
    """Add what is saved today and no release has, and return the new files."""
    folder = root / SAVED
    known: dict[str, set[str]] = {}

    def news(place: str, saved: Any) -> dict[str, Any]:
        """The parts with a form that no release had, which is known from now on."""
        new = {}
        for part, content in parts_of(place, saved).items():
            before = known.setdefault(part, set())
            if found := forms(content) - before:
                before |= found
                new[part] = content
        return new

    for path in sorted(folder.glob("v*/**/*.json")):
        news(path.relative_to(folder).as_posix().split("/", 1)[1], read(path))
    added = []

    def write(place: str, text: str) -> None:
        path = folder / release / place
        while path.exists():
            path = path.with_name(ACCOUNT.sub(lambda uid: str(int(uid[0]) + 1), f"/{path.name}")[1:])
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text + "\n", encoding="utf-8", newline="\n")
        added.append(path)

    cases = [read(path) for kind in CASES for path in sorted((root / kind).glob("*.json"))]
    for place, saved in in_cases(cases):
        if news(place, saved):
            write(place, json.dumps(saved, ensure_ascii=False, indent=2))
    for path in sorted((folder / TODAY).glob("*.json")):
        if new := news(path.name, read(path)):
            rows = [f"  {json.dumps(part.split(' ', 1)[1])}: {json.dumps(content, ensure_ascii=False)}" for part, content in new.items()]
            write(path.name, "{\n" + ",\n".join(rows) + "\n}")
    return added


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("release", help="its tag, for example v1.2.3")
    for path in keep(parser.parse_args().release):
        print(path.relative_to(ROOT).as_posix())


if __name__ == "__main__":
    main()
