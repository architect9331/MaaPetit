"""Autonomous Glenn-shop ingredient resupply & cooking chain for 《星布谷地》(Petit Planet).

Triggered either standalone (`stamina_resupply` / `MaaPetit_StaminaResupply`) or
automatically when coastal fishing exhausts quick-slot stamina food:
1. Auto-navigate to 格连 (`BeaconNavigator`), open Glenn's `杂货小物` shop tab,
   and bulk-buy meat & egg (`shop_loops=10` => 100 meat + 100 egg).
2. Deploy portable cooking appliance (`portable_appliance_deploy`), cook the
   configured stamina recipe (default: `肉饼蒸蛋`, `max_quality="blue"`), and
   stow the portable appliance cleanly (`portable_appliance_stow`).
3. Optionally eat once (`Z`) if quick-slot food is stacked & hunger is still 0,
   and return to the coast (`recover_position(for_fishing=True)`) so coastal
   fishing resumes seamlessly.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.cooking_vision import (
    CookingVision,
    normalize_cook_max_quality,
    resolve_cooking_recipe_name,
)
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.registration import agent_action
from maapetit.agent.task_control import task_time

DEFAULT_RESUPPLY_NPC = "格连"
DEFAULT_RESUPPLY_RECIPE = "肉饼蒸蛋"
DEFAULT_RESUPPLY_LOOPS = 10  # 10 loops × 10 per max-slider buy = 100 meat + 100 egg
DEFAULT_RESUPPLY_QUALITY = "blue"
VK_Z = ord("Z")


def _never_expired() -> bool:
    return False


@dataclass(frozen=True)
class StaminaResupplyResult:
    succeeded: bool
    meat_deals: int = 0
    egg_deals: int = 0
    cooked_rounds: int = 0
    returned_to_coast: bool = False
    stop_reason: str = ""


def _resolve_shop_items_for_recipe(recipe: str) -> dict[str, bool]:
    """Select Glenn grocery ingredients required for the target stamina recipe."""
    # 肉饼蒸蛋 uses meat + egg; allow future dishes while defaulting safely to meat + egg.
    if "肉饼蒸蛋" in recipe or not recipe:
        return {"meat": True, "egg": True, "milk": False}
    return {"meat": True, "egg": True, "milk": False}


def run_stamina_resupply_chain(
    runtime: Runtime,
    *,
    npc_name: str = DEFAULT_RESUPPLY_NPC,
    recipe: str = DEFAULT_RESUPPLY_RECIPE,
    shop_loops: int = DEFAULT_RESUPPLY_LOOPS,
    cook_max_rounds: int = 20,
    max_quality: str = DEFAULT_RESUPPLY_QUALITY,
    appliance_target: str = "any",
    return_to_coast: bool = True,
    expired: Callable[[], bool] = _never_expired,
    shop_runner: Callable[..., Any] | None = None,
    deploy_runner: Callable[..., Any] | None = None,
    cook_runner: Callable[..., Any] | None = None,
    stow_runner: Callable[..., Any] | None = None,
    recover_runner: Callable[..., bool] | None = None,
    cooking_vision: Any = None,
) -> StaminaResupplyResult:
    """Execute: Glenn auto-nav & bulk buy -> deploy stove -> cook -> stow -> return to coast."""
    from maapetit.agent.action.auto_recovery import recover_position
    from maapetit.agent.action.cooking import run_auto_cook_loop
    from maapetit.agent.action.portable_appliance import (
        deploy_portable_appliance,
        stow_portable_appliance,
    )
    from maapetit.agent.action.shop_bulk_buy import _is_indoors_hud, run_shop_bulk_buy

    shop_fn = shop_runner or run_shop_bulk_buy
    deploy_fn = deploy_runner or deploy_portable_appliance
    cook_fn = cook_runner or run_auto_cook_loop
    stow_fn = stow_runner or stow_portable_appliance
    recover_fn = recover_runner or recover_position

    resolved_npc = str(npc_name or DEFAULT_RESUPPLY_NPC).strip() or DEFAULT_RESUPPLY_NPC
    resolved_recipe = resolve_cooking_recipe_name(recipe or DEFAULT_RESUPPLY_RECIPE) or DEFAULT_RESUPPLY_RECIPE
    resolved_loops = max(1, min(99, int(shop_loops or DEFAULT_RESUPPLY_LOOPS)))
    resolved_quality = normalize_cook_max_quality(max_quality or DEFAULT_RESUPPLY_QUALITY)
    items = _resolve_shop_items_for_recipe(resolved_recipe)

    if runtime.stopped or expired():
        return StaminaResupplyResult(False, stop_reason="stopped_before_start")

    runtime.log(
        f"【自动补给】开始前往「{resolved_npc}」商店进货（肉/蛋各 {resolved_loops} 轮 ≈ {resolved_loops * 10} 份）"
        f"并制作「{resolved_recipe}」……"
    )

    # 1. Navigate to Glenn, open grocery shop, buy meat & egg, and exit cleanly to 3D HUD.
    shop_res = shop_fn(
        runtime,
        {
            "from_ui": True,
            "items": items,
            "loops": resolved_loops,
            "use_custom_loops": False,
            "auto_navigate_shop": True,
            "shop_npc": resolved_npc,
            "close_shop_after": True,
        },
    )
    meat_deals = int((shop_res.counts or {}).get("meat", 0))
    egg_deals = int((shop_res.counts or {}).get("egg", 0))
    if runtime.stopped or expired():
        return StaminaResupplyResult(
            False,
            meat_deals=meat_deals,
            egg_deals=egg_deals,
            stop_reason="manual_stop",
        )
    if not shop_res.succeeded and int(shop_res.total_deals or 0) <= 0:
        reason = shop_res.stop_reason or "shop_buy_failed"
        runtime.log(f"【自动补给】格连商店进货未成交（{reason}），中止本次补给。")
        return StaminaResupplyResult(
            False,
            meat_deals=meat_deals,
            egg_deals=egg_deals,
            stop_reason=reason,
        )

    # 1.5. Portable cooking appliances cannot be placed inside Glenn's indoor shop.
    #      If we are still indoors after closing the shop UI, recover outdoors onto the open home beach first.
    if not runtime.stopped and not expired():
        try:
            if _is_indoors_hud(runtime):
                runtime.log("【自动补给】进货完成且当前位于室内商店，先自动复位回室外开阔海滩再摆放便携厨具……")
                if not recover_fn(runtime, expired=expired, for_fishing=False):
                    runtime.log("【自动补给】未能离开室内商店回到室外开阔地，中止烹饪。")
                    return StaminaResupplyResult(
                        False,
                        meat_deals=meat_deals,
                        egg_deals=egg_deals,
                        stop_reason="exit_shop_indoors_failed",
                    )
        except Exception as exc:
            runtime.log(f"【自动补给】检查室内状态异常（{exc}），继续尝试摆放便携厨具。", detail=True)

    # 2. Deploy portable cooking appliance, cook stamina dish until ingredients run out, then stow.
    vision = cooking_vision or CookingVision(
        horizontal_scale_fn=lambda: getattr(runtime, "capture_horizontal_scale", 1.0),
    )
    deploy_res = deploy_fn(
        runtime,
        target=appliance_target,
        open_ui=True,
        vision=vision,
    )
    if runtime.stopped or expired():
        return StaminaResupplyResult(
            False,
            meat_deals=meat_deals,
            egg_deals=egg_deals,
            stop_reason="manual_stop",
        )
    if not deploy_res.succeeded:
        reason = deploy_res.stop_reason or "deploy_appliance_failed"
        runtime.log(f"【自动补给】摆放便携厨具失败（{reason}），中止烹饪。")
        return StaminaResupplyResult(
            False,
            meat_deals=meat_deals,
            egg_deals=egg_deals,
            stop_reason=reason,
        )

    cooked_rounds = 0
    cook_ok = False
    cook_reason = ""
    try:
        cook_res = cook_fn(
            runtime,
            vision,
            max_rounds=max(0, int(cook_max_rounds)),
            max_quality=resolved_quality,
            recipe=resolved_recipe,
            auto_max_batch=True,
        )
        cooked_rounds = int(getattr(cook_res, "rounds", 0) or 0)
        cook_ok = bool(getattr(cook_res, "succeeded", False)) or cooked_rounds > 0
        cook_reason = str(getattr(cook_res, "stop_reason", "") or "")
    finally:
        if getattr(deploy_res, "placed_from_backpack", True) and not runtime.stopped:
            stow_fn(
                runtime,
                target=appliance_target,
                custom_name=getattr(deploy_res, "appliance_matched", "") or "",
                vision=vision,
            )

    if runtime.stopped or expired():
        return StaminaResupplyResult(
            False,
            meat_deals=meat_deals,
            egg_deals=egg_deals,
            cooked_rounds=cooked_rounds,
            stop_reason="manual_stop",
        )
    if not cook_ok:
        runtime.log(f"【自动补给】烹饪「{resolved_recipe}」未产出成品（{cook_reason or 'cook_failed'}）。")
        return StaminaResupplyResult(
            False,
            meat_deals=meat_deals,
            egg_deals=egg_deals,
            cooked_rounds=cooked_rounds,
            stop_reason=cook_reason or "cook_failed",
        )

    # Best-effort quick-eat once so stamina recovers immediately when newly cooked dish stacked into [Z].
    if callable(getattr(runtime, "press_key", None)):
        try:
            runtime.press_key(VK_Z, post_delay=1.2)
        except Exception:
            pass

    returned_to_coast = False
    if return_to_coast:
        runtime.log("【自动补给】已完成进货与烹饪，正在返回海边恢复任务……")
        returned_to_coast = bool(recover_fn(runtime, expired=expired, for_fishing=True))
        if not returned_to_coast:
            runtime.log("【自动补给】补给已完成，但返回海岸定位失败。")
            return StaminaResupplyResult(
                False,
                meat_deals=meat_deals,
                egg_deals=egg_deals,
                cooked_rounds=cooked_rounds,
                returned_to_coast=False,
                stop_reason="return_to_coast_failed",
            )

    runtime.log(
        f"【自动补给】全部完成：肉 ×{meat_deals} 轮、蛋 ×{egg_deals} 轮，烹饪「{resolved_recipe}」{cooked_rounds} 轮"
        + ("，已返回海边。" if returned_to_coast else "。")
    )
    return StaminaResupplyResult(
        True,
        meat_deals=meat_deals,
        egg_deals=egg_deals,
        cooked_rounds=cooked_rounds,
        returned_to_coast=returned_to_coast,
    )


@agent_action("maapetit.stamina_resupply")
class StaminaResupplyAction(CustomAction):
    """Standalone Glenn shop resupply + portable stove stamina-food cooking action."""

    def run(self, context, argv):
        params = parse_custom_param(getattr(argv, "custom_action_param", None), "体力食物自动补给参数")
        runtime = Runtime(context, allow_background=False)
        res = run_stamina_resupply_chain(
            runtime,
            npc_name=str(params.get("shop_npc") or DEFAULT_RESUPPLY_NPC),
            recipe=str(params.get("recipe") or DEFAULT_RESUPPLY_RECIPE),
            shop_loops=int(params.get("shop_loops", DEFAULT_RESUPPLY_LOOPS) or DEFAULT_RESUPPLY_LOOPS),
            cook_max_rounds=int(params.get("cook_max_rounds", 20) if params.get("cook_max_rounds") is not None else 20),
            max_quality=str(params.get("max_quality") or DEFAULT_RESUPPLY_QUALITY),
            appliance_target=str(params.get("appliance_target") or "any"),
            return_to_coast=bool(params.get("return_to_coast", False)),
        )
        from maapetit.agent.telemetry import record_task_metrics

        record_task_metrics(
            meat_deals=res.meat_deals,
            egg_deals=res.egg_deals,
            cooked_rounds=res.cooked_rounds,
            returned_to_coast=res.returned_to_coast,
            stop_reason=res.stop_reason,
        )
        return res.succeeded
