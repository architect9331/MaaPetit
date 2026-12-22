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
    sampler = Mock(viewport=runtime.viewport, clicks=SimpleQueue())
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
    watcher.observe(panel)
    assert watcher.batch is None
    fert._crop(panel, label)[:] = 230
    watcher.observe(panel)
    watcher.observe(panel)
    assert watcher.batch == fert.Batch(10, 160) and runtime.ocr.call_count == 3
    fert._crop(panel, output)[:] = 230
    watcher.observe(panel)
    assert watcher.batch == fert.Batch(50, 800)
    sampler.clicks.put((97.9, 1000))
    watcher.observe(panel)
    assert watcher.click is None
    sampler.clicks.put((99.9, 3000))
    watcher.observe(scene)
    assert not sent
    watcher.observe(scene)
    watcher.observe(scene)
    assert len(sent) == 1
    payload = json.loads(sent[0].removeprefix('__MAAPETIT_FERTILIZER_V1__'))
    assert (payload['startedAt'], payload['minutes'], payload['bags']) == (3000, 800, 50)
    assert watcher.batch is None


@pytest.mark.parametrize(('press', 'release', 'click'), [
    ((1050, 665), (1050, 665), True),
    ((1220, 40), (1220, 40), False),
    ((1050, 665), (1220, 40), False),
    ((500, 200), (1050, 665), False),
])
def test_button_sampler(press, release, click):
    rt = Mock()
    rt.primary_pointer.side_effect = [(False, press), (True, press), (False, release), None]
    with patch.object(fert.Thread, 'start'):
        sampler = fert.ButtonSampler(rt, REFERENCE_VIEWPORT, (960, 641, 203, 49))
    sampler._sample(rt, (960, 641, 203, 49))
    assert sampler.clicks.get_nowait() is None
    assert (sampler.clicks.get_nowait() is not None) == click
