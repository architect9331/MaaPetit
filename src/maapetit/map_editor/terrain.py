"""Design rules in grid coordinates. A cell is [level, surface, zone, protected]."""
from __future__ import annotations

TOOLS = ("raise", "lower", "water", "fill", "road", "unroad", "flatten", "zone",
         "protect", "unlock", "reset")
DEFAULT = [0, "land", "", False]
ZONES = ("", "home", "park", "farm", "reserve")


def integer(value, lo, hi):
    if type(value) is not int or not lo <= value <= hi:
        raise ValueError("invalid_number")
    return value


def index(doc, x, y):
    return integer(y, 0, doc["height"]-1)*doc["width"] + integer(x, 0, doc["width"]-1)


def rectangle(doc, rect):
    if not isinstance(rect, list) or len(rect) != 4:
        raise ValueError("invalid_region")
    x, y, u, v = rect
    index(doc, x, y)
    index(doc, u, v)
    return [min(x, u), min(y, v), max(x, u), max(y, v)]


def expand(doc, op):
    if "rect" in op:
        x, y, u, v = rectangle(doc, op["rect"])
        return [r*doc["width"]+c for r in range(y, v+1) for c in range(x, u+1)]
    cells = op.get("cells")
    if not isinstance(cells, list) or not cells or len(cells) > doc["width"]*doc["height"]:
        raise ValueError("invalid_cells")
    return list(dict.fromkeys(integer(i, 0, doc["width"]*doc["height"]-1) for i in cells))


def ground(doc, i):
    return doc.get("observed", {}).get(str(i), DEFAULT)


def cell(doc, i):
    return doc["cells"].get(str(i), ground(doc, i))


def paint(doc, ops, *, ai=False):
    if not isinstance(ops, list) or not 1 <= len(ops) <= 512:
        raise ValueError("invalid_operations")
    work = {**doc, "cells": doc["cells"].copy()}
    w = doc["width"]
    x, y, u, v = doc["region"]
    budget = 524288
    for op in ops:
        if not isinstance(op, dict) or op.get("tool") not in TOOLS:
            raise ValueError("invalid_tool")
        tool = op["tool"]
        if ai and tool in ("unlock", "protect"):
            raise ValueError("protected")
        ids = expand(doc, op)
        budget -= len(ids)
        if budget < 0:
            raise ValueError("too_large")
        start = cell(work, ids[0])[0]
        target = integer(op.get("level", 0), 0, 9)
        zone = op.get("zone", "")
        if zone not in ZONES:
            raise ValueError("invalid_zone")
        for i in ids:
            if not (x <= i%w <= u and y <= i//w <= v):
                raise ValueError("outside_selection")
            level, surface, area, locked = cell(work, i)
            if locked and tool != "unlock":
                raise ValueError("protected")
            if tool == "reset":
                work["cells"].pop(str(i), None)
                continue
            if tool in ("protect", "unlock"):
                locked = tool == "protect"
            elif tool == "zone":
                area = zone
            elif tool == "flatten":
                level, surface = target, "land"
            elif tool == "raise" and level == start:
                if surface == "water":
                    surface = "land"
                else:
                    level = min(9, level+1)
            elif tool == "lower" and level == start and surface != "water":
                level = max(0, level-1)
            elif tool == "water" and level == start and surface != "road":
                surface = "water"
            elif tool == "fill" and surface == "water" and level == start:
                surface = "land"
            elif tool == "road" and surface != "water":
                surface = "road"
            elif tool == "unroad" and surface == "road":
                surface = "land"
            value = [level, surface, area, locked]
            if value == ground(doc, i):
                work["cells"].pop(str(i), None)
            else:
                work["cells"][str(i)] = value
    return {k: [doc["cells"].get(k), work["cells"].get(k)]
            for k in doc["cells"].keys() | work["cells"].keys()
            if doc["cells"].get(k) != work["cells"].get(k)}


def inspect_design(doc):
    """Check final geometry. Warnings keep observations distinct from model assumptions."""
    w, h = doc["width"], doc["height"]
    errors, warnings, steps = {}, {}, []
    checked = set()
    x0, y0, x1, y1 = doc["region"]
    changes = 0
    for key, (level, surface, _, locked) in doc["cells"].items():
        i = int(key)
        x, y = i%w, i//w
        original = ground(doc, i)
        if [level, surface] == original[:2]:
            continue
        changes += 1
        if not (x0 <= x <= x1 and y0 <= y <= y1):
            continue
        if locked:
            errors[key] = "protected"
        if key in doc["conflicts"]:
            errors[key] = "conflict"
        if doc["source"] != "sample":
            warnings[key] = "unverified"
        if not x or not y or any(doc["masks"][j] & 6 for j in (i, i-1, i-w, i-w-1)):
            errors[key] = "coast"
        elif any(doc["masks"][j] != 1 or doc["elevations"][j] is None
                 for j in (i, i-1, i-w, i-w-1)):
            warnings[key] = "unknown"
        if level >= 4 and surface != "water":
            if x == w-1 or y == h-1 or not x or not y or any(
                cell(doc, i+dy*w+dx)[0] < level-3 for dy in (-1, 0, 1) for dx in (-1, 0, 1)
            ):
                errors[key] = "support"
        if surface == "water":
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                if not (0 <= x+dx < w and 0 <= y+dy < h):
                    errors[key] = "coast"
                    continue
                if cell(doc, i+dx+dy*w)[0] >= level or (i, dx, dy) in checked:
                    continue
                # Trace the two ends perpendicular to the drop, including both caps.
                downstream = set()
                for sign in (1, -1):
                    xx, yy = x, y
                    while 0 <= xx < w and 0 <= yy < h:
                        j = yy*w+xx
                        z, kind, *_ = cell(doc, j)
                        downstream.add(cell(doc, j+dx+dy*w)[0])
                        if kind != "water" or z != level:
                            if z != level or kind == "water":
                                errors[key] = "caps"
                            break
                        checked.add((j, dx, dy))
                        xx += sign*dy
                        yy += sign*dx
                    else:
                        errors[key] = "caps"
                if len(downstream) != 1:
                    errors[key] = "downstream"
        old, kind = original[:2]
        if kind != "land":
            steps.append((0, i, "fill" if kind == "water" else "unroad"))
        for z in range(old, level, -1):
            steps.append((10-z, i, "lower"))
        for z in range(old+1, level+1):
            steps.append((10+z, i, "raise"))
        if surface != "land":
            steps.append((20 if surface == "water" else 21, i, surface))
    return dict(errors=errors, warnings=warnings, changes=changes, steps=sorted(steps))
