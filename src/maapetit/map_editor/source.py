"""Read-only island observations. Layer masks are independent, not a terrain enum."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path

LAYERS = ("OpenArea", "Beach", "SeaCatchingArea", "RiverBank", "Cliff", "Fishing", "Farmland")


def sample(width=208, height=192):
    return dict(source="sample", version="sample-v1", width=width, height=height,
                masks=[1]*(width*height), elevations=[0]*(width*height), stamps={})


def sources():
    from maapetit.agent.navigation.game_cache import default_game_cache_root, discover_game_cache

    roots = [default_game_cache_root()]
    if not os.getenv("MAAPETIT_GAME_CACHE_ROOT"):
        roots.extend(sorted((Path.home()/"AppData/LocalLow").glob("*/PetitPlanet")))
    found = {}
    for root in roots:
        for item in discover_game_cache(root):
            if item.scene != 2 or not item.nav_path or not item.btid_paths:
                continue
            # Keep player identifiers and absolute paths out of the client and MCP payloads.
            key = hashlib.sha256(f"{item.uid}/{item.scene}/{item.map_id}".encode()).hexdigest()[:20]
            found[key] = item
    return found


def observe(key):
    import numpy as np

    item = sources().get(key)
    if item is None:
        raise ValueError("source_missing")
    files = {**item.btid_paths, "NVDB": item.nav_path}

    def stamps():
        return {name: str(p.stat().st_mtime_ns) + "-" + str(p.stat().st_size)
                for name, p in files.items()}

    before = stamps()
    world = item.to_world_grid(samples=1)
    if stamps() != before:
        raise ValueError("source_changed")
    grid = world.grid
    if grid.cell_count > 262144:
        raise ValueError("invalid_size")
    mask = np.zeros((grid.height, grid.width), dtype=np.uint8)
    for bit, name in enumerate(LAYERS):
        if name in world.layers:
            mask[world.layers[name].mask.astype(bool)] |= 1 << bit
    heights = world.nav.height
    # Centimetres, never interpreted as building levels.
    elevations = [round(float(v)*100) if np.isfinite(v) else None for v in heights.flat]
    digest = hashlib.sha256(mask.tobytes()+heights.tobytes()+str(before).encode()).hexdigest()
    return dict(source=key, version=digest, width=grid.width, height=grid.height,
                origin=[grid.gx_min, grid.gz_min], masks=mask.ravel().tolist(),
                elevations=elevations, stamps=before, mapId=item.map_id)
