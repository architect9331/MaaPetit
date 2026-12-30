/** What a feature may count on when it keeps something on this device: the promises at the top of `records/device/deviceRecord.ts`. */
import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { createDeviceRecord, createWorkingCopy, createWorkingCopyInTurn, listOf, mapOf, savedText, saveText, useDeviceRecord } from '@/records/device/deviceRecord';
import { webLocks } from './stubs/webLocks';
import { makeWorkbenchDom } from './stubs/workbenchDom';

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

/** Named plots of a garden: a list, as a player would put one together. */
interface Plot { name: string; flowers: number }
const readPlot = (stored: unknown): Plot | null => {
  const { name, flowers } = stored as Partial<Plot>;
  return typeof name === 'string' && Number.isInteger(flowers) ? { name, flowers: flowers! } : null;
};
const KEY = 'plots';
const plots = createDeviceRecord(KEY, listOf(readPlot));
const [east, west]: Plot[] = [{ name: 'east', flowers: 3 }, { name: 'west', flowers: 5 }];
const add = (plot: Plot) => plots.change((now) => [...now, plot]);

const local = new Map<string, string>();
const setItem = vi.fn();
const roots: Root[] = [];
const saved = (key = KEY): unknown => JSON.parse(local.get(key) ?? 'null');
const save = (value: unknown, key = KEY) => local.set(key, typeof value === 'string' ? value : JSON.stringify(value));
const full = () => setItem.mockImplementation(() => { throw new Error('quota'); });

beforeEach(() => {
  setLanguage('zh-CN');
  local.clear();
  toast.error.mockReset();
  setItem.mockReset().mockImplementation((key: string, value: string) => void local.set(key, value));
  const dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null, setItem, removeItem: (key: string) => void local.delete(key),
  });
});
afterEach(async () => {
  await React.act(async () => roots.splice(0).forEach((root) => root.unmount()));
  vi.unstubAllGlobals();
});

/** A page that shows the plots, and how often it was drawn. */
async function open() {
  const page = { plots: [] as readonly Plot[], drawn: 0 };
  const Page = () => { page.plots = useDeviceRecord(plots); page.drawn += 1; return null; };
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  roots.push(root);
  await React.act(async () => root.render(React.createElement(Page)));
  return page;
}
/** What another window of this browser saves. Its event comes a little later. */
const elsewhere = (value: unknown) => {
  save(value);
  return () => React.act(async () => void window.dispatchEvent(Object.assign(new Event('storage'), { key: KEY })));
};

describe('what cannot be read', () => {
  it.each([undefined, '{bad', 'null', '5', '"east"', '{"name":"east"}'])('is nothing, when nothing can be made of it: %s', (text) => {
    if (text !== undefined) save(text);
    expect(plots.read()).toEqual([]);
    expect(add(east)).toBe(true);
    expect(saved()).toEqual([east]);
  });

  it('is left out of a list, and the next save keeps the others and puts it back', () => {
    const later = { name: 'south', flowers: { red: 1 } }; // from a version that counts by color
    save([null, east, 7, later, west]);
    expect(plots.read()).toEqual([east, west]);
    plots.change((now) => now.filter(({ name }) => name !== 'west'));
    expect(plots.read()).toEqual([east]);
    expect(saved()).toEqual([east, null, 7, later]);
  });

  it('is left out of a map, goes when it is set anew, and what the player removes is gone', () => {
    const counts = createDeviceRecord('counts', mapOf((stored) => (typeof stored === 'number' ? stored : null)));
    save({ carp: 1, eel: 'two', trout: 3, crab: null }, 'counts');
    expect(counts.read()).toEqual({ carp: 1, trout: 3 });
    counts.change(({ carp, ...others }) => ({ ...others, eel: 2 }));
    expect(saved('counts')).toEqual({ trout: 3, eel: 2, crab: null });
    save([1, 2], 'counts');
    expect(counts.read()).toEqual({});
  });

  it('does not take the page down when the reader did not think of it', () => {
    const options = createDeviceRecord('options', { read: (stored) => ({ goal: (stored as { goal: string } | undefined)?.goal.trim() ?? 'cost' }) });
    expect([undefined, { goal: ' visits ' }, { goal: 3 }, null].map((value) => {
      if (value !== undefined) save(value, 'options');
      return options.read().goal;
    })).toEqual(['cost', 'visits', 'cost', 'cost']);
  });

  it('may be an old form, or under an old key: the reader takes both, and the next save is in the new one', () => {
    const before = createDeviceRecord('plots-v0', listOf((stored) => (typeof stored === 'string' ? stored : null)));
    const now = createDeviceRecord(KEY, {
      read: (stored) => (stored === undefined ? before.read().map((name) => ({ name, flowers: 0 })) : listOf(readPlot).read(stored)),
    });
    save(['east'], 'plots-v0');
    expect(now.read()).toEqual([{ name: 'east', flowers: 0 }]);
    now.change((all) => [...all, west]);
    expect([saved(), saved('plots-v0')]).toEqual([[{ name: 'east', flowers: 0 }, west], ['east']]);
  });
});

describe('a change that cannot be saved', () => {
  it('has not happened, on the page as well, and the player is told once', async () => {
    save([east]);
    const page = await open();
    full();
    await React.act(async () => { expect(add(west)).toBe(false); });
    expect([page.plots, plots.read(), saved()]).toEqual([[east], [east], [east]]);
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    // The next one takes the place of this: a full disk does not pile them up.
    expect(toast.error).toHaveBeenCalledWith('无法保存到本机，存储空间可能满了。', { id: 'common.deviceSaveFailed' });
  });

  it('is said in the words of the record, or left to whoever asked for that', async () => {
    full();
    createDeviceRecord('a', listOf(readPlot), 'album.memoryFailed').change(() => [east]);
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('无法更新本机纠错记录。', { id: 'album.memoryFailed' }));
    expect(createDeviceRecord('b', listOf(readPlot), null).change(() => [east])).toBe(false);
    await new Promise((resolve) => { setTimeout(resolve); });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('is refused as well where the browser keeps nothing at all', () => {
    vi.stubGlobal('localStorage', undefined);
    expect([plots.read(), add(east), plots.read()]).toEqual([[], false, []]);
  });
});

describe('an open page', () => {
  it('follows what it saves itself, another part of it, and another window, and saves nothing by itself', async () => {
    const [page, card] = [await open(), await open()];
    await React.act(async () => void add(east));
    expect([page.plots, card.plots]).toEqual([[east], [east]]);
    setItem.mockClear();
    await elsewhere([west])();
    expect([page.plots, card.plots]).toEqual([[west], [west]]);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('does not undo what another window saved, though it has not heard of it yet', async () => {
    const page = await open();
    const tell = elsewhere([west]);
    expect(page.plots).toEqual([]);
    await React.act(async () => void add(east));
    await tell();
    expect([page.plots, saved()]).toEqual([[west, east], [west, east]]);
  });

  it('is not drawn again for what stays as it was, or is not its own', async () => {
    save([east]);
    const page = await open();
    const { drawn, plots: shown } = page;
    await React.act(async () => {
      expect(plots.change((now) => [...now])).toBe(true);
      createDeviceRecord('counts', mapOf(() => null)).change(() => ({ carp: 1 } as never));
    });
    expect([page.drawn, setItem.mock.calls.map(([key]) => key)]).toEqual([drawn, ['counts']]);
    expect(page.plots).toBe(shown);
  });
});

it('tells whoever watches it of its own changes, until that is stopped', async () => {
  const heard = vi.fn();
  const stop = plots.watch(heard);
  createDeviceRecord('counts', { read: Number }).change(() => 1);
  expect(heard).not.toHaveBeenCalled();
  add(east);
  await elsewhere([west])();
  expect(heard).toHaveBeenCalledTimes(2);
  stop();
  add(east);
  expect(heard).toHaveBeenCalledTimes(2);
});

it('saves what a page works on in place, and sets as lists', () => {
  const marks = createDeviceRecord('marks', { read: (stored) => new Set(listOf((id) => (typeof id === 'string' ? id : null)).read(stored)) });
  marks.change((now) => now.add('carp').add('eel'));
  marks.change((now) => { now.delete('carp'); return now; });
  expect([marks.read(), saved('marks')]).toEqual([new Set(['eel']), ['eel']]);
});

describe('what a page goes on working with', () => {
  /** A page that shows its working copy of the plots */
  const working = () => {
    const page = { plots: [] as readonly Plot[] };
    const { change } = createWorkingCopy(plots, (now) => { page.plots = now; });
    return { page, change, put: (plot: Plot) => change((now) => [...now, plot]) };
  };

  it('counts there though it could not be saved, and the next change saves both', async () => {
    const { page, put } = working();
    full();
    put(east);
    expect([page.plots, saved()]).toEqual([[east], null]);
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    setItem.mockImplementation((key: string, value: string) => void local.set(key, value));
    put(west);
    expect([page.plots, saved()]).toEqual([[east, west], [east, west]]);
  });

  it('starts from what is saved, though the page has not heard of that yet, and gives way to what another window saves', () => {
    const { page, put } = working();
    save([west]);
    put(east);
    expect([page.plots, saved()]).toEqual([[west, east], [west, east]]);
    full();
    put({ name: 'north', flowers: 1 });
    expect(page.plots).toHaveLength(3);
    save([west]);
    window.dispatchEvent(Object.assign(new Event('storage'), { key: KEY }));
    expect(page.plots).toEqual([west]);
  });

  it('is not saved when nothing changes', () => {
    save([east]);
    working().change((now) => now);
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe('what windows change in turn', () => {
  const [north, south]: Plot[] = [{ name: 'north', flowers: 1 }, { name: 'south', flowers: 2 }];
  let locks: ReturnType<typeof webLocks>;
  beforeEach(() => {
    locks = webLocks();
    vi.stubGlobal('navigator', { locks });
  });

  /** A window with a page that shows the plots. What another one saves it hears when the test says so */
  const page = () => {
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    const shows = { plots: plots.read(), drawn: 0 };
    const { change, inTurn } = createWorkingCopyInTurn(plots, (now) => { shows.plots = now; shows.drawn += 1; });
    vi.stubGlobal('window', new EventTarget());
    return {
      shows, change, inTurn, window, put: (plot: Plot) => change((now) => [...now, plot]),
      hears: (key: string | null = KEY) => window.dispatchEvent(Object.assign(new Event('storage'), { key })),
    };
  };

  // Pages of a computer in the same network come over plain http, and there a browser has no Web Locks
  describe.each([['', true], [', or do it at once where there are no Web Locks', false]])('one after the other%s', (_, locking) => {
    beforeEach(() => { if (!locking) vi.stubGlobal('navigator', {}); });

    it('is on the page at once, and saved when that is said', async () => {
      const { shows, put, window } = page();
      vi.stubGlobal('window', window); // it hears of what it saves itself, and is not drawn again for that
      const done = put(east);
      expect(shows.plots).toEqual([east]);
      await done;
      expect([saved(), shows.drawn]).toEqual([[east], 1]);
    });

    it('starts from what is saved, though the page has not heard of that yet', async () => {
      const [one, other] = [page(), page()];
      await one.put(east);
      expect(other.shows.plots).toEqual([]);
      await other.put(west);
      expect([other.shows.plots, saved()]).toEqual([[east, west], [east, west]]);
      one.hears();
      expect(one.shows.plots).toEqual([east, west]);
    });

    it('is on the page though it could not be saved, and the next change saves both', async () => {
      const { shows, put } = page();
      full();
      await put(east);
      expect([shows.plots, saved()]).toEqual([[east], null]);
      setItem.mockImplementation((key: string, value: string) => void local.set(key, value));
      await put(west);
      expect(saved()).toEqual([east, west]);
    });

    it('decides by what is saved, and shows that', async () => {
      const [one, other] = [page(), page()];
      await one.put(east);
      expect(await other.inTurn((now) => now.length)).toBe(1);
      expect(other.shows.plots).toEqual([east]);
    });

    it('decides nothing while what the page has changed cannot be saved, and saves that first once it can', async () => {
      const { put, inTurn } = page();
      full();
      await put(east);
      const decide = vi.fn((now: readonly Plot[]) => now.length);
      expect(await inTurn(decide)).toBeUndefined();
      expect(decide).not.toHaveBeenCalled();
      setItem.mockImplementation((key: string, value: string) => void local.set(key, value));
      expect(await inTurn(decide)).toBe(1);
      expect(saved()).toEqual([east]);
    });

    it('goes on where the browser keeps nothing at all', async () => {
      const { shows, put } = page();
      vi.stubGlobal('localStorage', undefined);
      await put(east);
      await put(west);
      expect(shows.plots).toEqual([east, west]);
    });

    it('gives way to what another window saves, and to nothing when that has cleared everything', async () => {
      const { shows, put, hears } = page();
      full();
      await put(east);
      save([south]);
      hears('something else');
      expect(shows.plots).toEqual([east]);
      hears();
      expect(shows.plots).toEqual([south]);
      local.clear();
      hears(null);
      expect(shows.plots).toEqual([]);
    });
  });

  it('is shown while another window has its turn, and then saved all at once, on what that one has saved', async () => {
    const { shows, change, put, hears } = page();
    await put(east);
    const release = locks.hold();
    void put(west);
    const done = change((now) => [...now].reverse());
    await new Promise((resolve) => { setTimeout(resolve); });
    expect([shows.plots, saved()]).toEqual([[west, east], [east]]);
    save([east, south]);
    hears();
    expect(shows.plots).toEqual([west, south, east]);
    setItem.mockClear();
    release();
    await done;
    expect([shows.plots, saved(), setItem.mock.calls.length]).toEqual([[west, south, east], [west, south, east], 1]);
  });

  it('decides nothing when its turn does not come, neither then nor later', async () => {
    vi.useFakeTimers();
    try {
      const { inTurn } = page();
      const release = locks.hold();
      const decide = vi.fn();
      const done = inTurn(decide);
      await vi.advanceTimersByTimeAsync(3100);
      expect(await done).toBeUndefined();
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(decide).not.toHaveBeenCalled();
      await expect(inTurn(() => { throw new Error('broken'); })).rejects.toThrow('broken');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not wait for long for a window that keeps its turn, for the browser may have frozen that one', async () => {
    vi.useFakeTimers();
    try {
      const { put } = page();
      locks.hold();
      const done = put(north);
      await vi.advanceTimersByTimeAsync(2900);
      expect(saved()).toBeNull();
      await vi.advanceTimersByTimeAsync(200);
      await done;
      expect(saved()).toEqual([north]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not held up by a change that cannot be made, of which whoever makes it hears', async () => {
    const { shows, change, put } = page();
    expect(() => change(() => { throw new Error('broken'); })).toThrow('broken');
    await put(east);
    expect([shows.plots, saved()]).toEqual([[east], [east]]);
  });

  it('brings the page up to what is saved also when nothing had to be changed', async () => {
    const { shows, change } = page();
    save([west]);
    await change((now) => now);
    expect(shows).toEqual({ plots: [west], drawn: 1 });
    await change((now) => now);
    expect(shows.drawn).toBe(1);
    expect(setItem).not.toHaveBeenCalled();
  });
});

it('keeps a note that is no JSON as it is, and whoever writes it hears when that was not possible', () => {
  saveText('note', 'CN:100001');
  expect([savedText('note'), local.get('note')]).toEqual(['CN:100001', 'CN:100001']);
  saveText('note', null);
  expect([savedText('note'), local.has('note')]).toEqual([null, false]);
  full();
  expect(() => saveText('note', 'CN:100002')).toThrow('quota');
});
