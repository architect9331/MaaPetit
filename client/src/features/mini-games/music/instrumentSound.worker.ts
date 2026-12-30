import { detectMelodyNotes } from '@/features/mini-games/music/core/dsp';
import { PREVIEW_RATE, recorderBank, renderInstrument } from '@/features/mini-games/music/core/instrumentSound';
import type { RecorderBank } from '@/features/mini-games/music/core/instrumentSound';
import type { InstrumentPlayback } from '@/features/mini-games/music/core/instrumentPlayback';

type Request = { pcm: Float32Array } | { playback: InstrumentPlayback; bank?: RecorderBank };
const scope = self as unknown as {
  onmessage: (e: MessageEvent<Request>) => void;
  postMessage: (data: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = ({ data }) => {
  try {
    if ('pcm' in data) {
      const notes = detectMelodyNotes(data.pcm, PREVIEW_RATE, { maxPolyphony: 1, minNoteSeconds: 0.13 });
      const bank = recorderBank(notes, data.pcm);
      scope.postMessage({ bank }, bank.samples.map(s => s.buffer as ArrayBuffer));
    } else {
      const pcm = renderInstrument(data.playback, data.bank);
      scope.postMessage({ pcm }, [pcm.buffer as ArrayBuffer]);
    }
  } catch {
    scope.postMessage({ failed: true });
  }
};
