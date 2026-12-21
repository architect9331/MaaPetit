import { create } from 'zustand';
import { parseStories } from './core/parser';
import { selectStory, type Selection } from './core/queue';
import { copyStory } from './services/clipboard';
import { bindStoryKey } from './services/hotkey';
import { closeStoryPreview, showStoryPreview } from './services/overlay';
import { storyWords } from './locales';
import type { StorySession } from './types';

interface Actions {
  edit: (draft: string) => void;
  setKey: (hotkey: string) => void;
  setPreview: (enabled: boolean) => void;
  start: () => Promise<void>;
  stop: (clear: boolean) => Promise<void>;
  copy: (action: Selection) => Promise<void>;
}

// Session lifetime is independent of the panel and the resident assist master switch.
export const useStory = create<StorySession & Actions>((set, get) => {
  let release: (() => Promise<void>) | undefined;
  async function unbind() {
    if (!release) return;
    try {
      await release();
      release = undefined;
    } catch {
      // Keep the disabled binding for a cleanup retry before the next registration.
      set({ error: 'shortcutError' });
    }
  }

  function hide() {
    void closeStoryPreview().catch(() => set({ error: 'previewError' }));
  }

  return {
    draft: '', lines: [], cursor: 0, phase: 'idle', hotkey: 'Ctrl+F7',
    preview: true, busy: false, error: null,
    edit(draft) {
      if (get().phase === 'idle' && !get().busy) set({ draft, lines: parseStories(draft), error: null });
    },
    setKey(hotkey) {
      if (get().phase !== 'running' && !get().busy) set({ hotkey, error: null });
    },
    setPreview(preview) {
      set({ preview });
      if (!preview && get().phase !== 'idle') hide();
    },
    async start() {
      const { phase, busy, lines, hotkey } = get();
      if (busy || !lines.length || (phase !== 'idle' && phase !== 'paused')) return;
      set({ busy: true, error: null });
      try {
        await unbind();
        if (release) return;
        release = await bindStoryKey(hotkey, () => void get().copy('next'));
        set({ phase: 'running' });
      } catch {
        set({ error: 'shortcutError' });
      } finally {
        set({ busy: false });
      }
    },
    async stop(clear) {
      if (get().busy || (!clear && get().phase !== 'running')) return;
      set({ busy: true, error: null });
      await unbind();
      hide();
      if (clear) set({ phase: 'idle', draft: '', lines: [], cursor: 0, busy: false });
      else set({ phase: 'paused', busy: false });
    },
    async copy(action) {
      const { busy, phase, lines, cursor } = get();
      const gameOnly = action === 'next';
      if (busy || phase === 'idle' || (gameOnly && phase !== 'running')) return;
      const story = selectStory(lines, cursor, action);
      if (!story) return;
      set({ busy: true, error: null });
      try {
        if (!await copyStory(story.text, gameOnly)) return;
        const done = story.position === lines.length;
        set({ cursor: story.position, phase: done ? 'done' : phase === 'done' ? 'paused' : phase });
        if (gameOnly && get().preview) {
          void showStoryPreview(storyWords().copied, story.text, story.position, lines.length)
            .catch(() => set({ error: 'previewError' }));
        }
        if (done) await unbind();
      } catch {
        set({ error: 'copyError' });
        if (gameOnly && get().preview) {
          void showStoryPreview(storyWords().copyError, '', cursor, lines.length).catch(() => {});
        }
      } finally {
        set({ busy: false });
      }
    },
  };
});
