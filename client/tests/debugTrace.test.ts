import { describe, expect, it } from 'vitest';
import { traceNames, mergePage, describeEvent, metrics, baseline, safeReport, sequenceLoss, severity, traceLabel, type TraceEvent } from '@/utils/debugTrace';
import { normalizeDebugOverlaySettings } from '@/types/config';

const event: TraceEvent = {
  cursor: 1, at: 123, source: 'Maa', instance: 'a', task_id: 7,
  name: 'MaaPetit_Test', message: 'Node.Action.Succeeded',
};

describe('debug island', () => {
  it('links task names to the right instance and avoids live task ID reuse in archives', () => {
    const start = { ...event, entry: 'MaaPetit_Fishing' };
    const assist = { ...event, instance:'maapetit-exploration', action:'AssistPickup' };
    const other = { ...event, instance:'b', entry:'Visit' };
    const labels = {'entry:MaaPetit_Fishing':'钓鱼', 'task:a:7':'自定义钓鱼', 'entry:Visit':'拜访'};
    const data = [start, other, event, assist];
    const names = traceNames(data, labels, true);
    expect(names.latest.get('a')).toBe('自定义钓鱼');
    expect(names.title(other)).toBe('拜访');
    expect(names.title(assist)).toBe('常驻辅助 · 自动拾取');
    expect(traceNames(data, labels, true, true).title(event)).toBe('钓鱼');
  });
  it('migrates legacy preferences and preserves the four display modes', () => {
    expect(normalizeDebugOverlaySettings({ islandAutoHide:true }).islandMode).toBe('full');
    expect(normalizeDebugOverlaySettings({ islandAutoHide:true })).not.toHaveProperty('islandAutoHide');
    expect(normalizeDebugOverlaySettings({ collapsed:true }).islandMode).toBe('summary');
    for (const islandMode of ['auto','hover','summary','full'] as const) {
      expect(normalizeDebugOverlaySettings({ islandMode }).islandMode).toBe(islandMode);
    }
  });
  it('keeps old settings in classic mode unless explicitly enabled', () => {
    expect(normalizeDebugOverlaySettings({ enabled: true }).island).toBe(false);
    expect(normalizeDebugOverlaySettings({ island: true }).island).toBe(true);
  });
  it('does not mark a failed candidate recognition as a terminal task failure', () => {
    expect(severity({ ...event, message: 'Node.Recognition.Failed' })).toBe('warn');
    expect(severity({ ...event, message: 'Tasker.Task.Failed' })).toBe('error');
    expect(severity({ ...event, outcome: 'stopped' })).toBe('stop');
  });
  it('matches earlier success by instance, node and callback family', () => {
    const failed = { ...event, cursor: 5, message: 'Node.Action.Failed' };
    const others = [{ ...event, instance: 'b' }, { ...event, name: 'MaaPetit_Other' },
      { ...event, message: 'Node.Recognition.Succeeded' }, { ...event, cursor: 7 }];
    expect(baseline(others, failed)).toBeUndefined();
    expect(baseline([event, ...others], failed)).toBe(event);
  });
  it('counts sequence gaps per Python process across pages', () => {
    const seq = new Map<number, number>();
    expect(sequenceLoss([{ ...event, pid: 1, seq: 5 }, { ...event, pid: 2, seq: 11 }], seq)).toBe(0);
    expect(sequenceLoss([{ ...event, pid: 1, seq: 8 }, { ...event, pid: 1, seq: 8 }], seq)).toBe(2);
  });
  it('does not include unstructured text, credentials or instance names in the report', () => {
    const report = safeReport([{ ...event, instance: 'secret', detail: 'secret', message: 'secret', token: 'secret' }], 2);
    expect(report).not.toContain('secret');
    expect(JSON.parse(report).missing).toBe(2);
  });
  it('shows Maa failure details while keeping them out of the portable safe report', () => {
    const failed = { ...event, error: 'OpenCV template score below threshold' };
    expect(traceLabel(failed)).toContain(failed.error);
    expect(safeReport([failed], 0)).not.toContain(failed.error);
  });
});

it('drops events already evicted by the byte budget even on a short page', () => {
  const page = { oldest: 3, cursor: 3, missing: 0, events: [{ ...event, cursor: 3 }] };
  expect(mergePage([event, { ...event, cursor: 2 }], page)).toEqual(page.events);
  expect(describeEvent({ ...event, message: 'Node.Recognition.Failed' }, true)).toBe('识别未命中');
  expect(metrics({ ...event, elapsed_ms: 0, score: 0.73 },true)).toEqual([['耗时','0ms'],['得分','0.73']]);
});
