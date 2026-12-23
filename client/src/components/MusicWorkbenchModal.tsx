import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines, CircleAlert, Info, Loader2, ShieldCheck, Square } from 'lucide-react';
import { HandbookModal } from '@/components/handbook/HandbookUI';
import { MusicBuguLibraryModal } from '@/components/MusicBuguLibraryModal';
import { MusicSourcePicker } from '@/components/MusicSourcePicker';
import { MusicTemplatesPanel } from '@/components/MusicTemplatesPanel';
import { copyTextToClipboard } from '@/components/aggregator/aggregatorUtils';
import { isTauri } from '@/utils/paths';
import { NativeFileTooLargeError, pickNativeFiles } from '@/utils/nativeFilePicker';
import { encodeWavPcm16 } from '@/utils/music/wav';
import { buildRhythmTilePlan } from '@/utils/music/rhythmAnalysis';
import { MidiImportError, parseMidiFile } from '@/utils/music/midiImport';
import type { BuguSheet, BuguSong } from '@/utils/music/buguLibrary';
import { buildTilePlan } from '@/utils/music/tileMapping';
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
import type {
  MelodyAnalyzeRequest,
  MelodyAnalyzeResponse,
  MusicAnalysisMode,
  NoteEvent,
  RhythmAnalysis,
  TilePlan,
} from '@/utils/music/types';
import { MusicClipSection } from './music/MusicClipSection';
import { MusicResultSection } from './music/MusicResultSection';
import { useMusicRecorder } from './music/useMusicRecorder';
import {
  BUGU_DEFAULT_ANCHOR_MIDI,
  MAX_FILE_BYTES,
  MAX_MIDI_BYTES,
  MAX_RECORDING_SECONDS,
  MIN_TRIM_SECONDS,
  TILE_BY_ID,
  WAVE_BUCKETS,
  clamp,
  computePeaks,
  downmixToMono,
  formatSeconds,
  readableError,
  tileText,
  type BuguImportInfo,
  type CaptureMode,
  type Clip,
  type ClipOrigin,
  type CopyState,
  type KeySelection,
  type MidiImportInfo,
} from './music/musicWorkbenchTypes';

export interface MusicWorkbenchModalProps {
  open: boolean;
  variant?: 'modal' | 'page';
  backBanner?: ReactNode;
  onClose: () => void;
}

export function MusicWorkbenchModal({
  open,
  variant = 'modal',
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

  const openRef = useRef(open);
  openRef.current = open;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const midiInputRef = useRef<HTMLInputElement>(null);
  const autoPlaySectionRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const playSessionRef = useRef(0);
  const playheadRef = useRef(0);
  const trimRef = useRef({ start: 0, end: 0 });
  const workerRef = useRef<Worker | null>(null);
  const analyzeRequestIdRef = useRef(0);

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
    ? (templates.find((item) => item.id === activeTemplateId) ?? null)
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
        // Already stopped.
      }
      node.disconnect();
      sourceNodeRef.current = null;
    }
    setPlaying(false);
    if (resetToStart) setPlayhead(trimRef.current.start);
  };

  const startPlayback = async () => {
    if (!clip || playing || trimmedDuration < 0.05) return;
    // Claim a session ID BEFORE awaiting resume() so rapid double-clicks or
    // navigating away during resume() never leak an un-stoppable source node.
    const session = ++playSessionRef.current;
    const ctx = ensureAudioContext();
    try {
      await ctx.resume();
    } catch {
      // resume() failures surface as silence.
    }
    if (playSessionRef.current !== session || !openRef.current) return;
    let offset = playheadRef.current;
    if (offset < trimStart + 0.005 || offset >= trimEnd - 0.03) offset = trimStart;
    const node = ctx.createBufferSource();
    node.buffer = clip.buffer;
    node.playbackRate.value = playbackRate;
    node.connect(ctx.destination);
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

  const cancelInFlightAnalysis = () => {
    analyzeRequestIdRef.current += 1;
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    setAnalyzing(false);
  };

  const invalidateAnalysis = () => {
    cancelInFlightAnalysis();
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
    cancelInFlightAnalysis();
    setClip({ name, buffer, origin });
    setTrimStart(0);
    setTrimEnd(buffer.duration);
    setPlayhead(0);
    trimRef.current = { start: 0, end: buffer.duration };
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
  };

  const recorder = useMusicRecorder({
    open,
    busy: loadingAudio || loadingMidi,
    onBeforeStart: () => {
      setSourceError(null);
      if (playing) stopPlayback(false);
    },
    onRecorded: async (blob: Blob, mode: CaptureMode) => {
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
    },
    onError: setSourceError,
  });

  const handleModeChange = (nextMode: MusicAnalysisMode) => {
    if (nextMode === analysisMode) return;
    if (nextMode === 'rhythm' && (midiImport || buguImport)) return;
    invalidateAnalysis();
    setAnalysisMode(nextMode);
    setMidiImport(null);
    setBuguImport(null);
    setKeySelection('auto');
  };

  const handleBuguSelect = (song: BuguSong, sheet: BuguSheet) => {
    stopPlayback(false);
    cancelInFlightAnalysis();
    setAnalyzeError(null);
    setSourceError(null);
    setTemplateError(null);
    setCopyState('idle');
    recorder.setRecordingLimitReached(false);
    setMidiImport(null);
    setClip(null);
    setTrimStart(0);
    setTrimEnd(0);
    setPlayhead(0);
    trimRef.current = { start: 0, end: 0 };
    setAnalysisMode('melody');
    setNotes(sheet.notes);
    setRhythm(null);
    // Bugu sheets map physical keys A..L directly to C4 major; lock anchorMidi = 60
    // so sheets without an 'A' (Do) note are never transposed by MISSING_TONIC_PENALTY.
    setKeySelection(BUGU_DEFAULT_ANCHOR_MIDI);
    setEstimatedTonicPitchClass(null);
    setActiveTemplateId(null);
    setBuguImport({ song, sheet });
    setBuguInstrumentRevision((revision) => revision + 1);
  };

  const changeTrim = (which: 'start' | 'end', rawValue: number) => {
    if (!clip || !Number.isFinite(rawValue)) return;
    const duration = clip.buffer.duration;
    const minLength = Math.min(MIN_TRIM_SECONDS, duration);
    const next =
      which === 'start'
        ? clamp(rawValue, 0, Math.max(0, trimEnd - minLength))
        : clamp(rawValue, trimStart + minLength, duration);
    if (Math.abs(next - (which === 'start' ? trimStart : trimEnd)) < 1e-4) return;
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

  const loadAudioFile = async (file: File) => {
    setSourceError(null);
    recorder.setRecordingLimitReached(false);
    if (file.size > MAX_FILE_BYTES) {
      setSourceError(i18n.t('music.fileTooLarge'));
      return;
    }
    setLoadingAudio(true);
    if (playing) stopPlayback(false);
    try {
      const ctx = ensureAudioContext();
      const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
      applyClip(buffer, file.name, 'file');
    } catch (error) {
      setSourceError(i18n.t('music.decodeFailed', { message: readableError(error) }));
    } finally {
      setLoadingAudio(false);
    }
  };

  const handlePickAudioFile = async () => {
    if (!isTauri()) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const [file] = await pickNativeFiles({
        filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus', 'webm'] }],
        maxBytes: MAX_FILE_BYTES,
      });
      if (file) await loadAudioFile(file);
    } catch (error) {
      if (error instanceof NativeFileTooLargeError) {
        setSourceError(i18n.t('music.fileTooLarge'));
      } else {
        setSourceError(i18n.t('music.decodeFailed', { message: readableError(error) }));
      }
    }
  };

  const loadMidiFile = async (file: File) => {
    setSourceError(null);
    recorder.setRecordingLimitReached(false);
    if (file.size > MAX_MIDI_BYTES) {
      setSourceError(i18n.t('music.midi.fileTooLarge'));
      return;
    }
    setLoadingMidi(true);
    try {
      if (playing) stopPlayback(false);
      cancelInFlightAnalysis();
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
      // Reset all prior source/result state completely on parse failure.
      setClip(null);
      setTrimStart(0);
      setTrimEnd(0);
      setPlayhead(0);
      trimRef.current = { start: 0, end: 0 };
      setMidiImport(null);
      setBuguImport(null);
      setNotes(null);
      setRhythm(null);
      setEstimatedTonicPitchClass(null);
      setActiveTemplateId(null);
      setTemplateError(null);
      setAnalyzeError(null);
      setCopyState('idle');
      if (error instanceof MidiImportError) {
        setSourceError(i18n.t(`music.midi.errors.${error.code}`, { message: error.message }));
      } else {
        setSourceError(i18n.t('music.midi.errors.invalid', { message: readableError(error) }));
      }
    } finally {
      setLoadingMidi(false);
    }
  };

  const handlePickMidiFile = async () => {
    if (!isTauri()) {
      midiInputRef.current?.click();
      return;
    }
    try {
      const [file] = await pickNativeFiles({
        filters: [{ name: 'MIDI', extensions: ['mid', 'midi', 'kar'] }],
        maxBytes: MAX_MIDI_BYTES,
      });
      if (file) await loadMidiFile(file);
    } catch (error) {
      if (error instanceof NativeFileTooLargeError) {
        setSourceError(i18n.t('music.midi.fileTooLarge'));
      } else {
        setSourceError(i18n.t('music.midi.errors.invalid', { message: readableError(error) }));
      }
    }
  };

  const handleExportTrim = () => {
    if (!clip) return;
    const rate = clip.buffer.sampleRate;
    const startSample = Math.max(0, Math.round(trimStart * rate));
    const endSample = Math.min(clip.buffer.length, Math.round(trimEnd * rate));
    if (endSample <= startSample) return;
    const channels: Float32Array[] = [];
    for (let ch = 0; ch < clip.buffer.numberOfChannels; ch++) {
      channels.push(clip.buffer.getChannelData(ch).slice(startSample, endSample));
    }
    const url = URL.createObjectURL(new Blob([encodeWavPcm16(channels, rate)], { type: 'audio/wav' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${clip.name.replace(/\.[^/.]+$/, '') || 'audio'}-trimmed.wav`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const handleAnalyze = () => {
    if (!clip || !mono || analyzing) return;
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
    const requestId = ++analyzeRequestIdRef.current;
    const rate = clip.buffer.sampleRate;
    const startSample = Math.max(0, Math.round(trimStart * rate));
    const endSample = Math.min(clip.buffer.length, Math.round(trimEnd * rate));
    const samples = mono.slice(startSample, endSample);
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
        sampleRate: rate,
        mode: analysisMode,
      };
      worker.postMessage(request, [samples.buffer as ArrayBuffer]);
    } catch (error) {
      setAnalyzing(false);
      setAnalyzeError(i18n.t('music.workerFailed', { message: readableError(error) }));
    }
  };

  const copySequence = async () => {
    if (!plan) return;
    const sequenceText = plan.steps
      .map((step) => step.tiles.map((hit) => tileText(TILE_BY_ID[hit.tileId])).join(' + '))
      .join(' → ');
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    const copied = await copyTextToClipboard(sequenceText);
    setCopyState(copied ? 'copied' : 'failed');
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
        templates.map((item) => item.name),
        fallback,
      );
      const template =
        analysisMode === 'rhythm'
          ? createMusicTemplate({ name, mode: 'rhythm', rhythm })
          : createMusicTemplate({
              name,
              notes: notes ?? [],
              anchorMidi:
                keySelection === 'auto'
                  ? (estimatedTonicPitchClass === null ? null : plan.anchorMidi)
                  : keySelection,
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
      setTemplateError(
        error instanceof Error && error.message === TEMPLATE_NAME_REQUIRED_ERROR
          ? t('music.templates.nameRequired')
          : t('music.templates.saveFailed'),
      );
    }
  };

  const handleRenameTemplate = (id: string, name: string): boolean => {
    if (!templates.some((item) => item.id === id)) return false;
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
      setTemplateError(
        error instanceof Error && error.message === TEMPLATE_NAME_REQUIRED_ERROR
          ? t('music.templates.nameRequired')
          : t('music.templates.saveFailed'),
      );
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
    cancelInFlightAnalysis();
    setAnalyzeError(null);
    setCopyState('idle');
    setTemplateError(null);
    recorder.setRecordingLimitReached(false);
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
    setTemplateError(saveMusicTemplates(updated) ? null : t('music.templates.saveFailed'));
  };

  // Stop playback and cancel any in-flight analysis worker when hidden so returning
  // to the page never stays stuck in an eternal "analyzing" state.
  useEffect(() => {
    if (open) return;
    stopPlayback(false);
    cancelInFlightAnalysis();
  }, [open]);

  useEffect(() => {
    return () => {
      stopPlayback(false);
      cancelInFlightAnalysis();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (audioContextRef.current) {
        void audioContextRef.current.close().catch(() => {});
        audioContextRef.current = null;
      }
    };
  }, []);

  const canStartSource = !loadingAudio && !loadingMidi && !recorder.recordingMode;
  const canAnalyze = Boolean(clip) && !analyzing && !loadingAudio && !loadingMidi && !recorder.recordingMode;
  const analysisActionLabel = analyzing
    ? t('music.analyzing')
    : buguImport
      ? t('music.library.importedBadge')
      : midiImport
        ? t('music.midi.importedBadge')
        : analysisMode === 'rhythm'
          ? t('music.rhythm.analyzeButton')
          : t('music.analyzeButton');
  const recordingLimitLabel = formatSeconds(MAX_RECORDING_SECONDS, false);
  const recordingStatus = recorder.recordingMode
    ? t(recorder.recordingMode === 'mic' ? 'music.recordingMic' : 'music.recordingSystem', {
        elapsed: formatSeconds(recorder.recordingSeconds, false),
        limit: recordingLimitLabel,
      })
    : '';

  return (
    <HandbookModal open={open} onClose={onClose} title={t('music.title')} variant={variant} backBanner={backBanner}>
      <div className="mx-auto w-full max-w-5xl space-y-4 pb-6" data-testid="music-workbench">
        <section className="rounded-xl border border-border bg-bg-elevated p-4 shadow-[var(--mp-card-shadow)] md:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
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
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void loadAudioFile(file);
            }}
            data-testid="music-file-input"
          />
          <input
            ref={midiInputRef}
            type="file"
            accept=".mid,.midi,audio/midi,audio/x-midi"
            className="hidden"
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void loadMidiFile(file);
            }}
            data-testid="music-midi-input"
          />
          <MusicSourcePicker
            canStart={canStartSource}
            recordingMode={recorder.recordingMode}
            onLibrary={() => {
              stopPlayback(false);
              setBuguLibraryOpen(true);
            }}
            onUpload={() => void handlePickAudioFile()}
            onMidi={() => void handlePickMidiFile()}
            onRecord={(mode) =>
              recorder.recordingMode === mode
                ? recorder.stopRecording()
                : !recorder.recordingMode && void recorder.startRecording(mode)
            }
          />
          {(loadingAudio || loadingMidi) && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2 text-caption text-text-primary" role="status">
              <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
              {loadingMidi ? t('music.midi.loading') : t('music.loadingAudio')}
            </div>
          )}
          {recorder.recordingMode && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-error/30 bg-error/[0.06] px-3 py-2 text-caption text-text-primary" role="status" aria-live="polite">
              <span className="flex items-center gap-2 font-medium">
                <span className="relative flex h-2 w-2" aria-hidden="true">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-error opacity-60" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-error" />
                </span>
                {recordingStatus}
              </span>
              <button type="button" onClick={recorder.stopRecording} className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg-elevated px-2.5 py-1 text-caption font-semibold text-text-primary transition-colors hover:border-accent/50 hover:bg-accent/10">
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                {t('music.stopRecording')}
              </button>
            </div>
          )}
          {recorder.recordingLimitReached && !recorder.recordingMode && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-accent/30 bg-accent/[0.06] px-3 py-2 text-caption leading-relaxed text-text-primary" role="status" data-testid="music-recording-limit-notice">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>{t('music.recordingLimitReached', { limit: recordingLimitLabel })}</span>
            </div>
          )}
          {sourceError && (
            <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5 text-caption leading-relaxed text-text-primary">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <span className="min-w-0 whitespace-pre-line">{sourceError}</span>
            </div>
          )}
        </section>

        <MusicClipSection
          open={open}
          clip={clip}
          peaks={peaks}
          trimStart={trimStart}
          trimEnd={trimEnd}
          playhead={playhead}
          playing={playing}
          playbackRate={playbackRate}
          midiImport={midiImport}
          buguImport={buguImport}
          notesCount={notes?.length ?? 0}
          onChangeTrim={changeTrim}
          onResetTrim={() => {
            if (!clip) return;
            if (playing) stopPlayback(false);
            invalidateAnalysis();
            setTrimStart(0);
            setTrimEnd(clip.buffer.duration);
            setPlayhead(0);
          }}
          onSeekPlayhead={(next) => {
            if (playing) stopPlayback(false);
            setPlayhead(next);
          }}
          onStartPlayback={() => void startPlayback()}
          onStopPlayback={stopPlayback}
          onRateChange={(nextRate) => {
            if (playing) stopPlayback(false);
            setPlaybackRate(nextRate);
          }}
          onExportTrim={handleExportTrim}
          onSelectMidiTrack={(selected) => {
            if (!midiImport) return;
            setMidiImport({ ...midiImport, selected });
            setNotes(selected < 0 ? midiImport.notes : midiImport.parts[selected].notes);
            setActiveTemplateId(null);
            setKeySelection('auto');
            setCopyState('idle');
            setTemplateError(null);
          }}
        />

        <MusicResultSection
          open={open}
          clip={clip}
          midiImport={midiImport}
          buguImport={buguImport}
          buguInstrumentRevision={buguInstrumentRevision}
          analysisMode={analysisMode}
          analyzing={analyzing}
          canAnalyze={canAnalyze}
          analysisActionLabel={analysisActionLabel}
          analyzeError={analyzeError}
          notes={notes}
          rhythm={rhythm}
          plan={plan}
          keySelection={keySelection}
          activeTemplate={activeTemplate}
          copyState={copyState}
          playing={playing}
          recording={Boolean(recorder.recordingMode)}
          buguLibraryOpen={buguLibraryOpen}
          autoPlaySectionRef={autoPlaySectionRef}
          onModeChange={handleModeChange}
          onAnalyze={handleAnalyze}
          onAnchorChange={handleAnchorChange}
          onSaveTemplate={handleSaveTemplate}
          onCopySequence={() => void copySequence()}
          onBeforeAutoPlaySound={() => stopPlayback(false)}
        />

        <MusicTemplatesPanel
          templates={templates}
          activeTemplateId={activeTemplateId}
          disabled={Boolean(recorder.recordingMode) || loadingAudio || loadingMidi}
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
    </HandbookModal>
  );
}
