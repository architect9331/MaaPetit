/**
 * 怎么把选中的配方种成最好的一块田。别处只问这里，里面有哪些求解器、怎么分工，是这个文件夹自己的事：
 * - `solveFlowerPlan` 马上给一个阵，改一项设置就重算的那种；
 * - `searchFlowerPlan` 在限定的秒数里接着找，找到更好的就说一次，也能从上次停下的地方接着找，要放在 worker 里跑；
 * - `inspectFlowerLayout` 说一个阵得几分，每种花色能指望开几朵，和找的时候用的是同一个分数；
 * - `flowerInputKey` 认得出两次问的是不是同一个问题。
 */
export { searchFlowerPlan, type FlowerCheckpoint, type FlowerProgress, type FlowerResume } from './flowerSearch';
export { inspectFlowerLayout, solveFlowerPlan } from './flowerSolver';
export {
  MAX_FLOWER_SECONDS, MIN_FLOWER_SECONDS, flowerInputKey, flowerSeconds,
  type FlowerMinimums, type QuantityMode, type SolveMultiRecipeParams, type SolveMultiRecipeResult, type SolveObjective,
} from './flowerRequest';
