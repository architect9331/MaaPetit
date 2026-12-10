"""Automated bulk purchase of meat, egg, and milk in 《星布谷地》(Petit Planet) grocery shop."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.cooking_vision import CookingVision
from maapetit.agent.daily.runtime import RESOURCE, Runtime
from maapetit.agent.registration import agent_action
from maapetit.agent.task_control import task_time
from maapetit.agent.telemetry import record_task_metrics

ITEM_ORDER = ("meat", "egg", "milk")
ITEM_CN_NAME = {
    "meat": "肉",
    "egg": "蛋",
    "milk": "奶",
}
ITEM_OCR_NAMES = {
    "meat": ("肉", "Meat"),
    "egg": ("蛋", "Egg"),
    "milk": ("奶", "Milk"),
}

SHOP_TAB_KEYWORDS = (
    "杂货小物",
    "备忘所需",
    "缤纷园艺",
    "星球建设",
    "Groceries",
    "Sundries",
    "General",
    "Gardening",
    "Planet",
)
GROCERY_TAB_KEYWORDS = ("杂货小物", "杂货", "Groceries", "Sundries", "General")
REWARD_OVERLAY_KEYWORDS = (
    "获得物品",
    "点击屏幕继续",
    "点击继续",
    "Item Obtained",
    "Items Obtained",
    "Tap to continue",
    "Click to continue",
)
SAFE_DISMISS_XY = (640, 675)


@dataclass(frozen=True)
class CardMatch:
    item_key: str
    center_xy: tuple[int, int]
    score: float
    sold_out: bool


@dataclass(frozen=True)
class PurchaseModal:
    bbox: tuple[int, int, int, int]
    slider_left_xy: tuple[int, int]
    slider_right_xy: tuple[int, int]
    plus_btn_xy: tuple[int, int]
    cancel_xy: tuple[int, int]
    buy_xy: tuple[int, int]
    preview_roi: tuple[int, int, int, int]
    title_roi: tuple[int, int, int, int]


class ShopBulkBuyVision:
    """Visual detector for grocery item cards, purchase quantity modal, and reward overlay."""

    def __init__(self, image_root: Path | None = None) -> None:
        base_dir = (image_root or RESOURCE) / "image" / "exploration"
        self._templates: dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]] = {}
        missing: list[str] = []
        for key in ITEM_ORDER:
            tpl_path = base_dir / f"shop_{key}_icon.png"
            if not tpl_path.is_file():
                missing.append(str(tpl_path))
                continue
            raw = cv2.imdecode(np.fromfile(str(tpl_path), dtype=np.uint8), cv2.IMREAD_UNCHANGED)
            if raw is None or raw.ndim != 3 or raw.shape[2] != 4:
                missing.append(f"{tpl_path}(invalid)")
                continue
            bgr = np.ascontiguousarray(raw[:, :, :3])
            alpha = np.ascontiguousarray(raw[:, :, 3])
            mask3 = np.ascontiguousarray(cv2.merge([alpha, alpha, alpha]))
            self._templates[key] = (bgr, alpha, mask3)
        self.ready = len(self._templates) == len(ITEM_ORDER) and not missing

    @staticmethod
    def _detect_card_footers(frame: np.ndarray) -> list[tuple[int, int, int, int]]:
        b = frame[:, :, 0].astype(np.int16)
        g = frame[:, :, 1].astype(np.int16)
        r = frame[:, :, 2].astype(np.int16)
        footer_mask = (
            (r >= 45)
            & (r <= 82)
            & (g >= 45)
            & (g <= 82)
            & (b >= 42)
            & (b <= 80)
            & (np.abs(r - g) < 15)
            & (np.abs(r - b) < 16)
        )
        num_labels, _, stats, _ = cv2.connectedComponentsWithStats(footer_mask.astype(np.uint8))
        footers: list[tuple[int, int, int, int]] = []
        for idx in range(1, num_labels):
            fx, fy, fw, fh, area = (int(v) for v in stats[idx])
            if 105 <= fw <= 245 and 28 <= fh <= 80 and area >= 2200:
                footers.append((fx, fy, fw, fh))
        footers.sort(key=lambda c: (c[1] // 80, c[0]))
        return footers

    def _score_roi_bgr(
        self, roi: np.ndarray, scales: tuple[float, ...]
    ) -> dict[str, tuple[float, tuple[int, int], tuple[int, int]]]:
        """Return `{item_key: (best_score, center_xy_in_roi, (tw, th))}` using BGR matching."""
        rh, rw = roi.shape[:2]
        out: dict[str, tuple[float, tuple[int, int], tuple[int, int]]] = {}
        for key in ITEM_ORDER:
            tpl_bgr, _, _ = self._templates[key]
            bh, bw = tpl_bgr.shape[:2]
            best_score = -1.0
            best_center = (rw // 2, rh // 2)
            best_wh = (bw, bh)
            for s in scales:
                tw = max(12, int(round(bw * s)))
                th = max(12, int(round(bh * s)))
                if tw >= rw or th >= rh:
                    continue
                interp = cv2.INTER_AREA if s < 1.0 else cv2.INTER_LINEAR
                rt = cv2.resize(tpl_bgr, (tw, th), interpolation=interp)
                res = cv2.matchTemplate(roi, rt, cv2.TM_CCOEFF_NORMED)
                res = np.nan_to_num(res, nan=-1.0, posinf=-1.0, neginf=-1.0)
                _, mv, _, ml = cv2.minMaxLoc(res)
                mv_f = float(mv)
                if mv_f > best_score:
                    best_score = mv_f
                    best_center = (int(ml[0]) + tw // 2, int(ml[1]) + th // 2)
                    best_wh = (tw, th)
            out[key] = (best_score, best_center, best_wh)
        return out

    def find_item_card(self, frame: np.ndarray | None, item_key: str) -> CardMatch | None:
        if (
            not self.ready
            or item_key not in self._templates
            or frame is None
            or getattr(frame, "ndim", 0) != 3
            or frame.shape[2] < 3
        ):
            return None

        fh, fw_img = frame.shape[:2]
        footers = self._detect_card_footers(frame)
        median_fw = float(np.median([c[2] for c in footers])) if footers else 150.4

        best_match: CardMatch | None = None
        for fx, fy, fw, _ in footers:
            eff_fw = min(float(fw), median_fw * 1.06)
            by0 = max(0, fy - int(round(0.95 * eff_fw)))
            by1 = min(fh, max(by0 + 16, fy - int(round(0.14 * eff_fw))))
            bx0 = max(0, fx + int(round(0.05 * eff_fw)))
            bx1 = min(fw_img, max(bx0 + 16, fx + int(round(0.95 * eff_fw))))
            if by1 - by0 < 40 or bx1 - bx0 < 40:
                continue
            card_roi = frame[by0:by1, bx0:bx1, :3]
            sold_out = float(card_roi.mean()) < 162.0

            base_s = eff_fw / 150.4
            scales = (0.88 * base_s, 0.95 * base_s, 1.00 * base_s, 1.08 * base_s)
            scores = self._score_roi_bgr(card_roi, scales)
            target_score, _, _ = scores[item_key]
            other_best = max(scores[k][0] for k in ITEM_ORDER if k != item_key)
            if target_score >= 0.76 and (target_score - other_best) >= 0.15:
                card_cx = min(fw_img - 1, max(0, fx + int(round(eff_fw)) // 2))
                card_cy = min(fh - 1, max(0, (by0 + fy) // 2))
                if best_match is None or target_score > best_match.score:
                    best_match = CardMatch(
                        item_key=item_key,
                        center_xy=(card_cx, card_cy),
                        score=target_score,
                        sold_out=sold_out,
                    )

        if best_match is not None:
            return best_match

        # Fallback: direct multi-scale grid search in case yellow highlight border merged the footer
        gx0 = max(0, int(round(fw_img * 0.06)))
        gx1 = min(fw_img, int(round(fw_img * 0.96)))
        gy0 = max(0, int(round(fh * 0.10)))
        gy1 = min(fh, int(round(fh * 0.92)))
        grid_roi = frame[gy0:gy1, gx0:gx1, :3]
        if grid_roi.shape[0] < 60 or grid_roi.shape[1] < 60:
            return None

        target_scores = self._score_roi_bgr(grid_roi, (0.80, 0.90, 1.00, 1.10, 1.25))
        t_score, (tcx, tcy), (tw, th) = target_scores[item_key]
        if t_score < 0.76:
            return None

        px0 = max(0, tcx - tw // 2 - 8)
        px1 = min(grid_roi.shape[1], tcx + tw // 2 + 8)
        py0 = max(0, tcy - th // 2 - 8)
        py1 = min(grid_roi.shape[0], tcy + th // 2 + 8)
        local_patch = grid_roi[py0:py1, px0:px1]
        local_scores = self._score_roi_bgr(local_patch, (0.95, 1.00, 1.05))
        other_best = max(local_scores[k][0] for k in ITEM_ORDER if k != item_key)
        if (t_score - other_best) < 0.15:
            return None

        sold_out = float(local_patch.mean()) < 162.0
        return CardMatch(
            item_key=item_key,
            center_xy=(gx0 + tcx, gy0 + tcy),
            score=t_score,
            sold_out=sold_out,
        )

    @staticmethod
    def detect_purchase_modal(frame: np.ndarray | None) -> PurchaseModal | None:
        if frame is None or getattr(frame, "ndim", 0) != 3 or frame.shape[2] < 3:
            return None
        b = frame[:, :, 0].astype(np.int16)
        g = frame[:, :, 1].astype(np.int16)
        r = frame[:, :, 2].astype(np.int16)
        cream = (r > 222) & (g > 218) & (b > 198) & (np.abs(r - g) < 16) & ((r - b) >= 8) & ((r - b) <= 42)
        num_labels, _, stats, _ = cv2.connectedComponentsWithStats(cream.astype(np.uint8))
        if num_labels <= 1:
            return None

        fh, fw_img = frame.shape[:2]
        best_bbox: tuple[int, int, int, int] | None = None
        best_area = 0
        for idx in range(1, num_labels):
            x0, y0, mw, mh, area = (int(v) for v in stats[idx])
            if not (450 <= mw <= 1050 and 260 <= mh <= 650):
                continue
            aspect = float(mw) / float(max(1, mh))
            if not (1.45 <= aspect <= 1.98):
                continue
            if area > best_area:
                best_area = area
                best_bbox = (x0, y0, mw, mh)

        if best_bbox is None:
            return None

        x0, y0, mw, mh = best_bbox
        cancel_xy = (int(round(x0 + 0.313 * mw)), int(round(y0 + 0.902 * mh)))
        buy_xy = (int(round(x0 + 0.696 * mw)), int(round(y0 + 0.902 * mh)))

        for cx, cy in (cancel_xy, buy_xy):
            hw = max(12, int(round(0.08 * mw)))
            hh = max(8, int(round(0.04 * mh)))
            bx0, bx1 = max(0, cx - hw), min(fw_img, cx + hw)
            by0, by1 = max(0, cy - hh), min(fh, cy + hh)
            patch = frame[by0:by1, bx0:bx1, :3]
            if patch.size == 0:
                return None
            dark_ratio = float(((patch[:, :, 0] < 85) & (patch[:, :, 1] < 85) & (patch[:, :, 2] < 85)).mean())
            if dark_ratio < 0.45:
                return None

        return PurchaseModal(
            bbox=best_bbox,
            slider_left_xy=(int(round(x0 + 0.558 * mw)), int(round(y0 + 0.552 * mh))),
            slider_right_xy=(int(round(x0 + 0.832 * mw)), int(round(y0 + 0.552 * mh))),
            plus_btn_xy=(int(round(x0 + 0.880 * mw)), int(round(y0 + 0.552 * mh))),
            cancel_xy=cancel_xy,
            buy_xy=buy_xy,
            preview_roi=(
                max(0, int(round(x0 + 0.04 * mw))),
                max(0, int(round(y0 + 0.18 * mh))),
                max(20, int(round(0.32 * mw))),
                max(20, int(round(0.56 * mh))),
            ),
            title_roi=(
                max(0, int(round(x0 + 0.35 * mw))),
                max(0, int(round(y0 + 0.02 * mh))),
                max(20, int(round(0.35 * mw))),
                max(20, int(round(0.22 * mh))),
            ),
        )

    @staticmethod
    def is_slider_at_max(frame: np.ndarray | None, modal: PurchaseModal) -> bool:
        if frame is None or getattr(frame, "ndim", 0) != 3 or frame.shape[2] < 3:
            return False
        fh, fw_img = frame.shape[:2]
        x0, y0, mw, mh = modal.bbox

        sx0 = max(0, int(round(x0 + 0.74 * mw)))
        sx1 = min(fw_img, int(round(x0 + 0.83 * mw)))
        sy0 = max(0, int(round(y0 + 0.51 * mh)))
        sy1 = min(fh, int(round(y0 + 0.59 * mh)))
        bar = frame[sy0:sy1, sx0:sx1, :3]
        if bar.size > 0:
            sb = bar[:, :, 0].astype(np.int16)
            sg = bar[:, :, 1].astype(np.int16)
            sr = bar[:, :, 2].astype(np.int16)
            yel_ratio = float(((sr > 210) & (sg > 170) & (sb < 140) & ((sr - sb) > 80)).mean())
            if yel_ratio >= 0.16:
                return True

        px0 = max(0, int(round(x0 + 0.855 * mw)))
        px1 = min(fw_img, int(round(x0 + 0.905 * mw)))
        py0 = max(0, int(round(y0 + 0.52 * mh)))
        py1 = min(fh, int(round(y0 + 0.58 * mh)))
        plus = frame[py0:py1, px0:px1, :3]
        if plus.size > 0:
            dark_ratio = float(((plus[:, :, 0] < 80) & (plus[:, :, 1] < 80) & (plus[:, :, 2] < 80)).mean())
            if dark_ratio < 0.08:
                return True

        return False

    def verify_modal_item(
        self,
        frame: np.ndarray | None,
        modal: PurchaseModal,
        item_key: str,
        runtime=None,
    ) -> bool:
        if (
            not self.ready
            or item_key not in self._templates
            or frame is None
            or getattr(frame, "ndim", 0) != 3
        ):
            return False

        px, py, pw, ph = modal.preview_roi
        fh, fw_img = frame.shape[:2]
        preview = frame[max(0, py) : min(fh, py + ph), max(0, px) : min(fw_img, px + pw), :3]
        if preview.shape[0] >= 24 and preview.shape[1] >= 24:
            scores: dict[str, float] = {}
            for key in ITEM_ORDER:
                tpl_bgr, alpha, _ = self._templates[key]
                bh, bw = tpl_bgr.shape[:2]
                best = 0.0
                for s in np.linspace(0.85, 1.45, 13):
                    tw = max(12, int(round(bw * float(s))))
                    th = max(12, int(round(bh * float(s))))
                    if tw >= preview.shape[1] or th >= preview.shape[0]:
                        continue
                    interp = cv2.INTER_AREA if s < 1.0 else cv2.INTER_LINEAR
                    rt = cv2.resize(tpl_bgr, (tw, th), interpolation=interp)
                    rm = (cv2.resize(alpha, (tw, th), interpolation=cv2.INTER_NEAREST) >= 128).astype(np.uint8) * 255
                    rm3 = cv2.merge([rm, rm, rm])
                    cc_map = cv2.matchTemplate(preview, rt, cv2.TM_CCOEFF_NORMED, mask=rm3)
                    cc_map = np.nan_to_num(cc_map, nan=0.0, posinf=0.0, neginf=0.0)
                    _, cc_val, _, max_loc = cv2.minMaxLoc(cc_map)
                    lx, ly = int(max_loc[0]), int(max_loc[1])
                    patch = preview[ly : ly + th, lx : lx + tw]
                    sq_map = cv2.matchTemplate(patch, rt, cv2.TM_SQDIFF_NORMED, mask=rm3)
                    sq_val = 1.0 - float(np.nan_to_num(sq_map[0, 0], nan=1.0, posinf=1.0, neginf=1.0))
                    combined = min(float(cc_val), sq_val)
                    if combined > best:
                        best = combined
                scores[key] = best

            target_score = scores[item_key]
            best_other = max(scores[k] for k in ITEM_ORDER if k != item_key)
            if target_score >= 0.72 and (target_score - best_other) >= 0.08:
                return True

        if runtime is not None and callable(getattr(runtime, "find_text", None)):
            if runtime.find_text(ITEM_OCR_NAMES[item_key], roi=modal.title_roi, frame=frame, ignore_case=True) is not None:
                return True

        return False

    @staticmethod
    def is_reward_overlay(frame: np.ndarray | None, cooking_vision=None, runtime=None) -> bool:
        if frame is None or getattr(frame, "ndim", 0) != 3 or frame.shape[2] < 3:
            return False

        fh, fw = frame.shape[:2]
        if cooking_vision is None:
            try:
                cooking_vision = CookingVision()
            except Exception:
                cooking_vision = None

        if cooking_vision is not None and getattr(cooking_vision, "reward_ready", False):
            chk = frame
            if fh != 720 and fh > 0:
                new_w = max(320, int(round(fw * (720.0 / float(fh)))))
                chk = cv2.resize(
                    frame[:, :, :3],
                    (new_w, 720),
                    interpolation=cv2.INTER_AREA if fh > 720 else cv2.INTER_LINEAR,
                )
            if cooking_vision.detect_reward(chk) is not None or cooking_vision.detect_reward_title(chk) is not None:
                return True

        # Structural fallback: darkened backdrop + golden top banner + bottom cream prompt
        top_banner = frame[int(fh * 0.14) : int(fh * 0.23), int(fw * 0.42) : int(fw * 0.68), :3]
        bottom_prompt = frame[int(fh * 0.89) : int(fh * 0.96), int(fw * 0.40) : int(fw * 0.60), :3]
        corners = frame[0 : max(8, int(fh * 0.08)), 0 : max(8, int(fw * 0.08)), :3]
        if top_banner.size > 0 and bottom_prompt.size > 0 and corners.size > 0:
            dark_bg = float(corners.mean()) < 105.0
            tb = top_banner[:, :, 0].astype(np.int16)
            tg = top_banner[:, :, 1].astype(np.int16)
            tr = top_banner[:, :, 2].astype(np.int16)
            gold_ratio = float(((tr > 205) & (tg > 180) & (tb < 150) & ((tr - tb) > 75)).mean())
            bp = bottom_prompt
            cream_ratio = float(((bp[:, :, 2] > 180) & (bp[:, :, 1] > 175) & (bp[:, :, 0] > 155)).mean())
            if dark_bg and gold_ratio >= 0.025 and cream_ratio >= 0.015:
                return True

        if runtime is not None and callable(getattr(runtime, "find_text", None)):
            if runtime.find_text(REWARD_OVERLAY_KEYWORDS, roi=(260, 80, 760, 620), frame=frame, ignore_case=True) is not None:
                return True

        return False


def _parse_shop_params(params: dict[str, Any]) -> tuple[list[str], int]:
    raw_items = params.get("items")
    selected: list[str] = []
    if isinstance(raw_items, dict):
        selected = [k for k in ITEM_ORDER if bool(raw_items.get(k, False))]
    elif isinstance(raw_items, (list, tuple)):
        selected = [k for k in ITEM_ORDER if k in raw_items]
    elif not params.get("from_ui", False):
        selected = list(ITEM_ORDER)

    if bool(params.get("use_custom_loops", False)):
        raw_loops = params.get("custom_loops", 10)
    else:
        raw_loops = params.get("loops", 10)
    try:
        loops = int(str(raw_loops).strip())
    except (TypeError, ValueError):
        loops = 10
    loops = max(1, min(999, loops))
    return (selected, loops)


@dataclass(frozen=True)
class ShopBulkBuyResult:
    succeeded: bool
    loops: int
    total_deals: int
    counts: dict[str, int]


def run_shop_bulk_buy(
    runtime: Runtime,
    params: dict[str, Any],
    *,
    vision: ShopBulkBuyVision | None = None,
    cooking_vision=None,
) -> ShopBulkBuyResult:
    """Execute the bulk grocery purchase state machine on `runtime`."""
    vision = vision or ShopBulkBuyVision()
    if not vision.ready:
        runtime.log("缺少商店批量购买食材模板（resource/image/exploration/shop_*_icon.png），任务无法启动。")
        return ShopBulkBuyResult(False, 0, 0, {})

    selected_items, loops = _parse_shop_params(params or {})
    if not selected_items:
        runtime.log("未勾选任何要购买的食材（肉 / 蛋 / 奶），商店批量购买安全结束。")
        return ShopBulkBuyResult(True, loops, 0, {})

    items_cn = "、".join(ITEM_CN_NAME[k] for k in selected_items)
    runtime.log(f"商店批量购买食材已启动：将依次购买【{items_cn}】，每种循环 {loops} 次（单次拉满 10 份）。")

    # 1. Clean up any residual reward overlay or purchase modal from an earlier run
    frame = runtime.capture()
    for _ in range(3):
        if runtime.stopped:
            return ShopBulkBuyResult(False, loops, 0, {k: 0 for k in selected_items})
        if vision.is_reward_overlay(frame, cooking_vision=cooking_vision, runtime=runtime):
            runtime.log("检测到残留「获得物品」结算画面，先点击关闭。", detail=True)
            runtime.click(SAFE_DISMISS_XY[0], SAFE_DISMISS_XY[1], post_delay=0.50)
            frame = runtime.capture()
            continue
        leftover_modal = vision.detect_purchase_modal(frame)
        if leftover_modal is not None:
            runtime.log("检测到残留「购买物品」弹窗，先点击「取消」回到商店。", detail=True)
            runtime.click(leftover_modal.cancel_xy[0], leftover_modal.cancel_xy[1], post_delay=0.45)
            frame = runtime.capture()
            continue
        break

    # 2. Confirm grocery shop is visible (or switch to 杂货小物 tab if visible in top bar)
    any_visible = any(vision.find_item_card(frame, k) is not None for k in selected_items)
    if not any_visible:
        tab_hit = runtime.find_text(GROCERY_TAB_KEYWORDS, roi=(80, 0, 1120, 145), frame=frame, ignore_case=True)
        if tab_hit is not None:
            runtime.log("检测到顶栏「杂货小物」页签，自动切换前往。", detail=True)
            runtime.click_box(tab_hit.box, post_delay=0.55)
            frame = runtime.capture()
            any_visible = any(vision.find_item_card(frame, k) is not None for k in selected_items)

        if not any_visible:
            shop_tab = runtime.find_text(SHOP_TAB_KEYWORDS, roi=(80, 0, 1120, 145), frame=frame, ignore_case=True)
            if shop_tab is None:
                runtime.log("未检测到杂货商店界面，请先在游戏内打开商店「杂货小物」页面后再运行。")
                return ShopBulkBuyResult(False, loops, 0, {k: 0 for k in selected_items})

    completed_counts: dict[str, int] = {k: 0 for k in selected_items}
    aborted_insufficient = False

    for item_key in selected_items:
        if runtime.stopped or aborted_insufficient:
            break
        item_name = ITEM_CN_NAME[item_key]
        scrolled_once = False
        need_modal_verify = True

        for round_idx in range(1, loops + 1):
            if runtime.stopped:
                break

            frame = runtime.capture()
            card = vision.find_item_card(frame, item_key)
            if card is None and not scrolled_once:
                scrolled_once = True
                need_modal_verify = True
                runtime.log(f"当前视野未找到「{item_name}」商品卡片，向下滚动一次查找。", detail=True)
                runtime.scroll(640, 380, dy=-240, steps=3, post_delay=0.45)
                frame = runtime.capture()
                card = vision.find_item_card(frame, item_key)

            if card is None:
                runtime.log(f"未在商店页面识别到「{item_name}」商品卡片，跳过该项。")
                break
            if card.sold_out:
                runtime.log(f"检测到「{item_name}」已售罄，跳过该项。")
                break

            # Open purchase modal
            runtime.click(card.center_xy[0], card.center_xy[1], post_delay=0.35)
            modal: PurchaseModal | None = None
            modal_frame = None
            modal_deadline = task_time.monotonic() + 2.8
            retried_open = False
            while not runtime.stopped:
                chk = runtime.capture()
                m = vision.detect_purchase_modal(chk)
                if m is not None:
                    modal = m
                    modal_frame = chk
                    break
                now_m = task_time.monotonic()
                if not retried_open and (modal_deadline - now_m) <= 1.6:
                    retried_open = True
                    runtime.click(card.center_xy[0], card.center_xy[1], post_delay=0.30)
                if now_m >= modal_deadline:
                    break
                runtime.sleep(0.20)

            if modal is None or modal_frame is None:
                runtime.log(f"点击「{item_name}」后未弹出购买窗口（第 {round_idx}/{loops} 次），跳过该项。")
                break

            # Anti-misbuy guard on first open or after scroll
            if need_modal_verify:
                if not vision.verify_modal_item(modal_frame, modal, item_key, runtime=runtime):
                    runtime.click(modal.cancel_xy[0], modal.cancel_xy[1], post_delay=0.40)
                    runtime.log(f"弹窗校验失败：识别到的商品并非「{item_name}」，为防误买已取消弹窗并跳过该项。")
                    break
                need_modal_verify = False

            # Drag slider to max (10) and verify
            runtime.swipe(
                modal.slider_left_xy[0],
                modal.slider_left_xy[1],
                modal.slider_right_xy[0],
                modal.slider_right_xy[1],
                duration_ms=120,
                end_hold_ms=60,
                post_delay=0.12,
            )
            slider_frame = runtime.capture()
            if not vision.is_slider_at_max(slider_frame, modal):
                runtime.click(modal.slider_right_xy[0], modal.slider_right_xy[1], post_delay=0.10)
                runtime.swipe(
                    modal.slider_left_xy[0],
                    modal.slider_left_xy[1],
                    modal.slider_right_xy[0],
                    modal.slider_right_xy[1],
                    duration_ms=120,
                    end_hold_ms=60,
                    post_delay=0.12,
                )

            # Click Buy button and wait for modal close or reward screen
            runtime.click(modal.buy_xy[0], modal.buy_xy[1], post_delay=0.25)
            buy_deadline = task_time.monotonic() + 3.5
            retried_buy = False
            saw_reward = False
            purchase_settled = False
            while not runtime.stopped:
                chk = runtime.capture()
                if vision.is_reward_overlay(chk, cooking_vision=cooking_vision, runtime=runtime):
                    saw_reward = True
                    purchase_settled = True
                    break
                still_modal = vision.detect_purchase_modal(chk)
                if still_modal is None:
                    purchase_settled = True
                    break
                now_b = task_time.monotonic()
                if not retried_buy and (buy_deadline - now_b) <= 2.1:
                    retried_buy = True
                    runtime.click(still_modal.buy_xy[0], still_modal.buy_xy[1], post_delay=0.20)
                if now_b >= buy_deadline:
                    runtime.click(still_modal.cancel_xy[0], still_modal.cancel_xy[1], post_delay=0.35)
                    aborted_insufficient = True
                    break
                runtime.sleep(0.18)

            if aborted_insufficient:
                runtime.log(f"购买「{item_name}」第 {round_idx} 次点击「购买」后未能成交（可能金币不足或限购），已安全停止。")
                break

            if not purchase_settled:
                break

            # Dismiss "获得物品" overlay and confirm shop grid is back
            dismiss_deadline = task_time.monotonic() + 3.0
            while not runtime.stopped and task_time.monotonic() < dismiss_deadline:
                chk = runtime.capture()
                if vision.is_reward_overlay(chk, cooking_vision=cooking_vision, runtime=runtime):
                    saw_reward = True
                    runtime.click(SAFE_DISMISS_XY[0], SAFE_DISMISS_XY[1], post_delay=0.32)
                    continue
                if vision.find_item_card(chk, item_key) is not None:
                    break
                if saw_reward:
                    runtime.sleep(0.18)
                else:
                    runtime.click(SAFE_DISMISS_XY[0], SAFE_DISMISS_XY[1], post_delay=0.25)

            completed_counts[item_key] += 1
            if round_idx % 5 == 0 or round_idx == loops:
                runtime.log(f"【{item_name}】已购买 {round_idx}/{loops} 次。")

    total_deals = sum(completed_counts.values())
    parts = [f"{ITEM_CN_NAME[k]} ×{completed_counts[k]} 次" for k in selected_items]
    summary = "、".join(parts)
    if runtime.stopped:
        runtime.log(f"商店批量购买已手动停止：{summary}（共成交 {total_deals} 次）。")
        return ShopBulkBuyResult(False, loops, total_deals, completed_counts)
    runtime.log(f"商店批量购买完成：{summary}（共成交 {total_deals} 次）。")
    return ShopBulkBuyResult(True, loops, total_deals, completed_counts)


@agent_action("maapetit.shop_bulk_buy")
class ShopBulkBuyAction(CustomAction):
    """Standalone bulk grocery purchase loop for 《星布谷地》."""

    def run(self, context, argv):
        params = parse_custom_param(getattr(argv, "custom_action_param", None), "商店批量购买参数")
        runtime = Runtime(context, allow_background=True)
        vision = ShopBulkBuyVision()
        result = run_shop_bulk_buy(runtime, params, vision=vision)

        record_task_metrics(
            loops=result.loops,
            total_deals=result.total_deals,
            meat_deals=result.counts.get("meat", 0),
            egg_deals=result.counts.get("egg", 0),
            milk_deals=result.counts.get("milk", 0),
        )
        return result.succeeded
