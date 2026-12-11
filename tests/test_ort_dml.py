"""DirectML 可选开关的离线单测（不依赖真实显卡/DLL）。"""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ort_ctypes


def test_dml_disabled_by_default(monkeypatch):
    monkeypatch.delenv("MAAPETIT_ORT_DML", raising=False)
    assert ort_ctypes._dml_enabled() is False


def test_dml_enabled_by_env(monkeypatch):
    monkeypatch.setenv("MAAPETIT_ORT_DML", "1")
    assert ort_ctypes._dml_enabled() is True


def test_dml_explicit_disable(monkeypatch):
    monkeypatch.setenv("MAAPETIT_ORT_DML", "0")
    assert ort_ctypes._dml_enabled() is False


def test_device_candidates_default_zero_first(monkeypatch):
    monkeypatch.delenv("MAAPETIT_DML_DEVICE", raising=False)
    cands = ort_ctypes._dml_device_candidates()
    assert cands[0] == 0
    assert len(cands) == len(set(cands))


def test_device_candidates_respects_env(monkeypatch):
    monkeypatch.setenv("MAAPETIT_DML_DEVICE", "2")
    cands = ort_ctypes._dml_device_candidates()
    assert cands[0] == 2
