import type { SolveMultiRecipeParams, SolveMultiRecipeResult as Layout } from '@/utils/flowerHybrid';
import {
  searchFlowerPlan, type FlowerCheckpoint, type FlowerMinimums, type FlowerProgress, type FlowerResume,
} from '@/utils/flowerSearch';
import { solveFlowerPlan } from '@/utils/flowerSolver';

interface RequestKey {
  id: number;
  inputKey: string;
}

export type FlowerRequest = RequestKey & { params: SolveMultiRecipeParams } & (
  | { mode: 'quick' }
  | {
    mode: 'deep';
    baseline: Layout;
    quick: Layout;
    minimums?: FlowerMinimums;
    resume?: FlowerResume;
    timeBudgetMs: number;
    deadline: number;
  }
);

type ReplyBody =
  | { kind: 'quick'; layout: Layout }
  | { kind: 'progress'; progress: FlowerProgress }
  | { kind: 'checkpoint' | 'complete'; result: FlowerCheckpoint };

export type FlowerReply = RequestKey & { sequence: number } & ReplyBody;

self.onmessage = ({ data }: MessageEvent<FlowerRequest>) => {
  const { id, inputKey, params } = data;
  let sequence = 0;
  const send = (body: ReplyBody) => {
    self.postMessage({ id, inputKey, sequence: ++sequence, ...body } satisfies FlowerReply);
  };
  if (data.mode === 'quick') {
    send({ kind: 'quick', layout: solveFlowerPlan(params, 'quick') });
    return;
  }
  const result = searchFlowerPlan(params, data.baseline, {
    deadline: data.deadline,
    quick: data.quick,
    minimums: data.minimums,
    resume: data.resume,
    onProgress: progress => send({ kind: 'progress', progress }),
    onCheckpoint: checkpoint => send({ kind: 'checkpoint', result: checkpoint }),
  });
  send({ kind: 'complete', result });
};
