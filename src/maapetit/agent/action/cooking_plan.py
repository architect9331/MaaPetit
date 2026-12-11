"""Plan-driven auto-cooking task for 《星布谷地》(Petit Planet).

The plan is produced by the client's Cooking Plan editor
(``config/cooking-plan.json``) and contains the recipe names the user selected
after filtering.  This action cooks them one by one with the existing safe
auto-cook state machine and stops the current dish as soon as the game shows
``今日熟练度已满`` / ``今日提升熟练度已达上限``.

Unlearned recipes (``探索菜肴``) are detected and reported as unsupported by
this first version; the recipe research flow will be added separately.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from maa.custom_action import CustomAction

from maapetit.agent.action.cooking import AutoCookResult, run_auto_cook_loop
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.cooking_research import run_research_recipe
from maapetit.agent.cooking_vision import CookingVision, DEFAULT_COOK_MAX_QUALITY, normalize_cook_max_quality
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.recipe_selection import (
    COOKING_CARD_CENTERS,
    COOKING_DETAIL_ROI,
    COOKING_SCROLL_POINT,
    normalize_recipe_text,
    select_cooking_recipe_by_grid,
)
from maapetit.agent.registration import agent_action
from maapetit.paths import app_root

PLAN_FILENAME = "cooking-plan.json"
# The cooking screen puts the daily-cap / missing-ingredient notice just above
# the bottom-right action button.  Reading only this ROI prevents stale text
# from the previously selected card being mistaken for the current dish state.
COOK_STATUS_ROI = (980, 575, 300, 145)


def _cook_status_text(runtime: Runtime, frame=None) -> str:
    if frame is None:
        frame = runtime.capture()
    try:
        hits = runtime.ocr(roi=COOK_STATUS_ROI, frame=frame)
    except TypeError:
        # Lightweight test doubles predate ROI-aware OCR; production Runtime
        # always supports the ROI form.
        hits = runtime.ocr(frame=frame)
    return " ".join(hit.text for hit in hits)



@dataclass(frozen=True)
class CookingPlan:
    recipes: tuple[str, ...]
    ingredient_categories: tuple[str, ...] = ()

    @classmethod
    def from_dict(cls, value: object) -> "CookingPlan":
        if not isinstance(value, dict):
            return cls(())
        recipes = value.get("recipes", [])
        categories = value.get("ingredientCategories", [])
        if not isinstance(recipes, list):
            recipes = []
        if not isinstance(categories, list):
            categories = []
        names = tuple(str(item).strip() for item in recipes if str(item).strip())
        cats = tuple(str(item).strip() for item in categories if str(item).strip())
        return cls(names, cats)


def load_cooking_plan(path: Path | None = None) -> CookingPlan:
    plan_path = path or (app_root() / "config" / PLAN_FILENAME)
    try:
        return CookingPlan.from_dict(json.loads(plan_path.read_text(encoding="utf-8-sig")))
    except (OSError, ValueError, TypeError):
        return CookingPlan(())


def load_recipe_catalog() -> dict[str, dict]:
    path = app_root() / "resource" / "data" / "cooking_recipes.json"
    try:
        raw = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, TypeError):
        return {}
    if not isinstance(raw, list):
        return {}
    return {
        str(item.get("name", "")).strip(): item
        for item in raw
        if isinstance(item, dict) and str(item.get("name", "")).strip()
    }


@dataclass(frozen=True)
class AutoCookPlanResult:
    succeeded: bool
    recipes_done: int
    rounds: int
    skipped_unlearned: int
    stop_reason: str


def _looks_like_cooking_menu(runtime: Runtime) -> bool:
    frame = runtime.capture()
    text = " ".join(hit.text for hit in runtime.ocr(frame=frame))
    return any(marker in text for marker in ("烹饪", "食材", "简单", "待掌握", "探索菜肴"))


def run_cooking_plan_loop(
    runtime: Runtime,
    vision: CookingVision,
    plan: CookingPlan,
    *,
    max_rounds_per_dish: int = 0,
    max_quality: str = DEFAULT_COOK_MAX_QUALITY,
    recipes_by_name: dict[str, dict] | None = None,
) -> AutoCookPlanResult:
    """Cook every recipe in the plan in order.

    The plan is deliberately name-based: the client can generate it from the
    recipe handbook without needing any game connection.  A recipe that is not
    visible in the current category is skipped with a log entry so a wrong tab
    cannot make the task click random cards.
    """
    if not plan.recipes:
        runtime.log("自动做菜计划为空，请先在料理工作台生成做菜计划。")
        return AutoCookPlanResult(False, 0, 0, 0, "empty_plan")
    if not vision.auto_cook_ready:
        runtime.log("缺少自动做菜识别模板（resource/image/exploration/cook_*.png），任务无法启动。")
        return AutoCookPlanResult(False, 0, 0, 0, "missing_templates")
    if not _looks_like_cooking_menu(runtime):
        runtime.log("当前不在烹饪菜谱界面，请先进入烹饪页面再启动自动做菜计划。")
        return AutoCookPlanResult(False, 0, 0, 0, "not_cooking_menu")

    total_rounds = 0
    done = 0
    skipped = 0
    stop_reason = "max_recipes_reached"
    for index, recipe_name in enumerate(plan.recipes, start=1):
        if runtime.stopped:
            stop_reason = "manual_stop"
            break
        if not select_cooking_recipe_by_grid(runtime, recipe_name):
            skipped += 1
            runtime.log(f"[{index}/{len(plan.recipes)}] 未找到菜谱「{recipe_name}」，已跳过。")
            continue

        frame = runtime.capture()
        texts = [hit.text for hit in runtime.ocr(frame=frame)]
        joined = " ".join(texts)
        status = _cook_status_text(runtime, frame)
        if "今日熟练度已满" in status or "今日提升熟练度已达上限" in status:
            skipped += 1
            runtime.log(f"[{index}/{len(plan.recipes)}] 「{recipe_name}」今日熟练度已满，跳过。")
            continue
        if "食材不足" in status:
            skipped += 1
            runtime.log(f"[{index}/{len(plan.recipes)}] 「{recipe_name}」食材不足，跳过。")
            continue
        if "探索菜肴" in joined:
            recipe = (recipes_by_name or {}).get(recipe_name)
            if recipe is not None and run_research_recipe(runtime, recipe):
                done += 1
                runtime.log(f"[{index}/{len(plan.recipes)}] 已提交探索「{recipe_name}」。")
                runtime.sleep(3.0)
                continue
            skipped += 1
            runtime.log(
                f"[{index}/{len(plan.recipes)}] 「{recipe_name}」尚未掌握，"
                "自动探索未成功，请手动探索后重试。"
            )
            continue

        runtime.log(f"[{index}/{len(plan.recipes)}] 开始制作「{recipe_name}」。")
        result: AutoCookResult = run_auto_cook_loop(
            runtime,
            vision,
            max_rounds=max_rounds_per_dish,
            max_quality=max_quality,
            stop_when_daily_full=True,
        )
        total_rounds += result.rounds
        done += 1
        if result.stop_reason == "daily_proficiency_full":
            runtime.log(f"「{recipe_name}」今日熟练度已满，继续下一道。")
            continue
        if result.stop_reason == "ingredients_exhausted":
            stop_reason = "ingredients_exhausted"
            runtime.log("食材耗尽，自动做菜计划提前结束。")
            break
        if result.stop_reason in ("cooking_ui_not_found", "cook_start_no_response"):
            stop_reason = result.stop_reason
            break

    return AutoCookPlanResult(True, done, total_rounds, skipped, stop_reason)


@agent_action("maapetit.auto_cook_plan")
class AutoCookPlanAction(CustomAction):
    """Run a client-generated cooking plan for 《星布谷地》."""

    def run(self, context, argv):
        params = parse_custom_param(getattr(argv, "custom_action_param", None), "自动做菜计划参数")
        max_rounds_per_dish = max(0, int(params.get("max_rounds_per_dish", 0) or 0))
        max_quality = normalize_cook_max_quality(params.get("max_quality", DEFAULT_COOK_MAX_QUALITY))
        manual_names = str(params.get("recipe_names", "") or "").strip()
        if manual_names:
            import re
            names = tuple(name.strip() for name in re.split(r"[,，、\s]+", manual_names) if name.strip())
            plan = CookingPlan(names)
        else:
            plan = load_cooking_plan()
        runtime = Runtime(context)
        vision = CookingVision()
        result = run_cooking_plan_loop(
            runtime,
            vision,
            plan,
            max_rounds_per_dish=max_rounds_per_dish,
            max_quality=max_quality,
            recipes_by_name=load_recipe_catalog(),
        )

        from maapetit.agent.telemetry import record_task_metrics

        record_task_metrics(
            recipes_done=result.recipes_done,
            rounds=result.rounds,
            skipped_unlearned=result.skipped_unlearned,
            stop_reason=result.stop_reason,
        )
        return result.succeeded


def _unlearned_card_centers(runtime: Runtime) -> list[tuple[int, int]]:
    """Return card centers whose visible bottom label is 待掌握."""
    frame = runtime.capture()
    centers: list[tuple[int, int]] = []
    for x, y in COOKING_CARD_CENTERS:
        hits = runtime.ocr(
            roi=(max(0, x - 90), max(0, y - 20), 180, 100),
            frame=frame,
        )
        if any("待掌握" in hit.text for hit in hits):
            centers.append((x, y))
    return centers


def _detail_recipe_name(runtime: Runtime) -> str | None:
    frame = runtime.capture()
    hits = runtime.ocr(roi=COOKING_DETAIL_ROI, frame=frame)
    text = normalize_recipe_text(" ".join(hit.text for hit in hits))
    if not text:
        return None
    catalog = load_recipe_catalog()
    for name in catalog:
        if normalize_recipe_text(name) in text:
            return name
    return None


def _explore_unlearned_cards(runtime: Runtime) -> tuple[int, int]:
    """Scan the cooking menu for unlearned cards and explore them.

    The cooking menu exposes no recipe names on the card itself.  We therefore
    click each of the nine card positions, read the full detail panel (name and
    whether ``探索菜肴`` is present), and advance by one gentle wheel step.  This
    also avoids depending on OCR of the tiny ``待掌握`` label.
    """
    explored = 0
    skipped = 0
    catalog = load_recipe_catalog()
    for page in range(16):
        if runtime.stopped:
            break
        # Work on a fresh page.  Positions are re-read from the current frame
        # after every scroll, keeping the complete 3x3 grid visible.
        for x, y in COOKING_CARD_CENTERS:
            if runtime.stopped:
                break
            runtime.click(x, y, post_delay=0.65)
            frame = runtime.capture()
            joined = " ".join(hit.text for hit in runtime.ocr(frame=frame))
            status = _cook_status_text(runtime, frame)
            if "今日熟练度已满" in status or "今日提升熟练度已达上限" in status:
                skipped += 1
                continue
            if "食材不足" in status:
                skipped += 1
                continue
            if "探索菜肴" not in joined:
                continue
            recipe_name = _detail_recipe_name(runtime) or ""
            recipe = catalog.get(recipe_name)
            if recipe is None:
                skipped += 1
                runtime.log(f"探索卡片「{recipe_name or '未知'}」缺少菜谱数据，已跳过。")
                continue
            if run_research_recipe(runtime, recipe):
                explored += 1
                runtime.log(f"已提交探索「{recipe_name}」。")
                runtime.sleep(1.2)
            else:
                skipped += 1
                runtime.log(f"探索「{recipe_name}」失败，已跳过。")
        # One gentle wheel step: move about one row (three card heights),
        # never a long drag across the scrollbar.
        runtime.scroll(
            COOKING_SCROLL_POINT[0],
            COOKING_SCROLL_POINT[1],
            dy=-120,
            steps=1,
            post_delay=0.50,
        )
        runtime.sleep(0.45)
    return explored, skipped


@agent_action("maapetit.auto_cook_unlock")
class AutoCookUnlockAction(CustomAction):
    """Explore every unlearned recipe in the current cooking plan once.

    This is intentionally a separate task from auto cooking so the task list
    exposes a clear "探索菜肴" entry instead of hiding it behind the cooking
    task.  Known/full/out-of-stock recipes are skipped; unlearned recipes are
    opened and filled using the research-screen state machine.
    """

    def run(self, context, argv):
        parse_custom_param(getattr(argv, "custom_action_param", None), "自动探索菜谱参数")
        runtime = Runtime(context)
        if not _looks_like_cooking_menu(runtime):
            runtime.log("当前不在烹饪菜谱界面，请先进入烹饪页面再启动自动探索菜谱。")
            return False
        explored, skipped = _explore_unlearned_cards(runtime)
        runtime.log(f"探索完成：成功 {explored} 道，跳过 {skipped} 道。")
        return True
