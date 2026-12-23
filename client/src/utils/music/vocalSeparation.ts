/** Local Demucs inference constants and request/response types. */
export const VOCAL_MODEL_FILE = 'models/htdemucs_fp16weights.onnx';
export const VOCAL_MODEL_SAMPLE_RATE = 44_100;
export const VOCAL_SEGMENT_SAMPLES = 343_980;
export const VOCAL_OVERLAP_SAMPLES = Math.floor(VOCAL_SEGMENT_SAMPLES / 4);
export const VOCAL_STRIDE_SAMPLES = VOCAL_SEGMENT_SAMPLES - VOCAL_OVERLAP_SAMPLES;

export interface VocalSeparationRequest {
  type: 'separate';
  stem?: 'vocals' | 'instrumental';
  id: number;
  left: Float32Array;
  right: Float32Array;
  modelUrl: string;
  wasmBaseUrl: string;
}

export type VocalSeparationStage = 'loading' | 'separating';

export type VocalSeparationResponse =
  | {
      type: 'progress';
      id: number;
      stage: VocalSeparationStage;
      percent: number;
      chunk?: number;
      chunks?: number;
    }
  | {
      type: 'done';
      id: number;
      left: Float32Array;
      right: Float32Array;
      sampleRate: number;
    }
  | { type: 'error'; id: number; message: string };

/**
 * Extract the selected range as stereo 44.1 kHz PCM for the separation model.
 * Linear interpolation is sufficient here because the result is only an
 * instrumental signal for note/onset detection and preview.
 */
export function extractStereoForSeparation(
  buffer: Pick<AudioBuffer, 'sampleRate' | 'numberOfChannels' | 'length' | 'getChannelData'>,
  startSeconds: number,
  endSeconds: number,
): { left: Float32Array; right: Float32Array; sampleRate: number } {
  const sourceRate = buffer.sampleRate;
  const duration = Math.max(0, endSeconds - startSeconds);
  const targetLength = Math.max(1, Math.round(duration * VOCAL_MODEL_SAMPLE_RATE));
  const channels: Float32Array[] = [];
  for (let channel = 0; channel < 2; channel++) {
    if (buffer.numberOfChannels < 1) {
      channels.push(new Float32Array(targetLength));
      continue;
    }
    const source = buffer.getChannelData(Math.min(channel, buffer.numberOfChannels - 1));
    const start = Math.max(0, startSeconds * sourceRate);
    const end = Math.min(source.length, endSeconds * sourceRate);
    const output = new Float32Array(targetLength);
    const step = sourceRate / VOCAL_MODEL_SAMPLE_RATE;
    for (let i = 0; i < targetLength; i++) {
      const position = start + i * step;
      if (position >= end || source.length === 0) break;
      const lower = Math.floor(position);
      const upper = Math.min(source.length - 1, lower + 1);
      const fraction = position - lower;
      const a = source[Math.max(0, Math.min(source.length - 1, lower))] ?? 0;
      const b = source[upper] ?? 0;
      output[i] = a + (b - a) * fraction;
    }
    channels.push(output);
  }
  return { left: channels[0], right: channels[1], sampleRate: VOCAL_MODEL_SAMPLE_RATE };
}

/** Number of overlapping windows sent through the model for a clip. */
export function countSeparationChunks(totalSamples: number): number {
  if (totalSamples <= 0) return 0;
  return Math.max(1, Math.ceil(totalSamples / VOCAL_STRIDE_SAMPLES));
}

/** Raise the edges of each overlap-add block so adjacent blocks cross-fade. */
export function createTransitionWindow(length = VOCAL_SEGMENT_SAMPLES): Float32Array {
  const window = new Float32Array(length);
  const overlap = Math.max(1, Math.floor(length / 4));
  for (let i = 0; i < length; i++) {
    if (i < overlap) window[i] = (i + 1) / overlap;
    else if (i >= length - overlap) window[i] = (length - i) / overlap;
    else window[i] = 1;
  }
  return window;
}

/** Sum the drums / bass / other stems for one channel of a Demucs output. */
export function mixInstrumentalStemChannel(
  stems: Float32Array,
  channel: number,
  segmentSamples = VOCAL_SEGMENT_SAMPLES,
): Float32Array {
  const result = new Float32Array(segmentSamples);
  const stemsCount = 4;
  if (stems.length < stemsCount * 2 * segmentSamples) return result;
  for (let stem = 0; stem < 3; stem++) {
    const offset = (stem * 2 + channel) * segmentSamples;
    for (let i = 0; i < segmentSamples; i++) result[i] += stems[offset + i];
  }
  return result;
}

export function selectStem(stems: Float32Array, channel: number, size: number, stem: VocalSeparationRequest['stem']) {
  if (stems.length !== 8 * size) throw new Error('Unexpected Demucs output shape');
  if (stem !== 'vocals') return mixInstrumentalStemChannel(stems, channel, size);
  const offset = (6 + channel) * size;
  return stems.subarray(offset, offset + size);
}
