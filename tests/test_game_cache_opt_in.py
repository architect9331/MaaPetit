"""回归测试：游戏本地缓存（LocalLow BTID/NVDB）默认关闭、全局硬上限与零触达门控。"""
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from maapetit.agent.navigation.coordinates import IslandCoordinateMapper
from maapetit.agent.navigation.game_cache_map import (
    GAME_CACHE_READ_NODE,
    GAME_CACHE_READ_OPTION,
    check_existing_cache_account,
    parse_tri_bool,
    resolve_game_cache_read_enabled,
)
from maapetit.agent.navigation.island_cache import IslandCacheStore
from maapetit.agent.navigation.map_objects import MapObjectResult
from maapetit.agent.navigation.terrain_cost import TERRAIN_FLAT
from maapetit.agent.navigation.weighted_grid import WeightedTraversableGrid

REPO_ROOT = Path(__file__).resolve().parent.parent


def _make_runtime(global_enabled: bool | None = None, logs: list[str] | None = None) -> SimpleNamespace:
    log_buf = logs if logs is not None else []
    if global_enabled is None:
        ctx = None
    else:
        ctx = SimpleNamespace(
            get_node_data=lambda name: (
                {"action": "Custom", "custom_action_param": {"enabled": global_enabled}}
                if name == GAME_CACHE_READ_NODE
                else {}
            )
        )
    return SimpleNamespace(stopped=False, context=ctx, log=lambda m, **_: log_buf.append(str(m)), sleep=lambda _s: None)


class _StubDetector:
    name: str = "stub"

    def detect(self, pano_rect_bgr: object, *, meta: object = None) -> MapObjectResult:
        del pano_rect_bgr, meta
        return MapObjectResult()


def _forbid_local_low(*_args: object, **_kwargs: object) -> object:
    raise AssertionError("默认关闭状态下禁止访问 LocalLow 游戏本地缓存")


def test_parse_tri_bool_and_hard_cap_policy(tmp_path: Path) -> None:
    assert parse_tri_bool(None) is None
    assert parse_tri_bool("") is None
    assert parse_tri_bool("inherit") is None
    assert parse_tri_bool("on") is True
    assert parse_tri_bool("Yes") is True
    assert parse_tri_bool("off") is False
    assert parse_tri_bool("No") is False

    # 无上下文、无 mxu 配置时默认关闭，且硬上限拦截任务级 explicit=True/"on"
    rt_default = _make_runtime(None)
    assert resolve_game_cache_read_enabled(rt_default, root=tmp_path) is False
    assert resolve_game_cache_read_enabled(rt_default, explicit=True, root=tmp_path) is False
    assert resolve_game_cache_read_enabled(rt_default, explicit="on", root=tmp_path) is False

    # 上下文显式关闭时硬上限生效
    rt_off = _make_runtime(False)
    assert resolve_game_cache_read_enabled(rt_off, explicit=True, root=tmp_path) is False
    assert resolve_game_cache_read_enabled(rt_off, explicit="on", root=tmp_path) is False
    assert resolve_game_cache_read_enabled(rt_off, explicit="inherit", root=tmp_path) is False

    # 上下文显式开启时，支持 inherit / on / off
    rt_on = _make_runtime(True)
    assert resolve_game_cache_read_enabled(rt_on, explicit=None, root=tmp_path) is True
    assert resolve_game_cache_read_enabled(rt_on, explicit="inherit", root=tmp_path) is True
    assert resolve_game_cache_read_enabled(rt_on, explicit=True, root=tmp_path) is True
    assert resolve_game_cache_read_enabled(rt_on, explicit="on", root=tmp_path) is True
    assert resolve_game_cache_read_enabled(rt_on, explicit=False, root=tmp_path) is False
    assert resolve_game_cache_read_enabled(rt_on, explicit="off", root=tmp_path) is False

    # 回退读取 mxu-MaaPetit.json 中的 globalOptionValues.AllowGameCacheRead
    cfg_dir = tmp_path / "config"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    (cfg_dir / "mxu-MaaPetit.json").write_text(
        json.dumps({"globalOptionValues": {GAME_CACHE_READ_OPTION: {"caseName": "Yes"}}}),
        encoding="utf-8",
    )
    assert resolve_game_cache_read_enabled(rt_default, root=tmp_path) is True
    assert resolve_game_cache_read_enabled(rt_default, explicit="off", root=tmp_path) is False


def test_zero_touch_when_global_disabled(tmp_path: Path) -> None:
    from maapetit.agent.action._island_flat import attach_terrain_from_meta, try_flat_map_source
    from maapetit.agent.action.minimap_goto import run_minimap_goto

    logs: list[str] = []
    rt = _make_runtime(False, logs=logs)
    store = IslandCacheStore(tmp_path / "islands")
    grid = WeightedTraversableGrid(
        cost=np.ones((16, 16), dtype=np.float32),
        jump_mask=np.zeros((16, 16), dtype=np.uint8),
        terrain_code=np.full((16, 16), TERRAIN_FLAT, dtype=np.uint8),
        resolution_px=16,
        pano_w=256,
        pano_h=256,
    )
    meta_with_gc = {
        "island_id": "home_visual_saved",
        "planet_name": "家园",
        "account_tag": "a1b2c3d4",
        "world_grid": {"width": 16, "height": 16, "meters_per_cell": 0.6},
        "game_cache": {"root": str(tmp_path / "fake_locallow"), "uid": "100000001", "scene": 2, "map_id": 10000031},
    }
    store.save_pano("home_visual_saved", np.zeros((256, 256, 3), dtype=np.uint8))
    store.save_grid("home_visual_saved", grid)
    store.save_meta("home_visual_saved", meta_with_gc)

    with (
        patch("maapetit.agent.navigation.game_cache_map.discover_game_cache", side_effect=_forbid_local_low),
        patch("maapetit.agent.navigation.game_cache_map.select_cache_set", side_effect=_forbid_local_low),
        patch("maapetit.agent.navigation.game_cache_map.build_cache_bundle", side_effect=_forbid_local_low),
        patch("maapetit.agent.navigation.game_cache_map.attach_game_cache", side_effect=_forbid_local_low),
        patch("maapetit.agent.action.minimap_goto.select_cache_set", side_effect=_forbid_local_low),
        patch("maapetit.agent.action.minimap_goto.build_cache_bundle", side_effect=_forbid_local_low),
    ):
        # 1. attach_terrain_from_meta 拒绝访问 LocalLow
        assert attach_terrain_from_meta(rt, grid, meta_with_gc) is False

        # 2. try_flat_map_source 对 game_cache 与 flat_cache 均直接拒绝
        res_gc = try_flat_map_source(
            rt,
            store=store,
            detector=_StubDetector(),
            map_source="game_cache",
            flat_map_dir=None,
            resolution_px=16,
            export_diagnostic=False,
            refresh_approach=lambda obj, g: obj,
            save_artifacts=lambda *a, **kw: "",
            result_cls=lambda succeeded=False, reason="": SimpleNamespace(succeeded=succeeded, reason=reason),
            use_game_cache="on",
        )
        assert res_gc is not None and res_gc.succeeded is False and res_gc.reason == "game_cache_disabled"

        flat_dir = tmp_path / "flat_in"
        flat_dir.mkdir(parents=True, exist_ok=True)
        from maapetit.agent.navigation.flat_map import ChunkGrid, FlatMapBundle

        FlatMapBundle(
            image=np.full((256, 256, 3), 80, dtype=np.uint8),
            grid=ChunkGrid((0.0, 256.0), (0.0, 256.0), 256.0, 256.0, 16),
            registration={"planet_name": "home"},
        ).save(flat_dir)
        res_fc = try_flat_map_source(
            rt,
            store=store,
            detector=_StubDetector(),
            map_source="flat_cache",
            flat_map_dir=flat_dir,
            resolution_px=16,
            export_diagnostic=False,
            refresh_approach=lambda obj, g: obj,
            save_artifacts=lambda *a, **kw: "",
            result_cls=lambda succeeded=False, reason="": SimpleNamespace(succeeded=succeeded, reason=reason),
            use_game_cache=True,
        )
        assert res_fc is not None and res_fc.succeeded is False and res_fc.reason == "game_cache_disabled"

        # 3. run_minimap_goto 显式开启或请求纯缓存 ID 时直接拒绝
        res_mg_on = run_minimap_goto(
            rt,
            island_id="home_visual_saved",
            target_x=64.0,
            target_y=64.0,
            cache_root=store.root,
            use_game_cache="on",
        )
        assert res_mg_on.succeeded is False and res_mg_on.reason == "game_cache_disabled"

        res_mg_cid = run_minimap_goto(
            rt,
            island_id="cache_12345678",
            target_x=64.0,
            target_y=64.0,
            cache_root=store.root,
            use_game_cache="inherit",
        )
        assert res_mg_cid.succeeded is False and res_mg_cid.reason == "game_cache_disabled"

        # 4. IslandCoordinateMapper.from_island_cache 不触发 LocalLow 读取
        mapper = IslandCoordinateMapper.from_island_cache(store, "home_visual_saved", runtime=rt)
        assert mapper.world_grid.width == 16

        # 5. check_existing_cache_account(allow_disk_probe=False) 零磁盘探测：
        #    带账号标签/game_cache 且活跃 UID 未知时保守 fail-closed；纯视觉缓存或 UID 匹配时放行
        assert (
            check_existing_cache_account(
                meta_with_gc,
                island_id="home_visual_saved",
                active_uid="",
                allow_disk_probe=False,
            )
            == "ambiguous_account_cache"
        )
        assert (
            check_existing_cache_account(
                {"island_id": "home_pure_visual", "planet_name": "家园"},
                island_id="home_pure_visual",
                active_uid="",
                allow_disk_probe=False,
            )
            == "ok"
        )
        from maapetit.agent.navigation.game_cache_map import account_cache_tag

        meta_uid_match = {**meta_with_gc, "account_tag": account_cache_tag("100000001")}
        assert (
            check_existing_cache_account(
                meta_uid_match,
                island_id="home_visual_saved",
                active_uid="100000001",
                allow_disk_probe=False,
            )
            == "ok"
        )


def test_config_and_pipeline_opt_in_defaults() -> None:
    runtime_opt = json.loads((REPO_ROOT / "options/Runtime.json").read_text(encoding="utf-8"))
    assert GAME_CACHE_READ_OPTION in runtime_opt["global_option"]
    game_engine = next(s for s in runtime_opt["setting"] if s["name"] == "game_engine")
    assert GAME_CACHE_READ_OPTION in game_engine["option"]
    opt_def = runtime_opt["option"][GAME_CACHE_READ_OPTION]
    assert opt_def["type"] == "switch"
    assert opt_def["default_case"] == "No"
    yes_case = next(c for c in opt_def["cases"] if c["name"] == "Yes")
    assert yes_case["caution"] is True
    assert yes_case["pipeline_override"][GAME_CACHE_READ_NODE]["custom_action_param"]["enabled"] is True

    rt_pipe = json.loads((REPO_ROOT / "resource/pipeline/runtime_options.json").read_text(encoding="utf-8"))
    assert rt_pipe[GAME_CACHE_READ_NODE]["custom_action_param"]["enabled"] is False

    common_pipe = json.loads((REPO_ROOT / "resource/pipeline/common.json").read_text(encoding="utf-8"))
    assert common_pipe["MaaPetit_MinimapGoto"]["custom_action_param"]["use_game_cache"] == "inherit"

    gathering_pipe = json.loads((REPO_ROOT / "resource/pipeline/gathering.json").read_text(encoding="utf-8"))
    assert gathering_pipe["MaaPetit_IslandMapInit"]["custom_action_param"]["use_game_cache"] == "inherit"
    assert gathering_pipe["MaaPetit_IslandMapUpdate"]["custom_action_param"]["use_game_cache"] == "inherit"
