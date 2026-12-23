import { describe, expect, it } from 'vitest';

import {
  VOCAL_MODEL_SAMPLE_RATE,
  VOCAL_OVERLAP_SAMPLES,
  VOCAL_SEGMENT_SAMPLES,
  VOCAL_STRIDE_SAMPLES,
  countSeparationChunks,
  createTransitionWindow,
  extractStereoForSeparation,
  mixInstrumentalStemChannel,
} from '@/utils/music/vocalSeparation';

function mockStereoBuffer(left: Float32Array, right: Float32Array | null, sampleRate: number) {
  const channels = right ? [left, right] : [left];
  return {
    sampleRate,
    numberOfChannels: channels.length,
    length: left.length,
    getChannelData: (channel: number) => channels[Math.min(channel, channels.length - 1)],
  };
}

describe('extractStereoForSeparation', () => {
  it('extracts stereo channels at the model sample rate for the selected range', () => {
    const left = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    const right = new Float32Array([-0.1, -0.2, -0.3, -0.4]);
    const result = extractStereoForSeparation(
      mockStereoBuffer(left, right, 88_200),
      0,
      4 / 88_200,
    );
    expect(result.sampleRate).toBe(VOCAL_MODEL_SAMPLE_RATE);
    // 88.2 kHz -> 44.1 kHz: take every other source sample.
    expect(Array.from(result.left)).toEqual([left[0], left[2]]);
    expect(Array.from(result.right)).toEqual([right[0], right[2]]);
  });

  it('duplicates a mono source and linearly interpolates the sample-rate conversion', () => {
    const mono = new Float32Array([0, 1, 0, -1]);
    const result = extractStereoForSeparation(mockStereoBuffer(mono, null, 22_050 * 2), 0, 2 / 44_100);
    // Source and target rates are both 44.1 kHz here, so the first two samples copy directly.
    expect(Array.from(result.left)).toEqual([0, 1]);
    expect(Array.from(result.right)).toEqual([0, 1]);

    const slower = extractStereoForSeparation(mockStereoBuffer(mono, null, 22_050), 0, 2 / 22_050);
    // 22.05 kHz -> 44.1 kHz: interpolated positions are 0, 0.5, 1, 1.5.
    expect(Array.from(slower.left)).toEqual([0, 0.5, 1, 0.5]);
    expect(Array.from(slower.right)).toEqual([0, 0.5, 1, 0.5]);
  });

  it('returns silence for an empty range instead of failing model input validation', () => {
    const result = extractStereoForSeparation(
      mockStereoBuffer(new Float32Array([0.5, -0.5]), null, 48_000),
      0.2,
      0.1,
    );
    expect(result.left.length).toBe(1);
    expect(result.left[0]).toBe(0);
    expect(result.right[0]).toBe(0);
  });
});

describe('countSeparationChunks', () => {
  it('uses the 75 percent stride with overlapping windows', () => {
    expect(VOCAL_OVERLAP_SAMPLES).toBe(85_995);
    expect(VOCAL_STRIDE_SAMPLES).toBe(257_985);
    expect(countSeparationChunks(0)).toBe(0);
    expect(countSeparationChunks(1)).toBe(1);
    expect(countSeparationChunks(VOCAL_STRIDE_SAMPLES)).toBe(1);
    expect(countSeparationChunks(VOCAL_STRIDE_SAMPLES + 1)).toBe(2);
    expect(countSeparationChunks(VOCAL_SEGMENT_SAMPLES)).toBe(2);
  });
});

describe('createTransitionWindow', () => {
  it('fades in and out across the overlap region and stays at one in the middle', () => {
    const window = createTransitionWindow(16);
    expect(VOCAL_SEGMENT_SAMPLES).toBe(343_980);
    expect(window).toHaveLength(16);
    expect(window[0]).toBeCloseTo(1 / 4);
    expect(window[3]).toBe(1);
    expect(window[4]).toBe(1);
    expect(window[11]).toBe(1);
    expect(window[12]).toBeCloseTo(1);
    expect(window[15]).toBeCloseTo(1 / 4);
  });
});

describe('mixInstrumentalStemChannel', () => {
  it('sums drums, bass and other while excluding vocals and the other channel', () => {
    const segment = 3;
    const stems = new Float32Array(4 * 2 * segment);
    for (let i = 0; i < stems.length; i++) stems[i] = i + 1;
    // Channel 0: [1,2,3] + [7,8,9] + [13,14,15] = [21,24,27]; vocal channel is ignored.
    expect(Array.from(mixInstrumentalStemChannel(stems, 0, segment))).toEqual([21, 24, 27]);
    // Channel 1: [4,5,6] + [10,11,12] + [16,17,18] = [30,33,36].
    expect(Array.from(mixInstrumentalStemChannel(stems, 1, segment))).toEqual([30, 33, 36]);
  });

  it('returns zeros when the model output is too short', () => {
    const result = mixInstrumentalStemChannel(new Float32Array(10), 0, 4);
    expect(Array.from(result)).toEqual([0, 0, 0, 0]);
  });
});
