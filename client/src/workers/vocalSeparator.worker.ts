import * as ort from 'onnxruntime-web/wasm';
import {
  VOCAL_MODEL_SAMPLE_RATE,
  VOCAL_SEGMENT_SAMPLES,
  VOCAL_STRIDE_SAMPLES,
  countSeparationChunks,
  createTransitionWindow,
  selectStem,
  type VocalSeparationRequest,
  type VocalSeparationResponse,
} from '../utils/music/vocalSeparation';

interface WorkerScope {
  onmessage: ((event: MessageEvent<VocalSeparationRequest>) => void) | null;
  postMessage(message: VocalSeparationResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
let sessionPromise: Promise<ort.InferenceSession> | null = null;
let configured = false;
let cachedModelUrl = '';

function getSession(modelUrl: string, wasmBaseUrl: string): Promise<ort.InferenceSession> {
  if (!configured) {
    configured = true;
    const globalState = globalThis as unknown as { crossOriginIsolated?: boolean };
    const threads =
      globalState.crossOriginIsolated === true
        ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1))
        : 1;
    ort.env.wasm.wasmPaths = wasmBaseUrl;
    ort.env.wasm.numThreads = threads;
  }
  if (!sessionPromise || cachedModelUrl !== modelUrl) {
    cachedModelUrl = modelUrl;
    const pending = ort.InferenceSession.create(modelUrl, {
      executionProviders: ['wasm'],
      // HT-Demucs is large enough that ORT's optimized graph copy can abort
      // WASM session creation with std::bad_alloc. The unoptimized graph runs
      // fine and is far more memory-friendly.
      graphOptimizationLevel: 'disabled',
    });
    sessionPromise = pending;
    // Let a failed first load (for example a transient fetch error) be retried.
    void pending.catch(() => {
      if (sessionPromise === pending) sessionPromise = null;
    });
  }
  return sessionPromise;
}

async function separate(request: VocalSeparationRequest): Promise<void> {
  const { id, left, right } = request;
  const totalLength = left.length;
  if (totalLength === 0 || right.length !== totalLength) {
    throw new Error('stereo input is empty or unbalanced');
  }
  scope.postMessage({ type: 'progress', id, stage: 'loading', percent: 0 }, []);
  const session = await getSession(request.modelUrl, request.wasmBaseUrl);
  const chunks = countSeparationChunks(totalLength);
  const window = createTransitionWindow(VOCAL_SEGMENT_SAMPLES);
  const input = new Float32Array(2 * VOCAL_SEGMENT_SAMPLES);
  const outputLeft = new Float32Array(totalLength);
  const outputRight = new Float32Array(totalLength);
  const weight = new Float32Array(totalLength);
  const inputName = session.inputNames[0] ?? 'mix';
  const outputName = session.outputNames.includes('stems')
    ? 'stems'
    : (session.outputNames[0] ?? 'stems');

  for (let chunk = 0; chunk < chunks; chunk++) {
    const start = chunk * VOCAL_STRIDE_SAMPLES;
    const copyLength = Math.min(VOCAL_SEGMENT_SAMPLES, totalLength - start);
    input.fill(0);
    input.set(left.subarray(start, start + copyLength), 0);
    input.set(right.subarray(start, start + copyLength), VOCAL_SEGMENT_SAMPLES);
    const feeds: Record<string, ort.Tensor> = {
      [inputName]: new ort.Tensor('float32', input, [1, 2, VOCAL_SEGMENT_SAMPLES]),
    };
    const result = await session.run(feeds);
    const stems = result[outputName]?.data as Float32Array | undefined;
    if (!stems) throw new Error(`missing model output: ${outputName}`);
    const leftMix = selectStem(stems, 0, VOCAL_SEGMENT_SAMPLES, request.stem);
    const rightMix = selectStem(stems, 1, VOCAL_SEGMENT_SAMPLES, request.stem);
    for (let i = 0; i < copyLength; i++) {
      const gain = window[i] ?? 0;
      outputLeft[start + i] += leftMix[i] * gain;
      outputRight[start + i] += rightMix[i] * gain;
      weight[start + i] += gain;
    }
    scope.postMessage(
      {
        type: 'progress',
        id,
        stage: 'separating',
        percent: Math.round(((chunk + 1) / chunks) * 100),
        chunk: chunk + 1,
        chunks,
      },
      [],
    );
  }

  for (let i = 0; i < totalLength; i++) {
    const divisor = Math.max(weight[i], 1e-8);
    outputLeft[i] /= divisor;
    outputRight[i] /= divisor;
  }
  scope.postMessage(
    {
      type: 'done',
      id,
      left: outputLeft,
      right: outputRight,
      sampleRate: VOCAL_MODEL_SAMPLE_RATE,
    },
    [outputLeft.buffer, outputRight.buffer],
  );
}

scope.onmessage = (event) => {
  const request = event.data;
  if (!request || request.type !== 'separate') return;
  void separate(request).catch((error: unknown) => {
    scope.postMessage(
      {
        type: 'error',
        id: request.id,
        message: error instanceof Error ? error.message : String(error),
      },
      [],
    );
  });
};
