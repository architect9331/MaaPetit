from collections import Counter
import json
from pathlib import PureWindowsPath
from unittest.mock import patch

import pytest

import maapetit.agent.account_state as acct
from maapetit.agent.orchard import OrchardError, Point, Tree
from maapetit.agent.orchard_harvest import HarvestLog
from maapetit.agent.orchard_ledger import Ledger
from maapetit.agent.orchard_map import Atlas, publish
from tests.test_orchard_map import scene


def test_reservation_and_picker_resolve_the_same_tree_after_a_small_shift(tmp_path, monkeypatch):
    monkeypatch.setattr(acct, "STATE_PATH", tmp_path / "account.json")
    picker = publish(tmp_path, Atlas(scene()), Point(640, 162))
    def state():
        return json.loads(picker.read_text("utf8").split("const data=", 1)[1].split(";\n", 1)[0])
    original = Tree("A", Point(622, 156), 1, 40.)
    shifted = Tree("B", Point(633, 156), 1, 40.)
    ledger = Ledger(tmp_path)
    ledger.count(original, reserve=True)
    assert ledger.count(shifted, reserve=True, batch=2) == 3
    book = HarvestLog()
    attempt = book.begin(shifted, shifted.stand())
    attempt.reserved, attempt.levels = 2, (20, 18)
    book.receive(Counter({"热木": 1}), attempt)
    ledger.sync(state()["version"], book)
    ledger.refresh_picker(state()["version"])
    assert state()["progress"]["trees"] == [[622, 156, "partial", 1]]
    assert Ledger(tmp_path).count(Tree("C", Point(634, 156), 1, 40.)) == 0


def test_return_is_durable_before_next_progress_save(tmp_path, monkeypatch):
    monkeypatch.setattr(acct, "STATE_PATH", tmp_path / "account.json")
    tree = Tree("T", Point(622, 156), 1, 40.)
    book = HarvestLog()
    ledger = Ledger(tmp_path)
    attempt = book.begin(tree, tree.stand())
    attempt.reserved, attempt.levels = ledger.count(tree, reserve=True, batch=3), (14, 11)
    book.receive(Counter({"碎木": 1}), attempt)
    ledger.sync("map", book)
    assert Ledger(tmp_path).returns("map", [tree], {}) == [tree]
    assert not Ledger(tmp_path).returns("other", [tree], {})
    assert not Ledger(tmp_path).returns("map", [], {})
    ledger.checked("map", tree)
    assert not Ledger(tmp_path).returns("map", [tree], {})
    ledger.sync("map", book)
    assert not Ledger(tmp_path).returns("map", [tree], {})
    assert Ledger(tmp_path).count(tree) == 3


def test_default_config_works_on_a_system_drive_without_touching_it(monkeypatch):
    from maapetit.agent import orchard_ledger
    monkeypatch.delenv("MAAPETIT_ORCHARD_DIR", raising=False)
    root = PureWindowsPath("C:", "/") / "config"
    monkeypatch.setattr(orchard_ledger, "account_state_path", lambda: root / "account_state.json")
    assert orchard_ledger.orchard_dir() == root / "orchard"


def test_daily_budget_survives_restart(tmp_path,monkeypatch):
    monkeypatch.setattr(acct,"STATE_PATH",tmp_path/"account.json")
    t = Tree("R01",Point(212,128),1,40)
    for n in [1,2,3]:
        assert Ledger(tmp_path).count(t,reserve=True) == n
    t2 = Tree("renumbered",Point(214,127),1,40)
    with pytest.raises(OrchardError):
        Ledger(tmp_path).count(t2,reserve=True)
    with patch("maapetit.agent.orchard_ledger.server_day_key",return_value="next"):
        assert Ledger(tmp_path).count(t2)==0


def test_picker_distinguishes_reserved_partial_and_received_after_reopening(tmp_path, monkeypatch):
    monkeypatch.setattr(acct, "STATE_PATH", tmp_path/"account.json")
    ledger = Ledger(tmp_path)
    file = publish(tmp_path, Atlas(scene()), Point(640, 162))
    def payload():
        return json.loads(file.read_text("utf8").split("const data=", 1)[1].split(";\n", 1)[0])
    version = payload()["version"]
    book = HarvestLog()
    for i, (levels, wood) in enumerate([((15, 12), 2), ((4, 2), 1), ((3, 0), 0), ((), 0)]):
        t = Tree(str(i), Point(622, 156+33*i), 1, 40.)
        ledger.count(t, reserve=True, batch=3)
        a = book.begin(t, t.stand())
        a.reserved, a.levels = 3, levels
        if wood:
            book.receive(Counter({"碎木": wood}), a)
    ledger.sync(version, book)
    ledger.refresh_picker(version)
    ledger.count(Tree("extra", Point(658, 155), -1, 40.), reserve=True, batch=3)
    Ledger(tmp_path).refresh_picker(version)
    status = payload()["progress"]
    assert status["day"] == ledger.day
    assert set(status["legend"]) == {m[2] for m in status["trees"]}
    assert "未确认" in status["legend"]["unconfirmed"][0]
    assert [p[2] for p in status["trees"]] == ["verified", "partial", "no_receipt", "unconfirmed", "reserved"]
    assert [p[3] for p in status["trees"]] == [2, 1, 0, 0, 0]
    assert status["trees"][0][:2] == [622, 156]
    assert ledger.account not in file.read_text("utf8")
    # 另一张地图不能覆盖当前页，也不能把旧收获标作新的。
    original = file.read_bytes()
    ledger.refresh_picker("other-map")
    assert file.read_bytes() == original


@pytest.mark.parametrize("broken", [{"trees": []}, {"trees": {"120,20": -1}},
                                    {"trees": {"120,20": 3}, "returns": {"120,20": ["token"]}}])
def test_damaged_daily_file_never_grants_more_attempts(tmp_path, monkeypatch, broken):
    monkeypatch.setattr(acct, "STATE_PATH", tmp_path / "account.json")
    ledger = Ledger(tmp_path)
    raw = json.dumps({"day": ledger.day, **broken})
    ledger.file.write_text(raw, encoding="utf8")
    with pytest.raises(OrchardError, match="记录"):
        ledger.count(Tree("T", Point(120, 20), 1, 40), reserve=True)
    assert ledger.file.read_text(encoding="utf8") == raw
