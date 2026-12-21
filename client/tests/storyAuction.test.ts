import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseStories } from '@/modules/storyAuction/core/parser';
import { selectStory } from '@/modules/storyAuction/core/queue';
import { useStory } from '@/modules/storyAuction/store';
import { translations } from '@/modules/storyAuction/locales';

const native = vi.hoisted(() => ({
  register: vi.fn(),
  unregister: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-global-shortcut', () => native);
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@/i18n', () => ({ uiLanguage: () => 'zh-CN' }));

const state = useStory.getState;
const press = () => native.register.mock.calls.at(-1)![1]({ state: 'Pressed' });
const initial = state();

beforeEach(() => {
  vi.resetAllMocks();
  native.invoke.mockResolvedValue(true);
  useStory.setState(initial, true);
});

describe('story queue', () => {
  it('preserves order and duplicate Unicode lines, with no fixed line count', () => {
    const lines = parseStories('  鱼🐟 \r\n \n鱼🐟\r末尾\n');
    expect(lines).toEqual(['鱼🐟', '鱼🐟', '末尾']);
    expect(selectStory(lines, 0, 'repeat')).toBeNull();
    expect(selectStory(lines, 1, 'previous')).toBeNull();
    expect(selectStory(lines, 2, 'previous')).toEqual({ position: 1, text: '鱼🐟' });
    expect(selectStory(lines, 3, 'next')).toBeNull();
  });

  it('provides every label in all six locales', () => {
    expect(Object.keys(translations)).toHaveLength(6);
    for (const words of Object.values(translations)) {
      expect(Object.keys(words)).toEqual(Object.keys(translations['zh-CN']));
    }
  });

  it('stays inert until started and leaves conflicting bindings untouched', async () => {
    state().edit('  \n');
    await state().start();
    expect(native.register).not.toHaveBeenCalled();
    state().edit('a');
    native.register.mockRejectedValueOnce(new Error('already registered'));
    await state().start();
    expect(state()).toMatchObject({ phase: 'idle', error: 'shortcutError' });
    expect(native.register).toHaveBeenCalledTimes(1);
    expect(native.unregister).not.toHaveBeenCalled();
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it('registers once, ignores key repeat and stale callbacks, resumes and releases on completion', async () => {
    state().edit('a\nb');
    await Promise.all([state().start(), state().start()]);
    expect(native.register).toHaveBeenCalledTimes(1);
    expect(native.register.mock.calls[0][0]).toBe('CommandOrControl+F7');
    press();
    await vi.waitFor(() => expect(state().cursor).toBe(1));
    press();
    expect(native.invoke).toHaveBeenCalledTimes(2);
    expect(native.invoke).toHaveBeenCalledWith('story_auction_copy', { text: 'a', gameOnly: true });
    await state().stop(false);
    expect(native.unregister).toHaveBeenCalledTimes(1);
    expect(native.invoke).toHaveBeenCalledWith('story_auction_close');
    state().setKey('Alt+F6');
    await state().start();
    native.register.mock.calls[0][1]({ state: 'Pressed' });
    expect(state().busy).toBe(false);
    press();
    await vi.waitFor(() => expect(state().phase).toBe('done'));
    expect(native.unregister).toHaveBeenCalledTimes(2);
    await state().copy('previous');
    expect(state()).toMatchObject({ cursor: 1, phase: 'paused' });
    await state().copy('repeat');
    expect(native.invoke).toHaveBeenLastCalledWith('story_auction_copy', { text: 'a', gameOnly: false });
    expect(state().cursor).toBe(1);
    await state().stop(true);
    expect(state()).toMatchObject({ phase: 'idle', lines: [], draft: '', cursor: 0 });
  });

  it('skips background events and failed writes and never rolls back for a failed preview', async () => {
    state().edit('1\n2');
    await state().start();
    native.invoke.mockResolvedValueOnce(false);
    await state().copy('next');
    expect(state().cursor).toBe(0);
    expect(native.invoke).toHaveBeenCalledTimes(1);
    native.invoke.mockRejectedValueOnce(new Error());
    await state().copy('next');
    expect(state()).toMatchObject({ cursor: 0, error: 'copyError' });
    native.invoke.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error());
    await state().copy('next');
    await vi.waitFor(() => expect(state().error).toBe('previewError'));
    expect(state().cursor).toBe(1);
    state().setPreview(false);
    native.invoke.mockClear();
    await Promise.all([state().copy('next'), state().copy('next')]);
    expect(native.invoke).toHaveBeenCalledTimes(1);
    expect(state().phase).toBe('done');
    await state().stop(true);
  });
});
