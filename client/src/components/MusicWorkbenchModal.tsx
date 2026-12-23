import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  AlertTriangle,
  AudioLines,
  Bookmark,
  BookOpen,
  Check,
  CircleAlert,
  ClipboardCopy,
  Download,
  FileAudio,
  FileMusic,
  Info,
  Loader2,
  Music2,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
} from 'lucide-react';
import { HandbookModal } from '@/components/handbook/HandbookUI';
import { MusicAutoPlayPanel } from '@/components/MusicAutoPlayPanel';
import { MusicBuguLibraryModal } from '@/components/MusicBuguLibraryModal';
import { MusicSourcePicker } from '@/components/MusicSourcePicker';
import { MusicTemplatesPanel } from '@/components/MusicTemplatesPanel';
import { MusicStaffMotif } from '@/components/starlightBazaar/BazaarMotifs';
import { isTauri } from '@/utils/paths';
import { pickNativeFiles } from '@/utils/nativeFilePicker';
import { encodeWavPcm16 } from '@/utils/music/wav';
import { buildRhythmTilePlan } from '@/utils/music/rhythmAnalysis';
import { MidiImportError, parseMidiFile, type MidiImport } from '@/utils/music/midiImport';
import type { BuguSheet, BuguSong } from '@/utils/music/buguLibrary';
import {
  VOCAL_MODEL_FILE,
  extractStereoForSeparation,
  type VocalSeparationRequest,
  type VocalSeparationResponse,
} from '@/utils/music/vocalSeparation';
import { ANCHOR_OPTIONS, midiNoteName, buildTilePlan } from '@/utils/music/tileMapping';
import {
  MAX_MUSIC_TEMPLATES,
  TEMPLATE_NAME_REQUIRED_ERROR,
  createMusicTemplate,
  deleteMusicTemplate,
  loadMusicTemplates,
  renameMusicTemplate,
  saveMusicTemplates,
  setMusicTemplateAnchor,
  suggestTemplateName,
  type MusicTemplate,
} from '@/utils/music/musicTemplates';
import {
  MUSIC_TILES,
  type MusicAnalysisMode,
  type MelodyAnalyzeRequest,
  type MelodyAnalyzeResponse,
  type NoteEvent,
  type RhythmAnalysis,
  type TileDefinition,
  type TileId,
  type TilePlan,
  type TileStep,
} from '@/utils/music/types';

export interface MusicWorkbenchModalProps {
  open: boolean;
  variant?: 'modal' | 'page';
  /** When true, renders the workbench body directly inside a host page tab without an outer HandbookModal shell. */
  embedded?: boolean;
  backBanner?: ReactNode;
  onClose: () => void;
}

type ClipOrigin = 'file' | 'mic' | 'system';
type CaptureMode = 'mic' | 'system';
type KeySelection = 'auto' | number;
type CopyState = 'idle' | 'copied' | 'failed';

interface Clip {
  name: string;
  buffer: AudioBuffer;
  origin: ClipOrigin;
}

interface Accompaniment {
  stem: Stem;
  sourceBuffer: AudioBuffer;
  start: number;
  end: number;
  buffer: AudioBuffer;
  blob: Blob;
  url: string;
  fileName: string;
}

interface VocalProgressState {
  stage: 'loading' | 'separating';
  percent: number;
  chunk?: number;
  chunks?: number;
}

interface MidiImportInfo extends MidiImport {
  name: string;
  selected: number;
}

interface BuguImportInfo {
  song: BuguSong;
  sheet: BuguSheet;
}

type Stem = 'instrumental' | 'vocals';

const MIN_TRIM_SECONDS = 0.2;
const MAX_RECORDING_SECONDS = 300;
const MAX_FILE_BYTES = 250 * 1024 * 1024;
const MAX_MIDI_BYTES = 10 * 1024 * 1024;
const WAVE_HEIGHT = 132;
const WAVE_BUCKETS = 520;
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5];
const TILE_BY_ID = Object.fromEntries(MUSIC_TILES.map((tile) => [tile.id, tile])) as Record<
  TileId,
  TileDefinition
>;

const TILE_TONE_ACCENTS: readonly string[] = [
  '#38bdf8', // Do
  '#818cf8', // Re
  '#a78bfa', // Mi
  '#fb7185', // Fa
  '#fbbf24', // Sol
  '#34d399', // La
  '#2dd4bf', // Si
  '#0ea5e9', // Do↑
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatSeconds(value: number, withTenths = true): string {
  const safe = Math.max(0, Number.isFinite(value) ? value : 0);
  const minutes = Math.floor(safe / 60);
  const seconds = safe - minutes * 60;
  return withTenths
    ? `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`
    : `${minutes}:${String(Math.floor(seconds)).padStart(2, '0')}`;
}

function formatRate(rate: number): string {
  return rate >= 1000 ? `${(rate / 1000).toFixed(rate % 1000 === 0 ? 0 : 1)} kHz` : `${rate} Hz`;
}

function tileText(tile: TileDefinition): string {
  return tile.high ? `${tile.label}↑` : tile.label;
}

function stepTooltip(t: (key: string, options?: Record<string, unknown>) => string, step: TileStep): string {
  return t('music.stepTooltip', {
    index: step.index + 1,
    from: step.tiles.map((hit) => midiNoteName(hit.sourceMidi)).join(' + '),
    tile: step.tiles.map((hit) => tileText(TILE_BY_ID[hit.tileId])).join(' + '),
    to: step.tiles.map((hit) => midiNoteName(hit.targetMidi)).join(' + '),
  });
}

/** Mix down to mono; all downstream pitch detection works on this one signal. */
function downmixToMono(buffer: AudioBuffer): Float32Array {
  const length = buffer.length;
  const channelCount = buffer.numberOfChannels;
  const mono = new Float32Array(length);
  if (channelCount === 0) return mono;
  const first = buffer.getChannelData(0);
  mono.set(first);
  for (let channel = 1; channel < channelCount; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) mono[i] += data[i];
  }
  if (channelCount > 1) {
    const scale = 1 / channelCount;
    for (let i = 0; i < length; i++) mono[i] *= scale;
  }
  return mono;
}

/** Decimate to a fixed number of max-amplitude buckets for a compact waveform. */
function computePeaks(samples: Float32Array, bucketCount: number): Float32Array {
  const peaks = new Float32Array(bucketCount);
  if (samples.length === 0) return peaks;
  for (let bucket = 0; bucket < bucketCount; bucket++) {
    const start = Math.floor((bucket * samples.length) / bucketCount);
    const end = Math.max(start + 1, Math.floor(((bucket + 1) * samples.length) / bucketCount));
    let peak = 0;
    for (let i = start; i < end && i < samples.length; i++) {
      const value = Math.abs(samples[i]);
      if (value > peak) peak = value;
    }
    peaks[bucket] = peak;
  }
  return peaks;
}

function readableError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'unknown';
}

export function MusicWorkbenchModal({
  open,
  variant = 'modal',
  embedded = false,
  backBanner,
  onClose,
}: MusicWorkbenchModalProps) {
  const { t, i18n } = useTranslation();

  const [clip, setClip] = useState<Clip | null>(null);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [notes, setNotes] = useState<NoteEvent[] | null>(null);
  const [rhythm, setRhythm] = useState<RhythmAnalysis | null>(null);
  const [analysisMode, setAnalysisMode] = useState<MusicAnalysisMode>('melody');
  const [analyzing, setAnalyzing] = useState(false);
  const [keySelection, setKeySelection] = useState<KeySelection>('auto');
  const [estimatedTonicPitchClass, setEstimatedTonicPitchClass] = useState<number | null>(null);
  const [waveWidth, setWaveWidth] = useState(640);

  const [recordingMode, setRecordingMode] = useState<CaptureMode | null>(null);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [loadingMidi, setLoadingMidi] = useState(false);
  const [midiImport, setMidiImport] = useState<MidiImportInfo | null>(null);
  const [buguImport, setBuguImport] = useState<BuguImportInfo | null>(null);
  const [buguLibraryOpen, setBuguLibraryOpen] = useState(false);
  const [buguInstrumentRevision, setBuguInstrumentRevision] = useState(0);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [templates, setTemplates] = useState<MusicTemplate[]>(() => loadMusicTemplates());
  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [recordingLimitReached, setRecordingLimitReached] = useState(false);
  const [stem, setStem] = useState<Stem | 'mix'>('mix');
  const [vocalProgress, setVocalProgress] = useState<VocalProgressState | null>(null);
  const [accompaniment, setAccompaniment] = useState<Accompaniment | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const stemAudioRef = useRef<HTMLAudioElement>(null);
  const [stemPlaying, setStemPlaying] = useState(false);
  const midiInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const resultSectionRef = useRef<HTMLElement>(null);
  const autoPlaySectionRef = useRef<HTMLDivElement>(null);
  const dragHandleRef = useRef<'start' | 'end' | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const playSessionRef = useRef(0);
  const playheadRef = useRef(0);
  const trimRef = useRef({ start: 0, end: 0 });

  const workerRef = useRef<Worker | null>(null);
  const analyzeRequestIdRef = useRef(0);
  const vocalWorkerRef = useRef<Worker | null>(null);
  const vocalInFlightRef = useRef(false);
  const accompanimentRef = useRef<Accompaniment | null>(null);
  const vocalPendingMetaRef = useRef<{
    stem: Stem;
    sourceBuffer: AudioBuffer;
    name: string;
    start: number;
    end: number;
    mode: MusicAnalysisMode;
  } | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordingModeRef = useRef<CaptureMode | null>(null);

  trimRef.current = { start: trimStart, end: trimEnd };
  playheadRef.current = playhead;

  const mono = useMemo(() => (clip ? downmixToMono(clip.buffer) : null), [clip]);
  const peaks = useMemo(() => (mono ? computePeaks(mono, WAVE_BUCKETS) : null), [mono]);
  const plan: TilePlan | null = useMemo(() => {
    if (analysisMode === 'rhythm') return rhythm ? buildRhythmTilePlan(rhythm) : null;
    if (!notes || notes.length === 0) return null;
    if (keySelection !== 'auto') return buildTilePlan(notes, { anchorMidi: keySelection });
    return buildTilePlan(
      notes,
      estimatedTonicPitchClass === null ? {} : { tonicPitchClass: estimatedTonicPitchClass },
    );
  }, [analysisMode, notes, rhythm, keySelection, estimatedTonicPitchClass]);
  const activeTemplate = activeTemplateId
    ? (templates.find((template) => template.id === activeTemplateId) ?? null)
    : null;
  const trimmedDuration = Math.max(0, trimEnd - trimStart);

  const ensureAudioContext = () => {
    if (!audioContextRef.current) audioContextRef.current = new AudioContext();
    return audioContextRef.current;
  };

  const stopAnimation = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  const stopPlayback = (resetToStart = false) => {
    playSessionRef.current += 1;
    stopAnimation();
    const node = sourceNodeRef.current;
    if (node) {
      node.onended = null;
      try {
        node.stop();
      } catch {
        // The node may already have reached its scheduled stop time.
      }
      node.disconnect();
      sourceNodeRef.current = null;
    }
    setPlaying(false);
    if (resetToStart) setPlayhead(trimRef.current.start);
  };

  const clearAccompaniment = () => {
    setStemPlaying(false);
    if (accompanimentRef.current) {
      URL.revokeObjectURL(accompanimentRef.current.url);
      accompanimentRef.current = null;
    }
    setAccompaniment(null);
  };

  /** Stop a running separation; keep the warm worker when it is only idle. */
  const stopVocalWork = (clearResult: boolean) => {
    if (vocalInFlightRef.current) {
      vocalWorkerRef.current?.terminate();
      vocalWorkerRef.current = null;
    }
    vocalInFlightRef.current = false;
    vocalPendingMetaRef.current = null;
    setVocalProgress(null);
    if (clearResult) clearAccompaniment();
  };

  const startPlayback = async () => {
    stemAudioRef.current?.pause();
    if (!clip || playing) return;
    if (trimmedDuration < 0.05) return;
    const ctx = ensureAudioContext();
    try {
      await ctx.resume();
    } catch {
      // resume() failures surface as silence; the clip can still be analyzed.
    }
    let offset = playheadRef.current;
    if (offset < trimStart + 0.005 || offset >= trimEnd - 0.03) offset = trimStart;
    const node = ctx.createBufferSource();
    node.buffer = clip.buffer;
    node.playbackRate.value = playbackRate;
    node.connect(ctx.destination);
    const session = ++playSessionRef.current;
    const startedAt = ctx.currentTime;
    const rate = playbackRate;
    const endAt = trimEnd;
    sourceNodeRef.current = node;
    setPlaying(true);
    setPlayhead(offset);

    const tick = () => {
      if (playSessionRef.current !== session) return;
      const current = offset + (ctx.currentTime - startedAt) * rate;
      if (current >= endAt) {
        setPlayhead(endAt);
        return;
      }
      setPlayhead(current);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    node.onended = () => {
      if (playSessionRef.current !== session) return;
      stopAnimation();
      sourceNodeRef.current = null;
      setPlaying(false);
      setPlayhead(endAt);
    };
    node.start(0, offset);
    node.stop(ctx.currentTime + (endAt - offset) / rate + 0.015);
  };

  const invalidateAnalysis = () => {
    workerRef.current?.terminate();
    workerRef.current = null;
    analyzeRequestIdRef.current += 1;
    stopVocalWork(true);
    setAnalyzing(false);
    setNotes(null);
    setRhythm(null);
    setEstimatedTonicPitchClass(null);
    setActiveTemplateId(null);
    setTemplateError(null);
    setAnalyzeError(null);
    setCopyState('idle');
  };

  const applyClip = (buffer: AudioBuffer, name: string, origin: ClipOrigin) => {
    stopPlayback(false);
    setClip({ name, buffer, origin });
    setTrimStart(0);
    setTrimEnd(buffer.duration);
    setPlayhead(0);
    trimRef.current = { start: 0, end: buffer.duration };
    analyzeRequestIdRef.current += 1;
    setAnalyzing(false);
    setNotes(null);
    setRhythm(null);
    setEstimatedTonicPitchClass(null);
    setActiveTemplateId(null);
    setTemplateError(null);
    setAnalyzeError(null);
    setKeySelection('auto');
    setSourceError(null);
    setCopyState('idle');
    setMidiImport(null);
    setBuguImport(null);
    stopVocalWork(true);
  };

  const handleModeChange = (nextMode: MusicAnalysisMode) => {
    if (nextMode === analysisMode) return;
    if (nextMode === 'rhythm' && (midiImport || buguImport)) return;
    analyzeRequestIdRef.current += 1;
    stopVocalWork(false);
    setAnalyzing(false);
    setAnalysisMode(nextMode);
    setMidiImport(null);
    setBuguImport(null);
    setNotes(null);
    setRhythm(null);
    setEstimatedTonicPitchClass(null);
    setActiveTemplateId(null);
    setTemplateError(null);
    setAnalyzeError(null);
    setCopyState('idle');
    setKeySelection('auto');
  };

  const handleBuguSelect = (song: BuguSong, sheet: BuguSheet) => {
    stopPlayback(false);
    stemAudioRef.current?.pause();
    analyzeRequestIdRef.current += 1;
    stopVocalWork(true);
    setAnalyzing(false);
    setAnalyzeError(null);
    setSourceError(null);
    setTemplateError(null);
    setCopyState('idle');
    setRecordingLimitReached(false);
    setMidiImport(null);
    setClip(null);
    setTrimStart(0);
    setTrimEnd(0);
    setPlayhead(0);
    trimRef.current = { start: 0, end: 0 };
    setAnalysisMode('melody');
    setNotes(sheet.notes);
    setRhythm(null);
    setKeySelection('auto');
    setEstimatedTonicPitchClass(null);
    setActiveTemplateId(null);
    setBuguImport({ song, sheet });
    setBuguInstrumentRevision((revision) => revision + 1);
  };

  const handleOpenBuguLibrary = () => {
    stopPlayback(false);
    stemAudioRef.current?.pause();
    setBuguLibraryOpen(true);
  };

  const resetTrim = () => {
    if (!clip) return;
    if (playing) stopPlayback(false);
    invalidateAnalysis();
    setTrimStart(0);
    setTrimEnd(clip.buffer.duration);
    setPlayhead(0);
  };

  const changeTrim = (which: 'start' | 'end', rawValue: number) => {
    if (!clip || !Number.isFinite(rawValue)) return;
    const duration = clip.buffer.duration;
    const minLength = Math.min(MIN_TRIM_SECONDS, duration);
    let next: number;
    if (which === 'start') {
      next = clamp(rawValue, 0, Math.max(0, trimEnd - minLength));
      if (Math.abs(next - trimStart) < 1e-4) return;
    } else {
      next = clamp(rawValue, trimStart + minLength, duration);
      if (Math.abs(next - trimEnd) < 1e-4) return;
    }
    if (playing) stopPlayback(false);
    invalidateAnalysis();
    if (which === 'start') {
      setTrimStart(next);
      setPlayhead((current) => clamp(current, next, trimEnd));
    } else {
      setTrimEnd(next);
      setPlayhead((current) => clamp(current, trimStart, next));
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!clip || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    const duration = clip.buffer.duration;
    const xStart = (trimStart / duration) * rect.width;
    const xEnd = (trimEnd / duration) * rect.width;
    const distanceStart = Math.abs(x - xStart);
    const distanceEnd = Math.abs(x - xEnd);
    const threshold = 14;
    if (distanceStart <= threshold || distanceEnd <= threshold) {
      dragHandleRef.current = distanceStart <= distanceEnd ? 'start' : 'end';
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is an enhancement; dragging still works without it.
      }
      event.preventDefault();
      return;
    }
    if (playing) stopPlayback(false);
    setPlayhead(clamp((x / rect.width) * duration, trimStart, trimEnd));
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!dragHandleRef.current || !clip || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    changeTrim(dragHandleRef.current, ratio * clip.buffer.duration);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!dragHandleRef.current) return;
    dragHandleRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Capture may already have been released by the browser.
    }
  };

  const loadAudioFile = async (file: File) => {
    setSourceError(null);
    setRecordingLimitReached(false);
    if (file.size > MAX_FILE_BYTES) {
      setSourceError(i18n.t('music.fileTooLarge'));
      return;
    }
    setLoadingAudio(true);
    if (playing) stopPlayback(false);
    try {
      const arrayBuffer = await file.arrayBuffer();
      const ctx = ensureAudioContext();
      const buffer = await ctx.decodeAudioData(arrayBuffer);
      applyClip(buffer, file.name, 'file');
    } catch (error) {
      setSourceError(i18n.t('music.decodeFailed', { message: readableError(error) }));
    } finally {
      setLoadingAudio(false);
    }
  };

  const handleFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) await loadAudioFile(file);
  };

  const handlePickAudioFile = async () => {
    if (!isTauri()) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const [file] = await pickNativeFiles({
        filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus', 'webm'] }],
      });
      if (file) await loadAudioFile(file);
    } catch (error) {
      setSourceError(i18n.t('music.decodeFailed', { message: readableError(error) }));
    }
  };

  const loadMidiFile = async (file: File) => {
    setSourceError(null);
    setRecordingLimitReached(false);
    if (file.size > MAX_MIDI_BYTES) {
      setSourceError(i18n.t('music.midi.fileTooLarge'));
      return;
    }
    setLoadingMidi(true);
    try {
      if (playing) stopPlayback(false);
      analyzeRequestIdRef.current += 1;
      stopVocalWork(true);
      setAnalyzing(false);
      const parsed = parseMidiFile(await file.arrayBuffer());
      setClip(null);
      setTrimStart(0);
      setTrimEnd(0);
      setPlayhead(0);
      trimRef.current = { start: 0, end: 0 };
      setAnalysisMode('melody');
      setNotes(parsed.parts[parsed.lead].notes);
      setRhythm(null);
      setKeySelection('auto');
      setEstimatedTonicPitchClass(null);
      setActiveTemplateId(null);
      setTemplateError(null);
      setAnalyzeError(null);
      setCopyState('idle');
      setBuguImport(null);
      setMidiImport({ ...parsed, name: file.name, selected: parsed.lead });
    } catch (error) {
      setMidiImport(null);
      setNotes(null);
      if (error instanceof MidiImportError) {
        setSourceError(i18n.t(`music.midi.errors.${error.code}`, { message: error.message }));
      } else {
        setSourceError(i18n.t('music.midi.errors.invalid', { message: readableError(error) }));
      }
    } finally {
      setLoadingMidi(false);
    }
  };

  const handleMidiSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) await loadMidiFile(file);
  };

  const handlePickMidiFile = async () => {
    if (!isTauri()) {
      midiInputRef.current?.click();
      return;
    }
    try {
      const [file] = await pickNativeFiles({
        filters: [{ name: 'MIDI', extensions: ['mid', 'midi', 'kar'] }],
      });
      if (file) await loadMidiFile(file);
    } catch (error) {
      setSourceError(i18n.t('music.midi.errors.invalid', { message: readableError(error) }));
    }
  };

  const handleExportTrim = () => {
    if (!clip) return;
    const rate = clip.buffer.sampleRate;
    const startSample = Math.max(0, Math.round(trimStart * rate));
    const endSample = Math.min(clip.buffer.length, Math.round(trimEnd * rate));
    if (endSample <= startSample) return;
    const channels: Float32Array[] = [];
    for (let channel = 0; channel < clip.buffer.numberOfChannels; channel++) {
      channels.push(clip.buffer.getChannelData(channel).slice(startSample, endSample));
    }
    const encoded = encodeWavPcm16(channels, rate);
    const blob = new Blob([encoded], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const baseName = clip.name.replace(/\.[^/.]+$/, '') || 'audio';
    link.href = url;
    link.download = `${baseName}-trimmed.wav`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const handleExportAccompaniment = () => {
    if (!accompaniment) return;
    const link = document.createElement('a');
    link.href = accompaniment.url;
    link.download = accompaniment.fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const handleRateChange = (nextRate: number) => {
    if (playing) stopPlayback(false);
    setPlaybackRate(nextRate);
  };

  const runAnalysisWorker = (
    samples: Float32Array,
    sampleRate: number,
    requestId: number,
    mode: MusicAnalysisMode,
  ) => {
    try {
      let worker = workerRef.current;
      if (!worker) {
        worker = new Worker(new URL('../workers/melodyAnalyzer.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = (event: MessageEvent<MelodyAnalyzeResponse>) => {
          if (event.data.id !== analyzeRequestIdRef.current) return;
          setAnalyzing(false);
          if (event.data.type === 'done') {
            if (event.data.mode === 'rhythm') {
              setNotes(null);
              setRhythm(event.data.rhythm ?? { hits: [], bpm: null });
            } else {
              setRhythm(null);
              setNotes(event.data.notes);
              setEstimatedTonicPitchClass(event.data.estimatedTonicPitchClass ?? null);
            }
          } else {
            setNotes(null);
            setRhythm(null);
            setEstimatedTonicPitchClass(null);
            setAnalyzeError(i18n.t('music.workerFailed', { message: event.data.message }));
          }
        };
        worker.onerror = (event) => {
          setAnalyzing(false);
          setNotes(null);
          setRhythm(null);
          setEstimatedTonicPitchClass(null);
          setAnalyzeError(i18n.t('music.workerFailed', { message: event.message || 'worker' }));
          workerRef.current?.terminate();
          workerRef.current = null;
        };
        workerRef.current = worker;
      }
      const request: MelodyAnalyzeRequest = {
        type: 'analyze',
        id: requestId,
        samples,
        sampleRate,
        mode,
      };
      worker.postMessage(request, [samples.buffer as ArrayBuffer]);
    } catch (error) {
      setAnalyzing(false);
      setAnalyzeError(i18n.t('music.workerFailed', { message: readableError(error) }));
    }
  };

  const startVocalAnalysis = (sourceClip: Clip, requestId: number, mode: MusicAnalysisMode, stem: Stem) => {
    try {
      const stereo = extractStereoForSeparation(sourceClip.buffer, trimStart, trimEnd);
      let worker = vocalWorkerRef.current;
      if (!worker) {
        worker = new Worker(new URL('../workers/vocalSeparator.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = (event: MessageEvent<VocalSeparationResponse>) => {
          const data = event.data;
          if (!data || data.id !== analyzeRequestIdRef.current) return;
          if (data.type === 'progress') {
            setVocalProgress({
              stage: data.stage,
              percent: data.percent,
              chunk: data.chunk,
              chunks: data.chunks,
            });
            return;
          }
          vocalInFlightRef.current = false;
          setVocalProgress(null);
          if (data.type === 'error') {
            vocalPendingMetaRef.current = null;
            setAnalyzing(false);
            setNotes(null);
            setRhythm(null);
            setAnalyzeError(t('music.vocal.failed', { message: data.message }));
            return;
          }
          const meta = vocalPendingMetaRef.current;
          vocalPendingMetaRef.current = null;
          if (!meta) return;
          try {
            const ctx = ensureAudioContext();
            const instrumental = ctx.createBuffer(2, data.left.length, data.sampleRate);
            instrumental.copyToChannel(data.left, 0);
            instrumental.copyToChannel(data.right, 1);
            const wav = encodeWavPcm16([data.left, data.right], data.sampleRate);
            const blob = new Blob([wav], { type: 'audio/wav' });
            const url = URL.createObjectURL(blob);
            if (accompanimentRef.current) URL.revokeObjectURL(accompanimentRef.current.url);
            const baseName = meta.name.replace(/\.[^/.]+$/, '') || 'audio';
            const result: Accompaniment = {
              stem: meta.stem,
              sourceBuffer: meta.sourceBuffer,
              start: meta.start,
              end: meta.end,
              buffer: instrumental,
              blob,
              url,
              fileName: `${baseName}-${meta.stem}.wav`,
            };
            accompanimentRef.current = result;
            setAccompaniment(result);
            runAnalysisWorker(
              downmixToMono(instrumental),
              data.sampleRate,
              requestId,
              meta.mode,
            );
          } catch (error) {
            setAnalyzing(false);
            setAnalyzeError(t('music.vocal.failed', { message: readableError(error) }));
          }
        };
        worker.onerror = (event) => {
          vocalInFlightRef.current = false;
          vocalPendingMetaRef.current = null;
          setVocalProgress(null);
          setAnalyzing(false);
          setNotes(null);
          setRhythm(null);
          setAnalyzeError(t('music.vocal.failed', { message: event.message || 'worker' }));
          vocalWorkerRef.current?.terminate();
          vocalWorkerRef.current = null;
        };
        vocalWorkerRef.current = worker;
      }
      vocalInFlightRef.current = true;
      vocalPendingMetaRef.current = {
        stem,
        sourceBuffer: sourceClip.buffer,
        name: sourceClip.name,
        start: trimStart,
        end: trimEnd,
        mode,
      };
      setVocalProgress({ stage: 'loading', percent: 0 });
      const base = document.baseURI;
      const request: VocalSeparationRequest = {
        type: 'separate',
        stem,
        id: requestId,
        left: stereo.left,
        right: stereo.right,
        modelUrl: new URL(VOCAL_MODEL_FILE, base).href,
        wasmBaseUrl: new URL('ort/', base).href,
      };
      worker.postMessage(request, [stereo.left.buffer as ArrayBuffer, stereo.right.buffer as ArrayBuffer]);
    } catch (error) {
      vocalInFlightRef.current = false;
      vocalPendingMetaRef.current = null;
      setVocalProgress(null);
      setAnalyzing(false);
      setAnalyzeError(t('music.vocal.failed', { message: readableError(error) }));
    }
  };

  const handleAnalyze = () => {
    if (!clip || !mono || analyzing) return;
    if (stem !== 'mix' && trimmedDuration > MAX_RECORDING_SECONDS) {
      setAnalyzeError(t('music.match.limit'));
      return;
    }
    if (trimmedDuration < MIN_TRIM_SECONDS) {
      setAnalyzeError(t('music.trimTooShort'));
      return;
    }
    if (playing) stopPlayback(false);
    setAnalyzeError(null);
    setNotes(null);
    setRhythm(null);
    setActiveTemplateId(null);
    setTemplateError(null);
    setCopyState('idle');
    setAnalyzing(true);
    setVocalProgress(null);
    const requestId = ++analyzeRequestIdRef.current;
    const rate = clip.buffer.sampleRate;
    const existing = accompanimentRef.current;
    const cacheHit =
      stem !== 'mix' &&
      existing !== null &&
      existing.stem === stem &&
      existing.sourceBuffer === clip.buffer &&
      Math.abs(existing.start - trimStart) < 1e-3 &&
      Math.abs(existing.end - trimEnd) < 1e-3;
    if (stem !== 'mix' && !cacheHit) {
      startVocalAnalysis(clip, requestId, analysisMode, stem);
      return;
    }
    if (cacheHit && existing) {
      runAnalysisWorker(downmixToMono(existing.buffer), existing.buffer.sampleRate, requestId, analysisMode);
      return;
    }
    const startSample = Math.max(0, Math.round(trimStart * rate));
    const endSample = Math.min(clip.buffer.length, Math.round(trimEnd * rate));
    const samples = mono.slice(startSample, endSample);
    runAnalysisWorker(samples, rate, requestId, analysisMode);
  };

  const copySequence = async () => {
    if (!plan) return;
    const sequenceText = plan.steps
      .map((step) => step.tiles.map((hit) => tileText(TILE_BY_ID[hit.tileId])).join(' + '))
      .join(' → ');
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    try {
      await navigator.clipboard.writeText(sequenceText);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopyState('idle');
    }, 2400);
  };

  const handleSaveTemplate = () => {
    if (!plan || activeTemplate) return;
    if (analysisMode === 'melody' && (!notes || notes.length === 0)) return;
    if (analysisMode === 'rhythm' && !rhythm) return;
    if (templates.length >= MAX_MUSIC_TEMPLATES) {
      setTemplateError(t('music.templates.limitReached', { n: MAX_MUSIC_TEMPLATES }));
      return;
    }
    try {
      const fallback = t('music.templates.defaultName');
      const name = suggestTemplateName(
        midiImport?.name ?? buguImport?.song.title ?? clip?.name ?? fallback,
        templates.map((template) => template.name),
        fallback,
      );
      const template =
        analysisMode === 'rhythm'
          ? createMusicTemplate({ name, mode: 'rhythm', rhythm })
          : createMusicTemplate({
              name,
              notes: notes ?? [],
              // Persist the resolved tonic when the reference detector supplied
              // one, so a saved template reopens with the same Do in a fresh session.
              anchorMidi: keySelection === 'auto' ? (estimatedTonicPitchClass === null ? null : plan.anchorMidi) : keySelection,
            });
      const updated = [...templates, template];
      if (!saveMusicTemplates(updated)) {
        setTemplateError(t('music.templates.saveFailed'));
        return;
      }
      setTemplates(updated);
      setActiveTemplateId(template.id);
      setTemplateError(null);
    } catch (error) {
      if (error instanceof Error && error.message === TEMPLATE_NAME_REQUIRED_ERROR) {
        setTemplateError(t('music.templates.nameRequired'));
      } else {
        setTemplateError(t('music.templates.saveFailed'));
      }
    }
  };

  const handleRenameTemplate = (id: string, name: string): boolean => {
    if (!templates.some((template) => template.id === id)) return false;
    try {
      const updated = renameMusicTemplate(templates, id, name);
      if (!saveMusicTemplates(updated)) {
        setTemplateError(t('music.templates.saveFailed'));
        return false;
      }
      setTemplates(updated);
      setTemplateError(null);
      return true;
    } catch (error) {
      if (error instanceof Error && error.message === TEMPLATE_NAME_REQUIRED_ERROR) {
        setTemplateError(t('music.templates.nameRequired'));
      } else {
        setTemplateError(t('music.templates.saveFailed'));
      }
      return false;
    }
  };

  const handleDeleteTemplate = (id: string) => {
    const updated = deleteMusicTemplate(templates, id);
    if (updated === templates) return;
    if (!saveMusicTemplates(updated)) {
      setTemplateError(t('music.templates.saveFailed'));
      return;
    }
    setTemplates(updated);
    if (activeTemplateId === id) setActiveTemplateId(null);
    setTemplateError(null);
  };

  const handleUseTemplate = (id: string) => {
    const template = templates.find((item) => item.id === id);
    if (!template) return;
    if (playing) stopPlayback(false);
    analyzeRequestIdRef.current += 1;
    stopVocalWork(true);
    setAnalyzing(false);
    setAnalyzeError(null);
    setCopyState('idle');
    setTemplateError(null);
    setRecordingLimitReached(false);
    setMidiImport(null);
    setBuguImport(null);
    setEstimatedTonicPitchClass(null);
    setClip(null);
    setTrimStart(0);
    setTrimEnd(0);
    setPlayhead(0);
    trimRef.current = { start: 0, end: 0 };
    if (template.mode === 'rhythm') {
      setAnalysisMode('rhythm');
      setNotes(null);
      setRhythm(template.rhythm ?? { hits: [], bpm: null });
      setKeySelection('auto');
    } else {
      setAnalysisMode('melody');
      setNotes(template.notes);
      setRhythm(null);
      setKeySelection(template.anchorMidi === null ? 'auto' : template.anchorMidi);
    }
    setActiveTemplateId(template.id);
    // Let the restored result render first, then bring the auto-play controls into view.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        autoPlaySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  };

  const handleAnchorChange = (next: KeySelection) => {
    if (activeTemplate?.mode === 'rhythm') return;
    setKeySelection(next);
    if (!activeTemplateId) return;
    const updated = setMusicTemplateAnchor(
      templates,
      activeTemplateId,
      next === 'auto' ? null : next,
    );
    if (updated === templates) return;
    setTemplates(updated);
    if (saveMusicTemplates(updated)) {
      setTemplateError(null);
    } else {
      setTemplateError(t('music.templates.saveFailed'));
    }
  };

  const finalizeRecording = async (blob: Blob, mode: CaptureMode) => {
    setRecordingMode(null);
    recordingModeRef.current = null;
    if (blob.size === 0) {
      setSourceError(i18n.t('music.decodeRecordingFailed', { message: 'empty recording' }));
      return;
    }
    setLoadingAudio(true);
    try {
      const ctx = ensureAudioContext();
      const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
      applyClip(buffer, i18n.t(mode === 'mic' ? 'music.micClipName' : 'music.systemClipName'), mode);
    } catch (error) {
      setSourceError(i18n.t('music.decodeRecordingFailed', { message: readableError(error) }));
    } finally {
      setLoadingAudio(false);
    }
  };

  const startRecording = async (mode: CaptureMode) => {
    if (recordingMode || loadingAudio || loadingMidi) return;
    setSourceError(null);
    setRecordingLimitReached(false);
    let stream: MediaStream | null = null;
    try {
      if (mode === 'mic') {
        if (!navigator.mediaDevices?.getUserMedia) {
          setSourceError(i18n.t('music.captureUnsupported'));
          return;
        }
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          video: false,
        });
      } else {
        if (!navigator.mediaDevices?.getDisplayMedia) {
          setSourceError(i18n.t('music.systemUnsupported'));
          return;
        }
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          // Hint to Chromium-based runtimes that monitor surfaces should offer
          // their system-audio track as well. Older runtimes ignore the hint and
          // the picker still lets the user choose a tab/window with audio.
          systemAudio: 'include',
        } as DisplayMediaStreamOptions & { systemAudio?: 'include' });
        if (stream.getAudioTracks().length === 0) {
          stream.getTracks().forEach((track) => track.stop());
          stream = null;
          setSourceError(i18n.t('music.systemNoAudio'));
          return;
        }
      }
      if (typeof MediaRecorder === 'undefined') {
        stream.getTracks().forEach((track) => track.stop());
        setSourceError(i18n.t('music.captureUnsupported'));
        return;
      }
      let mimeType = '';
      for (const candidate of [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
      ]) {
        if (MediaRecorder.isTypeSupported(candidate)) {
          mimeType = candidate;
          break;
        }
      }
      // Screen capture always carries a video track. Keep that track alive (stopping it
      // would end the capture session), but hand MediaRecorder an audio-only view so an
      // audio MIME type can start reliably instead of falling back to video recording.
      const recordingStream = new MediaStream(stream.getAudioTracks());
      let recorder: MediaRecorder;
      try {
        recorder = mimeType ? new MediaRecorder(recordingStream, { mimeType }) : new MediaRecorder(recordingStream);
      } catch {
        recorder = new MediaRecorder(recordingStream);
      }
      if (playing) stopPlayback(false);
      const capturedStream = stream;
      recorderRef.current = recorder;
      streamRef.current = capturedStream;
      chunksRef.current = [];
      recordingModeRef.current = mode;
      setRecordingMode(mode);
      setRecordingSeconds(0);
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      const requestStop = () => {
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // Already stopping.
          }
        }
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || mimeType || 'audio/webm',
        });
        chunksRef.current = [];
        recorderRef.current = null;
        if (streamRef.current === capturedStream) streamRef.current = null;
        for (const track of capturedStream.getTracks()) {
          track.removeEventListener('ended', requestStop);
          track.stop();
        }
        void finalizeRecording(blob, mode);
      };
      for (const track of capturedStream.getTracks()) track.addEventListener('ended', requestStop);
      recorder.start(250);
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (streamRef.current === stream) streamRef.current = null;
      if (recorderRef.current) {
        const recorder = recorderRef.current;
        recorder.onstop = null;
        recorder.ondataavailable = null;
        recorderRef.current = null;
      }
      chunksRef.current = [];
      recordingModeRef.current = null;
      setRecordingMode(null);
      const name =
        error && typeof error === 'object' && 'name' in error ? String((error as { name?: unknown }).name) : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setSourceError(i18n.t(mode === 'mic' ? 'music.micDenied' : 'music.captureCancelled'));
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setSourceError(i18n.t('music.micMissing'));
      } else if (name === 'NotSupportedError' || name === 'TypeError') {
        setSourceError(i18n.t(mode === 'system' ? 'music.systemUnsupported' : 'music.captureUnsupported'));
      } else {
        setSourceError(i18n.t('music.captureFailed', { message: readableError(error) }));
      }
    }
  };

  const stopRecording = () => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    try {
      recorder.stop();
    } catch {
      // The recorder finished while the click was being processed.
    }
  };

  const handleSourceButton = (mode: CaptureMode) => {
    if (recordingMode === mode) {
      stopRecording();
    } else if (!recordingMode) {
      void startRecording(mode);
    }
  };

  // Recording timer and a five-minute safety stop for long captures.
  useEffect(() => {
    if (!recordingMode) return;
    setRecordingSeconds(0);
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Math.min(MAX_RECORDING_SECONDS, Math.floor((Date.now() - startedAt) / 1000));
      setRecordingSeconds(elapsed);
    }, 250);
    // A dedicated timeout stops both capture modes at the same five-minute
    // boundary, rather than waiting for the next whole-second tick.
    const limitTimer = window.setTimeout(() => {
      setRecordingSeconds(MAX_RECORDING_SECONDS);
      setRecordingLimitReached(true);
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Already stopping.
        }
      }
    }, MAX_RECORDING_SECONDS * 1000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(limitTimer);
    };
  }, [recordingMode]);

  // Keep the canvas backing store in sync with its responsive CSS width.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || !clip || !canvas) return;
    const update = () => setWaveWidth(Math.max(120, canvas.clientWidth || 640));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [open, clip]);

  // Redraw the waveform, selection tint, handles and playhead.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !clip || !peaks) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, waveWidth);
    const height = WAVE_HEIGHT;
    const targetWidth = Math.round(width * dpr);
    const targetHeight = Math.round(height * dpr);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const duration = clip.buffer.duration;
    if (duration <= 0) return;
    let maxPeak = 0;
    for (const value of peaks) if (value > maxPeak) maxPeak = value;
    const scale = maxPeak > 1e-6 ? 1 / maxPeak : 0;
    const xStart = (trimStart / duration) * width;
    const xEnd = (trimEnd / duration) * width;

    ctx.fillStyle = 'rgba(14, 165, 233, 0.10)';
    ctx.fillRect(xStart, 0, Math.max(0, xEnd - xStart), height);

    const mid = height / 2;
    const barStep = width / peaks.length;
    const barWidth = Math.max(1, barStep * 0.68);
    for (let i = 0; i < peaks.length; i++) {
      const x = i * barStep;
      const centerX = x + barStep / 2;
      const inSelection = centerX >= xStart && centerX <= xEnd;
      const barHeight = Math.max(1, peaks[i] * scale * (height * 0.4));
      ctx.fillStyle = inSelection ? '#0ea5e9' : 'rgba(148, 163, 184, 0.62)';
      ctx.fillRect(x, mid - barHeight, Math.min(barStep, barWidth), barHeight * 2);
    }

    ctx.fillStyle = '#0284c7';
    for (const handleX of [xStart, xEnd]) {
      ctx.fillRect(clamp(handleX - 1.5, 0, width - 3), 0, 3, height);
      const gripWidth = 8;
      const gripHeight = 30;
      ctx.beginPath();
      const rx = clamp(handleX - gripWidth / 2, 0, Math.max(0, width - gripWidth));
      const ry = mid - gripHeight / 2;
      ctx.roundRect(rx, ry, gripWidth, gripHeight, 4);
      ctx.fill();
    }

    if (playhead >= 0 && playhead <= duration) {
      const playX = (playhead / duration) * width;
      ctx.fillStyle = '#e11d48';
      ctx.fillRect(clamp(playX - 1, 0, width - 2), 0, 2, height);
    }
  }, [clip, peaks, playhead, trimEnd, trimStart, waveWidth]);

  // Stop hidden playback/capture and clean up long-lived resources.
  useEffect(() => {
    if (open) return;
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore.
        }
      }
      recorderRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    chunksRef.current = [];
    recordingModeRef.current = null;
    setRecordingMode(null);
    if (vocalInFlightRef.current) {
      vocalWorkerRef.current?.terminate();
      vocalWorkerRef.current = null;
    }
    vocalInFlightRef.current = false;
    vocalPendingMetaRef.current = null;
    setVocalProgress(null);
    if (accompanimentRef.current) {
      URL.revokeObjectURL(accompanimentRef.current.url);
      accompanimentRef.current = null;
      setAccompaniment(null);
    }
    if (sourceNodeRef.current) {
      playSessionRef.current += 1;
      stopAnimation();
      const node = sourceNodeRef.current;
      node.onended = null;
      try {
        node.stop();
      } catch {
        // Ignore.
      }
      node.disconnect();
      sourceNodeRef.current = null;
      setPlaying(false);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      playSessionRef.current += 1;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      const node = sourceNodeRef.current;
      if (node) {
        node.onended = null;
        try {
          node.stop();
        } catch {
          // Ignore.
        }
        node.disconnect();
      }
      const recorder = recorderRef.current;
      if (recorder) {
        recorder.onstop = null;
        recorder.ondataavailable = null;
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // Ignore.
          }
        }
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
      workerRef.current?.terminate();
      workerRef.current = null;
      vocalWorkerRef.current?.terminate();
      vocalWorkerRef.current = null;
      if (accompanimentRef.current) URL.revokeObjectURL(accompanimentRef.current.url);
      accompanimentRef.current = null;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        void audioContextRef.current.close().catch(() => undefined);
      }
    };
  }, []);

  const recordingLimitLabel = formatSeconds(MAX_RECORDING_SECONDS, false);
  const recordingClock = formatSeconds(recordingSeconds, false);
  const recordingStatus =
    recordingMode === 'mic'
      ? t('music.micRecording', { time: recordingClock, limit: recordingLimitLabel })
      : recordingMode === 'system'
        ? t('music.systemRecording', { time: recordingClock, limit: recordingLimitLabel })
        : '';
  const canStartSource = !recordingMode && !loadingAudio && !loadingMidi;
  const canAnalyze = Boolean(clip) && !analyzing && trimmedDuration >= MIN_TRIM_SECONDS;
  const hasAnalysis = analysisMode === 'rhythm' ? rhythm !== null : notes !== null;
  const analysisActionLabel = buguImport
    ? t('music.library.importedTitle')
    : midiImport
    ? t('music.midi.imported')
    : analyzing
    ? vocalProgress
      ? vocalProgress.stage === 'loading'
        ? t('music.vocal.analyzingLoading')
        : t('music.vocal.analyzingProgress', { percent: vocalProgress.percent })
      : t('music.analyzing')
    : hasAnalysis && clip
      ? t('music.reanalyze')
      : analysisMode === 'rhythm'
        ? t('music.rhythm.analyze')
        : t('music.analyze');
  const templateActionsDisabled = Boolean(recordingMode || loadingAudio || loadingMidi || analyzing);
  const resultBadge =
    plan && plan.foldedCount > 0 ? (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-warning/35 bg-warning/10 px-2.5 py-1 text-caption font-medium text-text-primary">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
        {t('music.foldedCount', { n: plan.foldedCount })}
      </span>
    ) : null;
  const snappedBadge =
    plan && plan.snappedCount > 0 ? (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg-primary px-2.5 py-1 text-caption font-medium text-text-secondary">
        <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t('music.snappedCount', { n: plan.snappedCount })}
      </span>
    ) : null;
  const collapsedBadge =
    plan && plan.collapsedCount > 0 ? (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-warning/35 bg-warning/10 px-2.5 py-1 text-caption font-medium text-text-primary">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
        {t('music.collapsedCount', { n: plan.collapsedCount })}
      </span>
    ) : null;
  const droppedBadge =
    plan && plan.droppedCount > 0 ? (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-warning/35 bg-warning/10 px-2.5 py-1 text-caption font-medium text-text-primary">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
        {t('music.droppedCount', { n: plan.droppedCount })}
      </span>
    ) : null;

  const workbenchBody = (
      <div className="mx-auto w-full max-w-5xl space-y-4 pb-6" data-testid="music-workbench">
        <section className="relative overflow-hidden rounded-xl border border-border bg-bg-elevated p-4 shadow-[var(--mp-card-shadow)] md:p-5">
          <MusicStaffMotif className="opacity-[0.09] dark:opacity-[0.14]" />
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-reading font-semibold text-text-primary">
              <AudioLines className="h-4 w-4 text-accent" aria-hidden="true" />
              {t('music.inputTitle')}
            </h2>
            <span className="inline-flex items-center gap-1.5 text-caption font-medium text-text-secondary">
              <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              {t('music.localBadge')}
            </span>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac"
            className="hidden"
            onChange={(event) => void handleFileSelected(event)}
            data-testid="music-file-input"
          />
          <input
            ref={midiInputRef}
            type="file"
            accept=".mid,.midi,audio/midi,audio/x-midi"
            className="hidden"
            onChange={(event) => void handleMidiSelected(event)}
            data-testid="music-midi-input"
          />
          <MusicSourcePicker
            canStart={canStartSource}
            recordingMode={recordingMode}
            onLibrary={handleOpenBuguLibrary}
            onUpload={handlePickAudioFile}
            onMidi={handlePickMidiFile}
            onRecord={handleSourceButton}
          />

          {(loadingAudio || loadingMidi) && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2 text-caption text-text-primary" role="status">
              <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
              {loadingMidi ? t('music.midi.loading') : t('music.loadingAudio')}
            </div>
          )}
          {recordingMode && (
            <div
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-error/30 bg-error/[0.06] px-3 py-2 text-caption text-text-primary"
              role="status"
              aria-live="polite"
            >
              <span className="flex items-center gap-2 font-medium">
                <span className="relative flex h-2 w-2" aria-hidden="true">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-error opacity-60" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-error" />
                </span>
                {recordingStatus}
              </span>
              <button
                type="button"
                onClick={stopRecording}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg-elevated px-2.5 py-1 text-caption font-semibold text-text-primary transition-colors hover:border-accent/50 hover:bg-accent/10"
              >
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                {t('music.stopRecording')}
              </button>
            </div>
          )}
          {recordingLimitReached && !recordingMode && (
            <div
              className="mt-3 flex items-start gap-2 rounded-lg border border-accent/30 bg-accent/[0.06] px-3 py-2 text-caption leading-relaxed text-text-primary"
              role="status"
              data-testid="music-recording-limit-notice"
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>{t('music.recordingLimitReached', { limit: recordingLimitLabel })}</span>
            </div>
          )}
          {sourceError && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5 text-caption leading-relaxed text-text-primary"
            >
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <span className="min-w-0 whitespace-pre-line">{sourceError}</span>
            </div>
          )}
        </section>

        {clip && (
          <section className="rounded-xl border border-border bg-bg-elevated p-4 shadow-[var(--mp-card-shadow)] md:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <AudioLines className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <h2 className="text-reading font-semibold text-text-primary">{t('music.clipTitle')}</h2>
              </div>
              <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-bg-primary px-2.5 py-1 text-caption text-text-secondary">
                <FileAudio className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                <span className="max-w-[260px] truncate font-medium text-text-primary">{clip.name}</span>
                <span className="text-text-muted" aria-hidden="true">·</span>
                <span className="whitespace-nowrap">
                  {t('music.clipMeta', {
                    duration: formatSeconds(clip.buffer.duration),
                    rate: formatRate(clip.buffer.sampleRate),
                    channels: clip.buffer.numberOfChannels,
                  })}
                </span>
              </span>
            </div>

            <div className="mt-3 rounded-xl border border-border bg-bg-primary/70 p-2">
              <canvas
                ref={canvasRef}
                style={{ height: `${WAVE_HEIGHT}px`, width: '100%' }}
                className="block w-full cursor-crosshair touch-none select-none"
                role="img"
                aria-label={t('music.waveAria')}
                data-testid="music-waveform"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
              />
            </div>
            <p className="mt-1.5 text-caption leading-relaxed text-text-secondary">{t('music.trimHint')}</p>

            <div className="mt-3 flex flex-wrap items-end gap-2.5">
              <label className="flex flex-col gap-1 text-caption font-medium text-text-secondary">
                <span>{t('music.startLabel')}</span>
                <span className="flex items-center gap-1">
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, clip.buffer.duration - Math.min(MIN_TRIM_SECONDS, clip.buffer.duration))}
                    step={0.01}
                    value={Number(trimStart.toFixed(2))}
                    onChange={(event) => changeTrim('start', Number(event.target.value))}
                    aria-label={t('music.trimStartAria')}
                    className="h-8 w-20 rounded-lg border border-border bg-bg-primary px-2 text-right text-caption tabular-nums text-text-primary outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
                    data-testid="music-trim-start"
                  />
                  <span className="text-caption text-text-muted">{t('music.secondsUnit')}</span>
                </span>
              </label>
              <label className="flex flex-col gap-1 text-caption font-medium text-text-secondary">
                <span>{t('music.endLabel')}</span>
                <span className="flex items-center gap-1">
                  <input
                    type="number"
                    min={Math.min(MIN_TRIM_SECONDS, clip.buffer.duration)}
                    max={clip.buffer.duration}
                    step={0.01}
                    value={Number(trimEnd.toFixed(2))}
                    onChange={(event) => changeTrim('end', Number(event.target.value))}
                    aria-label={t('music.trimEndAria')}
                    className="h-8 w-20 rounded-lg border border-border bg-bg-primary px-2 text-right text-caption tabular-nums text-text-primary outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
                    data-testid="music-trim-end"
                  />
                  <span className="text-caption text-text-muted">{t('music.secondsUnit')}</span>
                </span>
              </label>
              <span className="mb-1 inline-flex h-8 items-center rounded-lg bg-accent/10 px-2.5 text-caption font-medium tabular-nums text-text-primary" data-testid="music-selection-range">
                {t('music.selectionRange', {
                  start: formatSeconds(trimStart),
                  end: formatSeconds(trimEnd),
                })}
              </span>
              <span className="mb-1 inline-flex h-8 items-center gap-1 text-caption tabular-nums text-text-secondary">
                <Play className="h-3 w-3 text-accent" aria-hidden="true" />
                {formatSeconds(playhead)} / {formatSeconds(clip.buffer.duration)}
              </span>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void (playing ? stopPlayback(false) : startPlayback())}
                disabled={trimmedDuration < 0.05}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-caption font-semibold text-on-accent transition-colors hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50"
                data-testid="music-play-button"
              >
                {playing ? (
                  <Pause className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Play className="h-4 w-4" aria-hidden="true" />
                )}
                {playing ? t('music.pause') : t('music.playSelection')}
              </button>
              <label className="flex items-center gap-1.5 text-caption text-text-secondary">
                <span>{t('music.playbackRate')}</span>
                <select
                  value={playbackRate}
                  onChange={(event) => handleRateChange(Number(event.target.value))}
                  className="h-9 rounded-lg border border-border bg-bg-primary px-2 text-caption font-medium text-text-primary outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
                  aria-label={t('music.playbackRate')}
                  data-testid="music-rate-select"
                >
                  {SPEED_OPTIONS.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}×
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={resetTrim}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-bg-primary px-3 text-caption font-medium text-text-primary transition-colors hover:border-accent/50 hover:bg-accent/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                {t('music.trimReset')}
              </button>
              <button
                type="button"
                onClick={handleExportTrim}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-bg-primary px-3 text-caption font-medium text-text-primary transition-colors hover:border-accent/50 hover:bg-accent/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                data-testid="music-export-button"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {t('music.exportTrim')}
              </button>
            </div>
          </section>
        )}

        {!clip && midiImport && (
          <section
            className="rounded-xl border border-border bg-bg-elevated p-4 shadow-[var(--mp-card-shadow)] md:p-5"
            data-testid="music-midi-info"
          >
            <div className="flex items-center gap-2">
              <FileMusic className="h-4 w-4 flex-none text-accent" aria-hidden="true" />
              <h2 className="text-reading font-semibold text-text-primary">{t('music.midi.title')}</h2>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-bg-primary px-2.5 py-1 text-caption text-text-secondary">
                <span className="max-w-[260px] truncate font-medium text-text-primary">{midiImport.name}</span>
                <span className="text-text-muted" aria-hidden="true">·</span>
                <span className="whitespace-nowrap">
                  {t('music.midi.meta', {
                    notes: notes?.length ?? 0,
                    duration: formatSeconds(notes?.reduce((m, n) => Math.max(m, n.end), 0) ?? 0),
                    tracks: midiImport.trackCount,
                  })}
                </span>
              </span>
              <span className="inline-flex items-center rounded-lg bg-accent/10 px-2.5 py-1 text-caption font-medium tabular-nums text-text-primary">
                ♩ = {midiImport.tempoBpm}
              </span>
            </div>
            {midiImport.parts.length > 1 && (
              <label className="mt-3 flex flex-wrap items-center gap-2 text-xs font-semibold text-text-secondary">
                {t('music.match.track')}
                <select className="h-9 max-w-full rounded-lg border border-border bg-bg-primary px-3 text-text-primary"
                  data-testid="music-track" value={midiImport.selected}
                  onChange={event => {
                    const selected = Number(event.target.value);
                    setMidiImport({ ...midiImport, selected });
                    setNotes(selected < 0 ? midiImport.notes : midiImport.parts[selected].notes);
                    setActiveTemplateId(null);
                    setKeySelection('auto');
                    setCopyState('idle');
                    setTemplateError(null);
                  }}>
                  {midiImport.parts.map((part, i) => (
                    <option key={i} value={i}>
                      {i === midiImport.lead ? '★ ' : ''}#{part.track} · CH{part.channel} {part.name}
                      {part.channel === 10 ? ' · ' + t('music.match.drums') : ' · GM ' + (part.program + 1)}
                      {' · '}{part.notes.length} ♩
                    </option>
                  ))}
                  <option value={-1}>{t('music.match.all')}</option>
                </select>
              </label>
            )}
            <p className="mt-2 text-caption leading-relaxed text-text-secondary">{t('music.midi.hint')}</p>
          </section>
        )}

        {!clip && buguImport && (
          <section
            className="rounded-xl border border-border bg-bg-elevated p-4 shadow-[var(--mp-card-shadow)] md:p-5"
            data-testid="music-bugu-info"
          >
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 flex-none text-accent" aria-hidden="true" />
              <h2 className="text-reading font-semibold text-text-primary">{t('music.library.importedTitle')}</h2>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg border border-border bg-bg-primary px-2.5 py-1 text-caption text-text-secondary">
                <span className="max-w-[340px] truncate font-semibold text-text-primary">{buguImport.song.title}</span>
                <span className="text-text-muted" aria-hidden="true">·</span>
                <span>
                  {t('music.library.meta', {
                    instrument: t(`music.autoPlay.instrumentNames.${buguImport.song.instrument}`),
                    bpm: buguImport.song.bpm,
                    notes: notes?.length ?? 0,
                  })}
                </span>
              </span>
              {buguImport.song.author && (
                <span className="text-caption text-text-secondary">
                  {t('music.library.by', { author: buguImport.song.author })}
                </span>
              )}
            </div>
            <p className="mt-2 text-caption leading-relaxed text-text-secondary">{t('music.library.importedHint')}</p>
          </section>
        )}

        {!clip && !midiImport && !buguImport && (
          <section className="rounded-xl border border-border bg-bg-elevated p-4 shadow-[var(--mp-card-shadow)] md:p-5">
            <div className="flex items-center gap-2">
              <AudioLines className="h-4 w-4 flex-none text-accent" aria-hidden="true" />
              <h2 className="text-reading font-semibold text-text-primary">{t('music.clipTitle')}</h2>
            </div>
            <p className="mt-3 rounded-xl border border-dashed border-border bg-bg-primary/40 px-4 py-6 text-center text-caption text-text-secondary">
              {t('music.clipEmpty')}
            </p>
          </section>
        )}

        <section
          ref={resultSectionRef}
          className="rounded-xl border border-border bg-bg-elevated p-4 shadow-[var(--mp-card-shadow)] md:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
                <h2 className="text-reading font-semibold text-text-primary">{t('music.analyzeTitle')}</h2>
                {midiImport && (
                  <span
                    className="inline-flex items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-micro font-semibold text-accent"
                    data-testid="music-midi-badge"
                  >
                    <FileMusic className="h-3 w-3" aria-hidden="true" />
                    MIDI
                  </span>
                )}
                {buguImport && (
                  <span
                    className="inline-flex items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-micro font-semibold text-accent"
                    data-testid="music-bugu-badge"
                  >
                    <BookOpen className="h-3 w-3" aria-hidden="true" />
                    {t('music.library.badge')}
                  </span>
                )}
              </div>
              {!buguImport && !midiImport && (
                <p className="mt-1 text-caption leading-relaxed text-text-secondary">
                  {analysisMode === 'rhythm' ? t('music.rhythm.analysisHint') : t('music.analysisHint')}
                </p>
              )}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-2">
              <div className="flex flex-wrap items-center justify-end gap-2">
                {!midiImport && !buguImport && (
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-text-secondary">
                    <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    {t('music.match.source')}
                    <select data-testid="music-vocal-toggle" value={stem} disabled={analyzing}
                      className="h-9 rounded-lg border border-border bg-bg-elevated px-2 text-text-primary"
                      onChange={event => {
                        setStem(event.target.value as Stem | 'mix');
                        if (clip) invalidateAnalysis();
                      }}>
                      <option value="mix">{t('music.match.mix')}</option>
                      <option value="vocals">{t('music.match.voice')}</option>
                      <option value="instrumental">{t('music.match.backing')}</option>
                    </select>
                  </label>
                )}
                <div
                  className="inline-flex rounded-lg border border-border bg-bg-primary/60 p-0.5"
                  role="tablist"
                  aria-label={t('music.mode.label')}
                  data-testid="music-mode-switch"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={analysisMode === 'melody'}
                    onClick={() => handleModeChange('melody')}
                    className={clsx(
                      'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-caption font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                      analysisMode === 'melody'
                        ? 'bg-accent text-on-accent'
                        : 'text-text-secondary hover:bg-accent/10 hover:text-text-primary',
                    )}
                    data-testid="music-mode-melody"
                  >
                    <Music2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('music.mode.melody')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={analysisMode === 'rhythm'}
                    disabled={Boolean(midiImport || buguImport)}
                    onClick={() => handleModeChange('rhythm')}
                    className={clsx(
                      'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-caption font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40',
                      analysisMode === 'rhythm'
                        ? 'bg-accent text-on-accent'
                        : 'text-text-secondary hover:bg-accent/10 hover:text-text-primary',
                    )}
                    data-testid="music-mode-rhythm"
                  >
                    <AudioLines className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('music.mode.rhythm')}
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={handleAnalyze}
                disabled={!canAnalyze}
                className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg bg-accent px-4 text-caption font-semibold text-on-accent transition-colors hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50"
                data-testid="music-analyze-button"
              >
                {analyzing ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                )}
                {analysisActionLabel}
              </button>
            </div>
          </div>

          {analyzeError && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5 text-caption leading-relaxed text-text-primary"
            >
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <span>{analyzeError}</span>
            </div>
          )}

          {!analyzing && accompaniment && (
            <div
              className="mt-3 rounded-xl border border-success/35 bg-success/[0.06] p-3"
              data-testid="music-accompaniment"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-caption font-semibold text-text-primary">
                  <Check className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                  {t(accompaniment.stem === 'vocals' ? 'music.match.voice' : 'music.vocal.ready')}
                </span>
                <button
                  type="button"
                  onClick={handleExportAccompaniment}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-2.5 text-caption font-semibold text-text-primary transition-colors hover:bg-accent/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  data-testid="music-vocal-export"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  {t(accompaniment.stem === 'vocals' ? 'music.match.export' : 'music.vocal.export')}
                </button>
              </div>
              <audio
                controls
                preload="metadata"
                ref={stemAudioRef}
                onPlay={() => { stopPlayback(false); setStemPlaying(true); }}
                onPause={() => setStemPlaying(false)}
                src={accompaniment.url}
                aria-label={t(accompaniment.stem === 'vocals' ? 'music.match.voice' : 'music.vocal.ready')}
                className="mt-2 h-9 w-full"
                data-testid="music-accompaniment-audio"
              />
              <p className="mt-1.5 text-caption leading-relaxed text-text-secondary">
                {t('music.match.local')}
              </p>
            </div>
          )}

          {analyzing ? (
            <div
              className="flex flex-col items-center justify-center gap-2 py-10 text-text-secondary"
              role="status"
              data-testid="music-analyze-status"
            >
              <Loader2 className="h-6 w-6 animate-spin text-accent" aria-hidden="true" />
              {vocalProgress ? (
                <>
                  <span className="text-caption font-medium text-text-primary" data-testid="music-vocal-progress">
                    {vocalProgress.stage === 'loading'
                      ? t('music.vocal.loading')
                      : t('music.vocal.progress', {
                          percent: vocalProgress.percent,
                          chunk: vocalProgress.chunk ?? 0,
                          chunks: vocalProgress.chunks ?? 1,
                        })}
                  </span>
                  <div className="h-1.5 w-full max-w-md overflow-hidden rounded-full bg-border">
                    <div
                      className="h-full rounded-full bg-accent transition-[width] duration-300"
                      style={{ width: `${Math.max(0, Math.min(100, vocalProgress.percent))}%` }}
                    />
                  </div>
                  <span className="text-caption leading-relaxed text-text-secondary">
                    {t('music.vocal.analyzingHint')}
                  </span>
                </>
              ) : (
                <span className="text-caption">
                  {analysisMode === 'rhythm' ? t('music.rhythm.analyzingHint') : t('music.analyzingHint')}
                </span>
              )}
            </div>
          ) : plan ? (
            <div className="mt-4 space-y-4" data-testid="music-result">
              <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-accent/25 bg-accent/[0.05] p-3 md:p-4">
                {analysisMode === 'rhythm' ? (
                  <div className="min-w-0">
                    <span className="text-caption font-medium text-text-secondary">{t('music.mode.rhythm')}</span>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <span
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent/15 px-2.5 text-caption font-semibold tabular-nums text-text-primary"
                        data-testid="music-anchor-summary"
                      >
                        <AudioLines className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        {t('music.rhythm.summary', { hits: plan.totalSteps })}
                      </span>
                      <span
                        className="inline-flex h-9 items-center rounded-lg border border-border bg-bg-elevated px-2.5 text-caption font-semibold tabular-nums text-text-secondary"
                        data-testid="music-rhythm-bpm"
                      >
                        {rhythm?.bpm
                          ? t('music.rhythm.bpm', { bpm: rhythm.bpm })
                          : t('music.rhythm.bpmUnknown')}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="min-w-0">
                    <label className="flex flex-col gap-1 text-caption font-medium text-text-secondary">
                      <span>{t('music.anchorLabel')}</span>
                      <select
                        value={String(keySelection)}
                        onChange={(event) =>
                          handleAnchorChange(event.target.value === 'auto' ? 'auto' : Number(event.target.value))
                        }
                        className="h-9 max-w-full rounded-lg border border-border bg-bg-elevated px-2.5 text-caption font-semibold text-text-primary outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
                        aria-label={t('music.anchorLabel')}
                        data-testid="music-anchor-select"
                      >
                        <option value="auto">{t('music.anchorAuto')}</option>
                        {ANCHOR_OPTIONS.map((midi) => (
                          <option key={midi} value={midi}>
                            {t('music.anchorOption', { note: midiNoteName(midi) })}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-accent/15 px-2.5 py-1 text-caption font-semibold tabular-nums text-text-primary" data-testid="music-anchor-summary">
                    <Music2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    {t('music.anchorSummary', { note: plan.anchorName, n: plan.totalNotes })}
                  </span>
                  {activeTemplate ? (
                    <span
                      className="inline-flex h-9 max-w-[260px] items-center gap-1.5 rounded-lg border border-success/40 bg-success/10 px-3 text-caption font-semibold text-text-primary"
                      data-testid="music-template-saved"
                      title={t('music.templates.savedAs', { name: activeTemplate.name })}
                    >
                      <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
                      <span className="truncate">
                        {t('music.templates.savedAs', { name: activeTemplate.name })}
                      </span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSaveTemplate}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-3 text-caption font-semibold text-text-primary transition-colors hover:bg-accent/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      data-testid="music-save-template"
                    >
                      <Bookmark className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      {t('music.templates.save')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void copySequence()}
                    className={clsx(
                      'inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-caption font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                      copyState === 'copied'
                        ? 'border-success/50 bg-success/10 text-text-primary'
                        : 'border-accent/40 bg-accent/10 text-text-primary hover:bg-accent/20',
                    )}
                    data-testid="music-copy-button"
                  >
                    {copyState === 'copied' ? (
                      <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                    ) : (
                      <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {copyState === 'copied'
                      ? t('music.copied')
                      : copyState === 'failed'
                        ? t('music.copyFailedShort')
                        : t('music.copySequence')}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {analysisMode === 'melody' ? (
                  <>
                    {resultBadge}
                    {snappedBadge}
                    {collapsedBadge}
                    {droppedBadge}
                    {plan.foldedCount === 0 &&
                      plan.snappedCount === 0 &&
                      plan.collapsedCount === 0 &&
                      plan.droppedCount === 0 && (
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-success/35 bg-success/10 px-2.5 py-1 text-caption font-medium text-text-primary">
                        <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
                        {t('music.cleanSummary')}
                      </span>
                      )}
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-accent/30 bg-accent/[0.07] px-2.5 py-1 text-caption font-medium text-text-secondary">
                    <Info className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                    {t('music.rhythm.cleanSummary')}
                  </span>
                )}
                {copyState === 'failed' && (
                  <span className="text-caption text-error" role="alert">{t('music.copyFailed')}</span>
                )}
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-caption font-semibold text-text-primary">{t('music.countTitle')}</h3>
                  <span className="text-caption tabular-nums text-text-secondary" data-testid="music-plan-summary">
                    {t('music.planSummary', { steps: plan.totalSteps, notes: plan.totalNotes })}
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-4 gap-2 sm:grid-cols-8" data-testid="music-counts">
                  {(() => {
                    const maxCount = Math.max(1, ...MUSIC_TILES.map((item) => plan.counts[item.id]));
                    return MUSIC_TILES.map((tile, idx) => {
                      const count = plan.counts[tile.id];
                      const tone = TILE_TONE_ACCENTS[idx % TILE_TONE_ACCENTS.length];
                      const ratio = count > 0 ? Math.max(14, Math.round((count / maxCount) * 100)) : 0;
                      return (
                        <div
                          key={tile.id}
                          className={clsx(
                            'relative flex flex-col items-center justify-center overflow-hidden rounded-xl border px-1.5 py-2.5',
                            count > 0
                              ? 'border-accent/35 bg-accent/[0.08]'
                              : 'border-border bg-bg-primary/40 opacity-55',
                          )}
                        >
                          <span
                            className="absolute inset-x-0 top-0 h-[3px]"
                            style={{ backgroundColor: tone, opacity: count > 0 ? 0.9 : 0.25 }}
                            aria-hidden="true"
                          />
                          <span className="text-caption font-semibold leading-none text-text-primary">
                            {tile.label}
                            {tile.high && <span className="ml-0.5 align-super text-micro text-accent">↑</span>}
                          </span>
                          <span className="mt-1.5 text-heading font-bold leading-none tabular-nums text-text-primary">
                            ×{count}
                          </span>
                          <span className="mt-2 h-1 w-full overflow-hidden rounded-full bg-bg-primary/70" aria-hidden="true">
                            <span
                              className="block h-full rounded-full transition-[width] duration-200"
                              style={{ width: `${ratio}%`, backgroundColor: tone }}
                            />
                          </span>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>

              {plan.combos.length > 0 && (
                <div data-testid="music-combos">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-caption font-semibold text-text-primary">{t('music.comboTitle')}</h3>
                    <span className="text-caption text-text-secondary">{t('music.comboHint')}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {plan.combos.map((combo) => (
                      <span
                        key={combo.key}
                        className="inline-flex items-center gap-2 rounded-lg border border-accent/35 bg-accent/[0.08] px-2.5 py-1.5 text-caption font-semibold text-text-primary"
                        data-testid={`music-combo-${combo.key}`}
                      >
                        {combo.tileIds.map((tileId) => tileText(TILE_BY_ID[tileId])).join(' + ')}
                        <span className="rounded bg-accent/15 px-1.5 text-caption tabular-nums">×{combo.count}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-caption font-semibold text-text-primary">{t('music.sequenceTitle')}</h3>
                  <span className="text-caption text-text-secondary">
                    {analysisMode === 'rhythm' ? t('music.rhythm.sequenceHint') : t('music.sequenceHint')}
                  </span>
                </div>
                <ol className="mt-2 flex flex-wrap gap-2" data-testid="music-sequence">
                  {plan.steps.map((step) => {
                    const rhythmStep = analysisMode === 'rhythm';
                    const accent = rhythmStep && (rhythm?.hits[step.index]?.accent ?? false);
                    const stepLabel = rhythmStep
                      ? t('music.rhythm.stepTooltip', { index: step.index + 1, time: step.start.toFixed(2) })
                      : stepTooltip(t, step);
                    return (
                      <li
                        key={step.index}
                        title={stepLabel}
                        aria-label={stepLabel}
                        className={clsx(
                          'flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5',
                          step.folded
                            ? 'border-warning/50 bg-warning/10'
                            : rhythmStep
                              ? accent
                                ? 'border-accent/60 bg-accent/15'
                                : 'border-border bg-bg-primary/50'
                              : 'border-accent/30 bg-accent/[0.07]',
                        )}
                        data-testid={`music-step-${step.index}`}
                      >
                        <span className="text-micro tabular-nums text-text-muted">{step.index + 1}</span>
                        {rhythmStep ? (
                          <span
                            className="flex items-center gap-1.5"
                            data-testid={`music-step-${step.index}-hit-${step.tiles[0].tileId}`}
                          >
                            {accent && (
                              <span className="text-micro leading-none text-accent" aria-hidden="true">
                                ●
                              </span>
                            )}
                            <span className="text-reading font-bold leading-none text-text-primary">
                              {tileText(TILE_BY_ID[step.tiles[0].tileId])}
                            </span>
                            <span className="text-micro tabular-nums text-text-secondary">
                              {t('music.rhythm.timeShort', { time: step.start.toFixed(2) })}
                            </span>
                          </span>
                        ) : (
                          <span className="flex items-center gap-1">
                            {step.tiles.map((hit, hitIndex) => (
                              <span
                                key={`${hit.tileId}-${hit.sourceMidi}`}
                                className="flex items-center gap-1"
                                data-testid={`music-step-${step.index}-hit-${hit.tileId}`}
                              >
                                {hitIndex > 0 && (
                                  <span className="px-0.5 text-caption font-bold leading-none text-text-secondary" aria-hidden="true">
                                    +
                                  </span>
                                )}
                                <span className="text-reading font-bold leading-none text-text-primary">
                                  {tileText(TILE_BY_ID[hit.tileId])}
                                </span>
                                <span className="text-micro text-text-secondary">{midiNoteName(hit.sourceMidi)}</span>
                                {hit.folded && (
                                  <span className="rounded bg-warning/20 px-1 text-micro font-bold leading-4 text-text-primary" aria-hidden="true">
                                    ↕
                                  </span>
                                )}
                                {!hit.folded && hit.deviation > 0.01 && (
                                  <span className="rounded bg-bg-primary px-1 text-micro font-bold leading-4 text-text-secondary" aria-hidden="true">
                                    ±
                                  </span>
                                )}
                              </span>
                            ))}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </div>

              <p className="flex items-start gap-1.5 rounded-lg bg-bg-primary/60 px-2.5 py-2 text-caption leading-relaxed text-text-secondary">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                <span>{analysisMode === 'rhythm' ? t('music.rhythm.resultHint') : t('music.resultHint')}</span>
              </p>
            </div>
          ) : analysisMode === 'rhythm' && rhythm !== null ? (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 px-4 py-3 text-caption leading-relaxed text-text-primary" role="status">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <span>{t('music.rhythm.noHits')}</span>
            </div>
          ) : notes !== null && notes.length === 0 ? (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 px-4 py-3 text-caption leading-relaxed text-text-primary" role="status">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <span>{t('music.noNotes')}</span>
            </div>
          ) : !clip ? (
            <p className="mt-4 rounded-xl border border-dashed border-border bg-bg-primary/50 px-4 py-6 text-center text-caption leading-relaxed text-text-secondary">
              {t('music.noClip')}
            </p>
          ) : (
            <p className="mt-4 rounded-xl border border-dashed border-border bg-bg-primary/50 px-4 py-6 text-center text-caption leading-relaxed text-text-secondary">
              {analysisMode === 'rhythm' ? t('music.rhythm.analyzeReady') : t('music.analyzeReady')}
            </p>
          )}

          <div ref={autoPlaySectionRef} className="mt-4">
            <MusicAutoPlayPanel plan={plan} rhythm={rhythm}
              preferredInstrument={buguImport?.song.instrument ?? null}
              instrumentRevision={buguInstrumentRevision}
              listening={playing || stemPlaying || !open || Boolean(recordingMode) || buguLibraryOpen}
              beforeSound={() => { stopPlayback(false); stemAudioRef.current?.pause(); }} />
          </div>

          <div className="mt-4 space-y-1.5 border-t border-border pt-3 text-caption leading-relaxed text-text-secondary">
            <p>{t('music.disclaimer')}</p>
            <p>{t('music.privacyNote')}</p>
          </div>
        </section>

        <MusicTemplatesPanel
          templates={templates}
          activeTemplateId={activeTemplateId}
          disabled={templateActionsDisabled}
          error={templateError}
          onUse={handleUseTemplate}
          onRename={handleRenameTemplate}
          onDelete={handleDeleteTemplate}
          onClearError={() => setTemplateError(null)}
        />

        <MusicBuguLibraryModal
          open={buguLibraryOpen}
          onClose={() => setBuguLibraryOpen(false)}
          onSelect={handleBuguSelect}
        />
      </div>
  );

  if (embedded) {
    return workbenchBody;
  }

  return (
    <HandbookModal
      open={open}
      onClose={onClose}
      title={t('music.title')}
      variant={variant}
      backBanner={backBanner}
    >
      {workbenchBody}
    </HandbookModal>
  );
}
