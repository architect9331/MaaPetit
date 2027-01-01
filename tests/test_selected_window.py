"""Manual game-window selection shared by client and Agent."""
from __future__ import annotations

import json
import sys

import pytest

from maapetit.agent import selected_window as sw


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    monkeypatch.delenv(sw.ENV_KEY, raising=False)
    monkeypatch.setattr(sw, "_from_config", lambda: None)
    sw._cached_config_selection.cache_clear()
    yield
    sw._cached_config_selection.cache_clear()


def _select(monkeypatch, **value):
    monkeypatch.setenv(sw.ENV_KEY, json.dumps(value))


def test_no_selection_means_auto(monkeypatch):
    assert sw.selected_window() is None
    assert not sw.accepts_window(1, "SDL_app", "PetitPlanet - Moonlight")
    assert sw.best_window_match([(1, "SDL_app", "PetitPlanet - Moonlight")]) is None


def test_moonlight_window_is_accepted_by_identity(monkeypatch):
    _select(monkeypatch, handle=1, windowName="PetitPlanet - Moonlight", className="SDL_app")
    assert sw.accepts_window(1, "SDL_app", "PetitPlanet - Moonlight")
    # identity still matches after a restart changed the HWND
    assert sw.accepts_window(99, "SDL_app", "PetitPlanet - Moonlight")
    assert not sw.accepts_window(99, "SDL_app", "Something Else")


def test_class_only_selection_is_accepted(monkeypatch):
    _select(monkeypatch, className="SDL_app")
    assert sw.accepts_window(1, "SDL_app", "")
    assert sw.best_window_match([(1, "SDL_app", "")]) == (1, "SDL_app")


def test_title_matching_trims_and_folds_unicode_case(monkeypatch):
    _select(monkeypatch, windowName="  ÉTÉ - Moonlight ")
    assert sw.accepts_window(1, "SDL_app", "été - moonlight")


def test_saved_handle_alone_is_not_trusted_for_a_reused_hwnd(monkeypatch):
    _select(monkeypatch, handle=1, windowName="PetitPlanet - Moonlight", className="SDL_app")
    # The selected window closed and its HWND was reused by a parent/menu window
    # of the same application: same process, different title.
    assert not sw.accepts_window(1, "SDL_app", "Moonlight V+")
    assert not sw.accepts_window(1, "SDL_app", "")


def test_title_and_class_are_both_required_when_saved(monkeypatch):
    _select(monkeypatch, handle=1, windowName="PetitPlanet - Moonlight", className="SDL_app")
    assert not sw.accepts_window(1, "Qt6121QWindowIcon", "PetitPlanet - Moonlight")
    assert not sw.accepts_window(1, "SDL_app", "elcamx - Moonlight")


def test_handle_only_selection_still_matches_its_handle(monkeypatch):
    _select(monkeypatch, handle=1)
    assert sw.accepts_window(1, "SDL_app", "elcamx - Moonlight")
    assert not sw.accepts_window(2, "SDL_app", "elcamx - Moonlight")


def test_handle_is_preferred_and_rematched_after_restart(monkeypatch):
    _select(monkeypatch, handle=7, windowName="PetitPlanet - Moonlight", className="SDL_app")
    rows = [
        (7, "SDL_app", "PetitPlanet - Moonlight"),
        (8, "SDL_app", "PetitPlanet - Moonlight"),
    ]
    assert sw.best_window_match(rows) == (7, "SDL_app")

    # After a restart the saved handle is gone and only one such window is left.
    _select(monkeypatch, handle=5, windowName="PetitPlanet - Moonlight", className="SDL_app")
    assert sw.best_window_match([(8, "SDL_app", "PetitPlanet - Moonlight")]) == (8, "SDL_app")
    # Two identical titles cannot be told apart without a saved handle.
    assert sw.best_window_match(rows) is None


def test_parent_window_of_the_same_app_is_not_a_match(monkeypatch):
    _select(monkeypatch, handle=7, windowName="elcamx - Moonlight", className="SDL_app")
    rows = [
        (7, "Qt6121QWindowIcon", "Moonlight V+ for PC"),
        (8, "Qt51519QWindowIcon", "网易UU远程"),
        (9, "SDL_app", "elcamx - Moonlight"),
    ]
    assert sw.best_window_match(rows) == (9, "SDL_app")


def test_ambiguous_identity_without_saved_handle_is_rejected(monkeypatch):
    _select(monkeypatch, windowName="PetitPlanet - Moonlight", className="SDL_app")
    rows = [
        (7, "SDL_app", "PetitPlanet - Moonlight"),
        (8, "SDL_app", "PetitPlanet - Moonlight"),
    ]
    assert sw.best_window_match(rows) is None


def test_config_file_is_a_fallback(monkeypatch):
    monkeypatch.setattr(
        sw,
        "_from_config",
        lambda: {"handle": 3, "windowName": "PetitPlanet - Moonlight", "className": "SDL_app"},
    )
    assert sw.selected_window()["handle"] == 3
    monkeypatch.setenv(sw.ENV_KEY, json.dumps({"handle": 4, "windowName": "星布谷地"}))
    assert sw.selected_window()["handle"] == 4
