import { apiPost } from '@/utils/hostClient';
import type { BenchmarkReport, InferenceBenchmarkBackend } from '@/types/benchmark';

export interface RunInferenceBenchmarkRequest {
  backend: InferenceBenchmarkBackend;
  iterations: number;
  warmup: number;
  device?: string;
}

export function runInferenceBenchmark(request: RunInferenceBenchmarkRequest): Promise<BenchmarkReport> {
  return apiPost<BenchmarkReport>('/system/inference-benchmark', {
    backend: request.backend,
    iterations: request.iterations,
    warmup: request.warmup,
    device: request.device ?? null,
  });
}
