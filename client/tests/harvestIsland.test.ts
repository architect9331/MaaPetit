import { describe, expect, it } from 'vitest';
import { activityLifetime, nextActivity, readActivity } from '@/utils/harvestIsland';

const now = 100000;
const at = now * 1000;
const event = {
  scene: 'insect', at, caught: true, name: '蝴蝶', catches: 3, species: 1,
  gold: 0, purple: 3, radiant: 1, discoveries: 1, top: [['蝴蝶', 3]],
};

describe('harvest island', () => {
  it('accepts a catch and clears it on fishing or stop without replaying the old catch', () => {
    expect(readActivity(event, 0, now)?.activity).toEqual(event);
    const clear = readActivity({ scene: 'idle', at: at + 1 }, at, now)!;
    expect(clear.activity).toBeNull();
    expect(readActivity(event, clear.at, now)).toBeUndefined();
  });
  it('does not invent a catch from an input action', () => {
    const action = { scene: 'insect', at, caught: false };
    expect(readActivity(action, 0, now)?.activity).toEqual(action);
  });
  it('retains confirmed metrics on another attempt but yields to actual fishing', () => {
    const caught = readActivity(event, 0, now)!.activity;
    const attempt = { scene: 'insect', caught: false, at: at + 1 } as const;
    expect(nextActivity(caught, attempt)).toEqual({ ...event, at: at + 1 });
    const fish = readActivity({ scene: 'fish', at: at + 2 }, at, now)!.activity;
    expect(nextActivity(caught, fish)?.scene).toBe('fish');
    expect(nextActivity(fish, attempt)).toEqual(attempt);
  });
  it.each(['insect', 'shore'])('clears a stale %s ledger only for explicit empty snapshots', (scene) => {
    const previous = readActivity({ ...event, scene }, 0, now)!.activity;
    const attempt = { scene, caught: false, at: at + 1 };
    const legacy = readActivity({ ...attempt, emptySession: true }, at, now)!;
    expect(nextActivity(previous, legacy.activity)).toMatchObject({ caught: true, catches: 3 });
    const empty = readActivity({ ...attempt, sessionId: 'empty' }, at, now)!;
    expect(nextActivity(previous, empty.activity)).toEqual({ ...attempt, emptySession: true });
    expect(readActivity({ ...event, scene }, empty.at, now)).toBeUndefined();
    const fresh = readActivity({ ...event, scene, at: at + 2, catches: 1 }, empty.at, now)!;
    expect(nextActivity(empty.activity, fresh.activity)).toMatchObject({ caught: true, catches: 1 });
  });
  it('switches scenes without carrying over another ledger or replaying earlier packets', () => {
    const insect = readActivity(event, 0, now)!.activity;
    const action = { scene: 'shore', at: at + 1, caught: false };
    const shore = readActivity(action, at, now)!;
    expect(nextActivity(insect, shore.activity)).toEqual(action);
    const catchEvent = { ...event, scene: 'shore', at: at + 2, name: '海星', top: [['海星', 3]] };
    const current = readActivity(catchEvent, shore.at, now)!;
    expect(current.activity).toEqual(catchEvent);
    expect(readActivity(event, current.at, now)).toBeUndefined();
    expect(nextActivity(current.activity, { scene: 'fish', at: at + 3 })?.scene).toBe('fish');
  });
  it('allows bounded clock skew and forwards only validated fields', () => {
    expect(readActivity({ ...event, kind: 'harvest', extra: true }, 0, now - 5000)?.activity).toEqual(event);
    expect(readActivity(event, 0, now - 5001)).toBeUndefined();
    expect(readActivity({ ...event, top: [['a', 2, 3]] }, 0, now)).toBeUndefined();
  });
  it('rejects expired, invalid and duplicate events', () => {
    expect(readActivity(event, at, now)).toBeUndefined();
    expect(readActivity(event, 0, now + activityLifetime)).toBeUndefined();
    for (const invalid of [{ scene: 'unknown' }, { top: [null] }, { catches: -1 }, { at: Infinity }]) {
      expect(readActivity({ ...event, ...invalid }, 0, now)).toBeUndefined();
    }
  });
});
