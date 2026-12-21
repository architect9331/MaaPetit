import { Copy, Pause, Play, SkipBack } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { SwitchTrack } from '@/components/ui/SwitchTrack';
import type { StoryWords } from '../locales';
import { useStory } from '../store';

const keys = ['Ctrl', 'Alt', 'Ctrl+Shift', 'Shift', ''].flatMap(modifier =>
  [1, 2, 3, 4, 6, 7, 8, 9, 10, 11].map(n => [modifier, 'F' + n].filter(Boolean).join('+'))
).filter(key => key !== 'Alt+F4');

export function SessionControls({ words }: { words: StoryWords }) {
  const { hotkey, setKey, preview, setPreview, phase, busy, cursor, lines, copy } = useStory();
  return (
    <>
      {phase !== 'idle' && (
        <section className="rounded-xl border border-border bg-bg-secondary p-4">
          <div className="flex justify-between text-sm font-medium">
            <span>{words[phase]}</span>
            <span className="tabular-nums">{cursor} / {lines.length}</span>
          </div>
          <div className="my-3 h-1.5 overflow-hidden rounded-full bg-bg-tertiary">
            <div className="h-full rounded-full bg-cta-bg" style={{ width: (100 * cursor / lines.length) + '%' }} />
          </div>
          <p aria-live="polite" className="max-h-36 overflow-auto text-sm leading-6 break-words select-text">
            {cursor ? lines[cursor - 1] : hotkey + ' · ' + words.next}
          </p>
          <div className="mt-3 flex gap-2">
            <Button variant="secondary" size="sm" icon={<SkipBack size={14} />} disabled={cursor < 2 || busy}
              onClick={() => void copy('previous')}>{words.previous}</Button>
            <Button variant="secondary" size="sm" icon={<Copy size={14} />} disabled={!cursor || busy}
              onClick={() => void copy('repeat')}>{words.repeat}</Button>
          </div>
        </section>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <label className="flex items-center gap-3">{words.next}
          <select className="mp-input mp-control-sm" value={hotkey}
            disabled={busy || phase === 'running' || phase === 'done'} onChange={e => setKey(e.target.value)}>
            {keys.map(key => <option key={key}>{key}</option>)}
          </select>
        </label>
        <label className="flex cursor-pointer items-center gap-2">{words.preview}
          <input type="checkbox" className="peer sr-only" checked={preview} onChange={e => setPreview(e.target.checked)} />
          <SwitchTrack checked={preview} />
        </label>
      </div>
    </>
  );
}

export function SessionFooter({ words }: { words: StoryWords }) {
  const { busy, lines, phase, start, stop } = useStory();
  const running = phase === 'running';
  return (
    <>
      {phase !== 'idle' && (
        <Button variant="secondary" disabled={busy} onClick={() => void stop(true)}>{words.end}</Button>
      )}
      {phase !== 'done' && (
        <Button variant="primary" disabled={busy || !lines.length} icon={running ? <Pause size={15} /> : <Play size={15} />}
          onClick={() => void (running ? stop(false) : start())}>
          {running ? words.pause : phase === 'paused' ? words.resume : words.start}
        </Button>
      )}
    </>
  );
}
