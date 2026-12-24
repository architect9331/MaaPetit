"""Single-writer workspace shared by desktop minimap and opt-in MCP clients."""
from __future__ import annotations

import json
import re
import uuid
from pathlib import Path

from maapetit.agent.file_io import process_file_lock, write_json
from maapetit.agent.runtime_paths import data_directory
from maapetit.paths import app_root
from .source import observe, sample, sources
from .terrain import DEFAULT, cell, expand, inspect_design, paint, rectangle


def directory():
    return data_directory(app_root())/"config"/"map-editor"


def fresh(base):
    return dict(**base, schema=1, revision=uuid.uuid4().hex, cells={}, conflicts={},
                observed={}, undo=[], redo=[], proposals={}, applied=[],
                region=[0, 0, base["width"]-1, base["height"]-1])


def read(path):
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError) as exc:
        raise ValueError("invalid_file") from exc
    if (not isinstance(doc, dict) or doc.get("schema") != 1
            or not all(type(doc.get(k)) is int and 0 < doc[k] <= 4096 for k in ("width", "height"))
            or not all(isinstance(doc.get(k), dict) for k in ("cells", "conflicts", "observed", "proposals"))
            or not all(isinstance(doc.get(k), list) for k in ("undo", "redo", "masks", "elevations", "applied"))
            or not isinstance(doc.get("revision"), str) or not isinstance(doc.get("source"), str)):
        raise ValueError("invalid_file")
    n = doc["width"]*doc["height"]
    if n > 262144 or len(doc["masks"]) != n or len(doc["elevations"]) != n:
        raise ValueError("invalid_file")
    rectangle(doc, doc.get("region"))
    for k, v in doc["cells"].items():
        if (not k.isdecimal() or not 0 <= int(k) < n or not isinstance(v, list) or len(v) != 4
                or type(v[0]) is not int or not 0 <= v[0] <= 9 or v[1] not in ("land", "road", "water")
                or type(v[3]) is not bool):
            raise ValueError("invalid_file")
    return doc


def save_path(root: Path, name):
    if not isinstance(name, str) or not re.fullmatch(r"[\w -]{1,48}", name) or not name.strip():
        raise ValueError("invalid_name")
    return root/"designs"/("map-"+name+".json")


def patch(doc, delta, side=1):
    for key, pair in delta.items():
        if pair[side] is None:
            doc["cells"].pop(key, None)
        else:
            doc["cells"][key] = pair[side]


def commit(doc, delta):
    if not delta:
        raise ValueError("empty")
    patch(doc, delta)
    doc["undo"].append(delta)
    doc["redo"].clear()
    while len(doc["undo"]) > 50 or (len(doc["undo"]) > 1 and sum(map(len, doc["undo"])) > 100000):
        doc["undo"].pop(0)


def changed(doc):
    doc["revision"] = uuid.uuid4().hex
    doc["proposals"].clear()


def refresh(doc, base):
    if any(doc.get(k) != base.get(k) for k in ("source", "width", "height", "origin")):
        raise ValueError("wrong_island")
    for key in doc["cells"]:
        i = int(key)
        if any(doc[k][i] != base[k][i] for k in ("masks", "elevations")):
            doc["conflicts"][key] = [doc["masks"][i], doc["elevations"][i]]
    doc.update(base)
    doc["undo"].clear()
    doc["redo"].clear()


def report(doc):
    result = inspect_design(doc)
    steps = result.pop("steps")
    result["stepCount"] = len(steps)
    result["preview"] = steps[:30]
    return result


def simulate(doc, *, include_cells=False):
    # Replay the proposed ordering on a separate grid, never on the game controller.
    plan = inspect_design(doc)
    if plan["errors"]:
        raise ValueError("blocked")
    state = {}
    groups = []
    batches: list[list[int]] = []
    for phase, i, tool in plan["steps"]:
        z, kind = state.get(i, doc["observed"].get(str(i), DEFAULT)[:2])
        z += (tool == "raise") - (tool == "lower")
        state[i] = [z, tool if tool in ("water", "road") else "land"]
        if not groups or groups[-1][:2] != [phase, tool]:
            groups.append([phase, tool, 0])
            batches.append([])
        if include_cells:
            batches[-1].append(i)
        groups[-1][2] += 1
    if any(cell(doc, i)[:2] != value for i, value in state.items()):
        raise ValueError("simulation_mismatch")
    return {"groups": groups, "count": len(state), "unverified": len(plan["warnings"]),
            "batches": batches if include_cells else []}


def view(doc):
    result = {k: v for k, v in doc.items() if k not in ("undo", "redo", "proposals", "applied")}
    result.update(canUndo=bool(doc["undo"]), canRedo=bool(doc["redo"]),
                  proposals=list(doc["proposals"]), report=report(doc))
    return result


def request(action, args, root=None):
    root = Path(root) if root else directory()
    current = root/"current.json"
    if action == "sources":
        return [{"id": key, "map": s.map_id, "layers": len(s.btid_paths)}
                for key, s in sources().items()]
    if action == "list":
        return sorted(p.stem[4:] for p in (root/"designs").glob("map-*.json"))
    if action == "new":
        base = sample() if args["source"] == "sample" else observe(args["source"])
    if action == "refresh":
        base = observe(args["source"])
    with process_file_lock(root/"workspace.lock"):
        if not current.exists():
            write_json(current, fresh(sample()))
        doc = read(current)
        if action == "get":
            return view(doc)
        if action == "status":
            return dict(revision=doc["revision"], proposals=list(doc["proposals"]))
        if action == "read":
            region = rectangle(doc, args.get("rect", doc["region"]))
            result = {k: doc[k] for k in ("revision", "width", "height", "region", "version")}
            result["sample"] = doc["source"] == "sample"
            result["report"] = report(doc)
            if "rect" in args:
                if (region[2]-region[0]+1)*(region[3]-region[1]+1) > 1024:
                    raise ValueError("too_large")
                result["cells"] = [[i%doc["width"], i//doc["width"], *cell(doc, i),
                                    doc["masks"][i], doc["elevations"][i]]
                                   for i in expand(doc, {"rect": region})]
            return result
        if action == "propose" and args.get("id") in doc["applied"]:
            return {"accepted": True}
        if args.get("revision") != doc["revision"]:
            raise ValueError("stale")
        if action == "simulate":
            return simulate(doc, include_cells=args.get("playback") is True)
        if action == "save":
            path = save_path(root, args["name"])
            if path.exists() and not args.get("overwrite"):
                raise ValueError("exists")
            if path.exists():
                write_json(path.with_suffix(".bak"), read(path))
            write_json(path, {**doc, "proposals": {}, "undo": [], "redo": []})
            return view(doc)
        if action in ("preview", "accept", "dismiss", "propose", "validate"):
            pid = args.get("id", "")
            if action in ("propose", "validate"):
                delta = paint(doc, args["ops"], ai=True)
                if action == "propose":
                    if not isinstance(pid, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,48}", pid):
                        raise ValueError("invalid_name")
                    pending = doc["proposals"]
                    if pid in pending and pending[pid] != delta:
                        raise ValueError("duplicate")
                    if not delta or len(pending) >= 5 and pid not in pending:
                        raise ValueError("empty" if not delta else "inbox_full")
                    pending[pid] = delta
                    write_json(current, doc)
                patch(doc, delta)
                return dict(changed=len(delta), report=report(doc), revision=doc["revision"])
            if pid not in doc["proposals"]:
                raise ValueError("stale")
            delta = doc["proposals"].pop(pid)
            if action == "preview":
                patch(doc, delta)
                return view(doc)
            if action == "dismiss":
                write_json(current, doc)
                return view(doc)
            commit(doc, delta)
            doc["applied"] = (doc["applied"]+[pid])[-128:]
        elif action == "new":
            doc = fresh(base)
        elif action == "open":
            doc = read(save_path(root, args["name"]))
        elif action == "refresh":
            refresh(doc, base)
        elif action == "region":
            doc["region"] = rectangle(doc, args["rect"])
        elif action == "paint":
            commit(doc, paint(doc, args["ops"]))
        elif action in ("undo", "redo"):
            if not doc[action]:
                raise ValueError("empty")
            delta = doc[action].pop()
            patch(doc, delta, 0 if action == "undo" else 1)
            doc["redo" if action == "undo" else "undo"].append(delta)
        else:
            raise ValueError("invalid_action")
        changed(doc)
        write_json(current, doc)
        return view(doc)
