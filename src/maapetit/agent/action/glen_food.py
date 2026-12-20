"""Workbench-only shop scans and verified preselection. Never submit a sale."""
from __future__ import annotations

from dataclasses import asdict
from datetime import datetime, timezone

from typing import Any

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.file_io import read_json, write_json
from maapetit.agent.glen_food import Dish, Unreadable, filter_food, grid, inspect, normalize, require
from maapetit.agent.glen_sell_vision import detect_tile_selected, is_glen_sell_screen
from maapetit.agent.registration import agent_action
from maapetit.agent.runtime_paths import data_directory
from maapetit.paths import app_root


def selection(dishes: list[Dish], plan: dict[str, list[int]]) -> dict[int, tuple[Dish, set[int]]]:
    if not isinstance(plan, dict) or not plan:
        raise ValueError("请先选择待售料理")
    targets = {}
    for dish in dishes:
        if str(dish.slot) not in plan:
            continue
        indices = plan[str(dish.slot)]
        available = set(range(len(dish.prices)))
        require(isinstance(indices, list) and indices and all(type(i) is int and i in available for i in indices)
                and len(set(indices)) == len(indices), "逐份选择无效")
        targets[dish.slot] = (dish, available.difference(indices))
    require(len(targets) == len(plan), "方案与扫描记录不符")
    return targets


def run_shop(rt: Runtime, params: dict[str, Any]) -> None:
    root = app_root()
    path = data_directory(root) / "config" / "glen-food.json"
    token = params.get("scan")
    require(isinstance(token, str) and token, "缺少扫描编号")
    aliases = params.get("names", {})
    recipes = read_json(root / "resource/data/cuisine_recipes.json", [])
    names = {normalize(label): item["id"] for item in recipes
             for label in [item["name"], *aliases.get(item["id"], [])] if isinstance(label, str) and label}
    require(names, "未加载菜谱")
    targets = {}
    selecting = "sell" in params
    if selecting:
        previous = read_json(path, {})
        require(previous.get("scan") == token, "扫描已过期")
        targets = selection([Dish(**row) for row in previous["dishes"]], params["sell"])

    filter_food(rt)
    dishes = []
    skipped = 0
    for index, slot in grid(rt):
        if selecting and index not in targets:
            continue
        rt.log(f"格连商店 第 {index+1} 格，已核对 {len(dishes)} 格料理", detail=True)
        for attempt in range(2):
            try:
                dish = inspect(rt, index, slot, names, targets.get(index))
                if dish is None:
                    require(not selecting, "料理名称已变化")
                    skipped += 1
                else:
                    dishes.append(asdict(dish))
                break
            except Unreadable as error:
                frame = rt.capture()
                if selecting or not is_glen_sell_screen(rt, frame) or detect_tile_selected(frame, slot.cx, slot.cy):
                    raise
                if attempt:
                    skipped += 1
                    rt.log(f"第 {index+1} 格未计入，{error}")
        if selecting and len(dishes) == len(targets):
            break
    if selecting:
        require(len(dishes) == len(targets), "未找到全部待售料理")
        rt.log(f"已勾选 {len(dishes)} 格料理，请在游戏中核对后自行出售")
    else:
        write_json(path, {"scan": token, "time": datetime.now(timezone.utc).isoformat(),
                          "dishes": dishes, "skipped": skipped})
        rt.log(f"已核对 {len(dishes)} 格料理，跳过 {skipped} 格")


@agent_action("maapetit.glen_food")
class GlenFoodAction(CustomAction):
    def run(self, context, argv):
        runtime = Runtime(context, allow_background=False)
        try:
            run_shop(runtime, parse_custom_param(argv.custom_action_param))
            return True
        except (ValueError, OSError) as error:
            runtime.log(f"料理扫描已中止，{error}。请检查待售列表。", kind="failure")
            return False

