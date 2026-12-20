"""The experimental path is local to pond casts and must never disable the original matcher."""
import json
from pathlib import Path
from unittest.mock import Mock, call, patch

import numpy as np
import pytest

from maapetit.agent import fishing_shared as fs
from maapetit.agent import fishing_vision as fv
from maapetit.agent.fishing_bite import BiteProbe

ROOT = Path(__file__).resolve().parents[1]


def test_switch_is_pond_only_and_defaults_off():
    cfg = json.loads((ROOT / "tasks/Fishing.json").read_text(encoding="utf-8"))
    pipeline = json.loads((ROOT / "resource/pipeline/common.json").read_text(encoding="utf-8"))
    key, node = "InlandLakeFishing_FastBite", "MaaPetit_InlandLakeFishing"
    assert [t["entry"] for t in cfg["task"] if key in t.get("option", [])] == [node]
    assert pipeline[node]["custom_action_param"]["fast_bite"] is False
    switch = cfg["option"][key]
    assert switch["type"] == "switch" and switch["default_case"] == "No"
    assert {c["name"]: c["pipeline_override"][node]["custom_action_param"]["fast_bite"]
            for c in switch["cases"]} == {"Yes": True, "No": False}


@pytest.mark.parametrize("fast,center", [(False, (400, 320)), (True, None), (True, (-1, 200))])
def test_disabled_or_missing_target_always_uses_original_call(fast, center):
    vision = fv.FishingVision()
    probe = BiteProbe(fast, center)
    frame = object()
    with patch.object(vision, "detect_bite", return_value=None) as detect:
        for t in (1.0, 1.06, 1.12):
            assert probe.detect(vision, frame, t) is None
        assert detect.call_args_list == [call(frame)] * 3
    assert "局部=0 原范围=3" in probe.summary(2, "BiteTimeout")


@pytest.mark.parametrize("x,y", [(530, 300), (82, 43), (1160, 610)])
def test_fast_hit_matches_original_in_full_frame_coordinates(x, y):
    vision = fv.FishingVision()
    frame = np.zeros((720, 1280, 3), dtype=np.uint8)
    icon = dict(vision._bite_templates)[1.0]
    h, w = icon.shape[:2]
    frame[y:y+h, x:x+w] = icon
    expected = vision.detect_bite(frame)
    assert expected is not None
    probe = BiteProbe(True, (x + 10, y + 45))
    hit = probe.detect(vision, frame, 1.0)
    assert hit is not None and hit.box == expected.box and hit.scale == expected.scale
    assert "局部=1 原范围=0 命中=局部" in probe.summary(3, "BiteDetected")


def test_stale_target_periodically_falls_back_on_the_same_frame():
    vision = fv.FishingVision()
    probe = BiteProbe(True, (320, 330))
    frame = np.zeros((720, 1280, 3), dtype=np.uint8)
    assert probe.detect(vision, frame, 1.0) is None
    icon = dict(vision._bite_templates)[1.0]
    h, w = icon.shape[:2]
    frame[300:300+h, 800:800+w] = icon
    assert probe.detect(vision, frame, 1.08) is None
    assert probe.detect(vision, frame, 1.21) is not None
    assert "局部=3 原范围=2 命中=原范围" in probe.summary(1, "BiteDetected")


@pytest.mark.parametrize("fast", [False, True])
def test_per_cast_summary_after_reel_not_before_hold(fast):
    runtime = Mock(stopped=False)
    frame = np.zeros((720, 1280, 3), dtype=np.uint8)
    runtime.capture.return_value = frame
    vision = fv.FishingVision()
    detector = Mock()
    detector.detect.return_value = None
    probe = BiteProbe(fast, (500, 400))
    logs = []
    runtime.log.side_effect = lambda text, **kw: logs.append(text)

    def reel(*args, **kwargs):
        assert not any("[咬钩性能]" in m for m in logs)
        return fv.ReelResult("caught", 0, False, first_hold_at=1.025)

    with (
        patch.object(fs, "confirm_cast_entered", return_value=fs.CastConfirmed(frame)),
        patch.object(vision, "detect_bite", return_value=fv.BiteHit(1.0, 0.9, 0.9, (500, 350, 20, 20))),
        patch("maapetit.agent.fishing_bite.perf_counter", side_effect=[1.0, 1.010, 3.025]),
        patch.object(fv, "run_reel_loop", side_effect=reel),
        patch.object(fs, "settle_catch_outcome", return_value=fs.CastCaught()),
    ):
        result = fs.finish_cast_and_reel(
            runtime, Mock(), vision, detector, Mock(), bite_probe=probe,
            policy=fs.CastReelPolicy("", "", "", fv.RED_LINE_ROI),
            bite_timeout=10, reel_timeout=10, record_harvest=True, cast_idx=7,
        )
    assert isinstance(result, fs.CastCaught)
    summaries = [m for m in logs if "[咬钩性能]" in m]
    assert len(summaries) == 1
    assert ("模式=快速" if fast else "模式=原版") in summaries[0]
    assert "识别耗时P50/P95=10.0/10.0ms" in summaries[0]
    assert "命中至首次按下=15.0ms 按下至收线结束=2.00s" in summaries[0]
