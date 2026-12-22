"""Offline resident fertilizer recognition and click/closure sequencing."""
import json
from queue import SimpleQueue
from unittest.mock import Mock, patch

import numpy as np
import pytest

from maapetit.agent import fertilizer as fert
from maapetit.agent.game_view import REFERENCE_VIEWPORT, GameViewport, scale_bottom_anchored_roi
from maapetit.agent.img_types import OCRHit


@pytest.mark.parametrize(('materials', 'summary', 'expected'), [
    ('0/50', '开始配肥', None),
    ('0/50', '50份 开始配肥', None),
    ('17/50', '13小时20分钟 50份 MAX 开始配肥', fert.Batch(50, 800)),
    ('17/50', '13小時20分鐘 50份 MAX 開始配肥', fert.Batch(50, 800)),
    ('17/50', '13小时20分钟 17份 开始配肥', None),
    ('17/50', '13小时20分钟 55份 开始配肥', None),
    ('17/50', '8小时 50份 开始配肥', None),
    ('17/50', '13小时 50份 开始配肥', fert.Batch(50, 800)),
    ('17/50', '13小时20分钟 50份', None),
    ('1/50', '2份 开始配肥', fert.Batch(2, 160)),
    ('5/50', '10份 开始配肥', fert.Batch(10, 160)),
    ('50/50', '20小时 75份 开始配肥', fert.Batch(75, 1200)),
])
def test_batch(materials, summary, expected):
    assert fert.parse_batch(materials, summary) == expected


@pytest.mark.parametrize('height', [720, 800])
def test_foreground_click_must_be_followed_by_closure(height, monkeypatch):
    runtime = Mock(viewport=GameViewport((1280, height), 0, height))
    sampler = Mock(viewport=runtime.viewport, clicks=SimpleQueue(), pressed_at=None)
    monkeypatch.setattr(fert, 'ButtonSampler', lambda *args: sampler)
    sent = []
    monkeypatch.setattr('maapetit.agent.client_events._write_event_line', sent.append)
    monkeypatch.setattr(fert.time, 'monotonic', lambda: 100.0)
    watcher = fert.FertilizerWatcher(runtime)
    scene = np.zeros((720, 1280, 3), dtype=np.uint8)
    scene[400:, :, 1] = 180
    panel = scene.copy()
    panel[140:570, 68:94] = 230
    panel[22:40, 1200:1240] = 230
    label = scale_bottom_anchored_roi((1042, 652, 87, 28), runtime.viewport.vertical_scale)
    output = scale_bottom_anchored_roi((1016, 581, 112, 45), runtime.viewport.vertical_scale)
    hit = lambda text: [OCRHit(text, (0, 0, 80, 20))]
    runtime.ocr.side_effect = [hit('配肥'), hit('3/50'), hit('10份开始配肥'), hit('17/50'), hit('50份开始配肥')]
    watcher.observe(panel, 98.0)
    assert watcher.batch is None
    fert._crop(panel, label)[:] = 50
    fert._crop(panel, label)[:, :40] = 230
    watcher.observe(panel, 98.2)
    watcher.observe(panel, 98.4)
    assert watcher.batch == fert.Batch(10, 160) and runtime.ocr.call_count == 3
    sampler.clicks.put(fert.Click(97.8, 97.9, 1000))
    watcher.observe(panel, 98.6)
    assert watcher.click is None
    # The final ingredient change is captured just before the button is pressed.
    fert._crop(panel, output)[:] = 230
    sampler.clicks.put(fert.Click(99.4, 99.6, 3000))
    watcher.observe(panel, 99.3)
    assert watcher.batch == fert.Batch(50, 800)
    scene[140:570, 68:94] = 255  # Bright sky after the panel closes.
    watcher.observe(scene, 99.7)
    assert not sent
    sampler.clicks.put(fert.Click(99.8, 99.9, 3300))
    watcher.observe(scene, 99.95)
    watcher.observe(scene, 100.0)
    assert len(sent) == 1
    payload = json.loads(sent[0].removeprefix('__MAAPETIT_FERTILIZER_V1__'))
    assert (payload['startedAt'], payload['minutes'], payload['bags']) == (3000, 800, 50)
    assert watcher.batch is None


def test_new_recipe_after_unconfirmed_click_requires_a_new_click(monkeypatch):
    runtime = Mock(viewport=REFERENCE_VIEWPORT)
    watcher = fert.FertilizerWatcher(runtime)
    sampler = Mock(viewport=REFERENCE_VIEWPORT, clicks=SimpleQueue(), pressed_at=None)
    watcher.sampler = sampler
    watcher.batch = fert.Batch(50, 800)
    sampler.clicks.put(fert.Click(99.0, 99.1, 1000))
    monkeypatch.setattr(fert.time, 'monotonic', lambda: 100.0)
    panel = np.zeros((720, 1280, 3), dtype=np.uint8)
    panel[140:570, 68:94] = 230
    panel[22:40, 1200:1240] = 230
    panel[652:680, 1042:1082] = 230
    runtime.ocr.side_effect = [
        [OCRHit('3/50', (0, 0, 80, 20))], [OCRHit('10份开始配肥', (0, 0, 80, 20))],
    ]
    watcher.observe(panel, 99.3)
    assert watcher.click is None and watcher.batch == fert.Batch(10, 160)
    sampler.clicks.put(fert.Click(99.5, 99.6, 1500))
    scene = np.zeros_like(panel)
    scene[400:, :, 1] = 180
    with patch.object(fert, 'emit_fertilizer_start') as sent:
        watcher.observe(scene, 99.7)
        watcher.observe(scene, 99.9)
        sent.assert_called_once_with(1500, 10, 160)


@pytest.mark.parametrize('interrupted', [True, False])
def test_pressed_button_dimming_and_focus_loss(interrupted, monkeypatch):
    runtime = Mock(viewport=REFERENCE_VIEWPORT)
    watcher = fert.FertilizerWatcher(runtime)
    sampler = Mock(viewport=REFERENCE_VIEWPORT, clicks=SimpleQueue(), pressed_at=99.0)
    watcher.sampler = sampler
    watcher.batch = fert.Batch(50, 800)
    panel = np.zeros((720, 1280, 3), dtype=np.uint8)
    panel[140:570, 68:94] = 230
    panel[22:40, 1200:1240] = 230
    monkeypatch.setattr(fert.time, 'monotonic', lambda: 100.0)
    watcher.observe(panel, 99.1)
    assert watcher.batch == fert.Batch(50, 800)
    sampler.pressed_at = None
    sampler.clicks.put(fert.Click(99.0, 99.3, 3000))
    scene = np.zeros_like(panel)
    scene[400:, :, 1] = 180
    with patch.object(fert, 'emit_fertilizer_start') as sent:
        watcher.observe(scene, 99.4)
        sampler.thread.is_alive.return_value = not interrupted
        watcher.observe(scene, 99.6)
        if interrupted:
            sent.assert_not_called()
        else:
            sent.assert_called_once_with(3000, 50, 800)


@pytest.mark.parametrize(('press', 'release', 'click'), [
    ((1050, 665), (1050, 665), True),
    ((1220, 40), (1220, 40), False),
    ((1050, 665), (1220, 40), False),
    ((500, 200), (1050, 665), False),
])
def test_button_sampler(press, release, click):
    rt = Mock()
    rt.primary_pointer.side_effect = [
        (False, press), (True, press), (False, release),
        (True, (510, 210)), (False, (510, 210)), None,
    ]
    with patch.object(fert.Thread, 'start'):
        sampler = fert.ButtonSampler(rt, REFERENCE_VIEWPORT, (960, 641, 203, 49))
    sampler._sample(rt, (960, 641, 203, 49))
    assert sampler.clicks.qsize() == int(click)
    if press == (1220, 40):
        assert rt.primary_pointer.call_count == 2
