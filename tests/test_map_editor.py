"""Offline integration tests for the editor, without any game input."""
import json

import pytest

from maapetit.map_editor.source import sample
from maapetit.map_editor.terrain import inspect_design, paint
from maapetit.map_editor.workspace import fresh, patch, refresh, request, simulate
from maapetit.mcp import map_editor, server


def draw(doc, *operations):
    patch(doc, paint(doc, list(operations)))


def test_hill_and_lower_support():
    doc = fresh(sample(10, 10))
    for r, z in [(2, 2), (1, 5), (0, 8)]:
        draw(doc, dict(tool="flatten", rect=[5-r, 5-r, 5+r, 5+r], level=z))
    assert inspect_design(doc)["errors"] == {}
    assert simulate(doc)["count"] == 25
    draw(doc, dict(tool="lower", cells=[44]))
    assert inspect_design(doc)["errors"]["55"] == "support"
    with pytest.raises(ValueError, match="blocked"):
        simulate(doc)


def test_waterfall_and_stroke_height():
    doc = fresh(sample(10, 10))
    draw(doc, dict(tool="raise", rect=[2, 2, 6, 4]), dict(tool="water", cells=[43, 44, 45, 55]))
    assert "55" not in doc["cells"]
    assert not inspect_design(doc)["errors"]
    draw(doc, dict(tool="lower", cells=[42]))
    assert "caps" in inspect_design(doc)["errors"].values()
    draw(doc, dict(tool="raise", cells=[42, 42]), dict(tool="raise", cells=[54]))
    assert "downstream" in inspect_design(doc)["errors"].values()


def test_constraints_and_revision(tmp_path):
    doc = request("get", {}, tmp_path)
    with pytest.raises(ValueError, match="stale"):
        request("region", {"revision": "old", "rect": [2, 2, 5, 5]}, tmp_path)
    doc = request("region", {"revision": doc["revision"], "rect": [2, 2, 5, 5]}, tmp_path)
    with pytest.raises(ValueError, match="outside_selection"):
        paint(doc, [dict(tool="water", cells=[0])])
    draw(doc, dict(tool="protect", rect=[3, 3, 3, 3]))
    with pytest.raises(ValueError, match="protected"):
        draw(doc, dict(tool="water", rect=[2, 2, 5, 5]))
    assert len(doc["cells"]) == 1
    with pytest.raises(ValueError):
        request("save", {"revision": doc["revision"], "name": "../outside"}, tmp_path)


def test_sync_conflicts_are_not_overwritten():
    doc = fresh(sample(10, 10))
    draw(doc, dict(tool="raise", cells=[33]))
    new = sample(10, 10)
    new["elevations"][33] = 60
    refresh(doc, new)
    assert doc["cells"]["33"][0] == 1
    assert inspect_design(doc)["errors"]["33"] == "conflict"
    with pytest.raises(ValueError, match="wrong_island"):
        refresh(doc, sample(8, 8))


def test_pond_anchor_requires_a_distinct_match():
    import cv2
    import numpy as np

    from maapetit.map_editor.pond_anchor import locate_pond_cell

    width, height = 40, 20
    frame = np.full((720, 1080, 3), 100, dtype=np.uint8)
    heights: list[int | None] = [None]*(width*height)
    for y in range(10):
        for x in range(14):
            wet = (x < 4 and 1 <= y < 8) or (x <= 9 and 6 <= y < 8)
            heights[(y+4)*width+x+2] = 60 if wet else 120
            if wet:
                # Approximate the measured pitch by hand; each disk is wider than the sample blur.
                cv2.circle(frame, (545+61*(x-6), 381+61*(y-5)), 24, (160, 92, 152), -1)

    assert locate_pond_cell(frame, (545, 381), heights, width, height) == (8, 9, 0)
    assert locate_pond_cell(frame, (545, 442), heights, width, height) == (8, 10, 0)

    reverse = np.full_like(frame, 180)
    reverse_heights = [120 if value is None else value for value in heights]
    # These rows describe the reverse view's grid as measured on screen.
    for dy, py in zip(range(-5, 5), (138, 184, 232, 283, 335, 390, 447, 507, 570, 636)):
        for dx in range(-6, 8):
            if reverse_heights[(9-dy)*width+8-dx] == 60:
                px = round(528 + (60 + 1.3*dy)*dx)
                cv2.circle(reverse, (px, py), 24, (178, 113, 106) if dy < 0 else (181, 144, 183), -1)

    assert locate_pond_cell(reverse, (528, 390), reverse_heights, width, height) == (8, 9, 2)
    assert locate_pond_cell(reverse, (528, 448), reverse_heights, width, height) != (8, 9, 2)
    for y in range(4, 14):
        heights[y*width+20:y*width+34] = heights[y*width+2:y*width+16]
    assert locate_pond_cell(frame, (545, 381), heights, width, height) is None
    for y in range(5, 15):
        reverse_heights[y*width+19:y*width+33] = reverse_heights[y*width+1:y*width+15]
    assert locate_pond_cell(reverse, (528, 390), reverse_heights, width, height) is None


def test_game_trial_is_revision_bound_and_not_a_workspace_action(tmp_path):
    from maapetit.map_editor.live_trial import test_raise as trial_raise

    doc = request("get", {}, tmp_path)
    with pytest.raises(ValueError, match="stale"):
        trial_raise(tmp_path, "old")
    with pytest.raises(ValueError, match="trial_plan"):
        trial_raise(tmp_path, doc["revision"])
    with pytest.raises(ValueError, match="invalid_action"):
        request("trial_raise", {"revision": doc["revision"]}, tmp_path)
    assert not (tmp_path/"live-trial.json").exists()


def test_mcp_preview_accept_undo_save_and_reopen(tmp_path, monkeypatch):
    monkeypatch.setenv("MAAPETIT_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(map_editor, "ENABLED", False)
    assert "map_propose" not in server.tools()
    monkeypatch.setattr(map_editor, "ENABLED", True)

    def call(tool, **args):
        reply = server.handle({"method": "tools/call", "params": {"name": tool, "arguments": args}})
        assert not reply["isError"], reply
        return json.loads(reply["content"][0]["text"])

    rev = call("map_read")["revision"]
    proposal = dict(revision=rev, id="lake", ops=[dict(tool="water", rect=[3, 4, 5, 7])])
    assert call("map_propose", **proposal)["changed"] == 12
    assert request("get", {})["cells"] == {}
    assert request("preview", proposal)["report"]["changes"] == 12
    doc = request("accept", proposal)
    assert call("map_propose", **proposal) == {"accepted": True}
    assert call("map_diff", revision=doc["revision"])["count"] == 12
    request("save", dict(revision=doc["revision"], name="Lake"))
    undo = request("undo", {"revision": doc["revision"]})
    assert not undo["cells"]
    restored = request("redo", {"revision": undo["revision"]})
    assert restored["cells"] == doc["cells"]
    reopened = request("open", dict(revision=restored["revision"], name="Lake"))
    assert reopened["cells"] == doc["cells"]


def test_executor_reconciles_interrupted_stroke_without_duplicate_click(tmp_path):
    from maapetit.map_editor.execution import Approval, Observation, advance

    doc = fresh(sample(32, 16))
    draw(doc, dict(tool="raise", cells=[47, 48]))
    doc["source"] = "island"
    approval = Approval("island", doc["version"], doc["revision"], tuple(doc["region"]))

    class Fake:
        lost = False
        stop = False
        clicks = []
        releases = 0

        def observe(self, cell, tool):
            return Observation("island", cell, int(cell in self.clicks), "land", tool, not self.lost, True, "frame")

        def apply_if_current(self, observation):
            self.clicks.append(observation.cell)
            self.lost = True
            return True

        def stopped(self):
            return self.stop

        def release(self):
            self.releases += 1

    driver = Fake()
    path = tmp_path/"journal.json"
    with pytest.raises(ValueError, match="unverified"):
        advance(doc, approval, driver, path)
    doc["observed"] = {str(i): [0, "land", "", False] for i in (47, 48)}
    assert advance(doc, approval, driver, path) == "needs_review"
    assert advance(doc, approval, driver, path) == "lost_anchor"
    driver.lost = False
    assert advance(doc, approval, driver, path) == "paused"
    driver.stop = True
    assert advance(doc, approval, driver, path) == "stopped"
    driver.stop = False
    assert advance(doc, approval, driver, path) == "needs_review"
    driver.lost = False
    assert advance(doc, approval, driver, path) == "done"
    assert driver.clicks == [47, 48]
    assert driver.releases == 7
