import type { OptionValue } from './interface';

export const explorationFeatures = [
  {
    key: 'AssistDialogue',
    label: '自动对话',
    description: '检测到对白气泡时自动推进对白并按设置处理选项。',
    defaultValue: true,
  },
  {
    key: 'AssistPickup',
    label: '自动拾取',
    description: '检测到「[F] 拾取 / 采集 / 收获」提示时自动按交互键拾取，不会误触 NPC 对话。',
    defaultValue: false,
  },
  {
    key: 'AssistFishing',
    label: '自动提竿',
    description: '手动抛竿后监测咬钩图标，自动按住左键收线并防红线断线，收竿后自动松开。',
    defaultValue: false,
  },
  {
    key: 'AssistAutoEat',
    label: '自动吃食物',
    description: '饥饿值为 0 且已配置快捷食物时自动按 Z 吃食物，未配置食物时自动跳过。',
    defaultValue: false,
  },
] as const;

export type ExplorationFeature = typeof explorationFeatures[number]['key'];
export type ExplorationSettings = Record<ExplorationFeature, boolean>;
export const EXPLORATION_INSTANCE_ID = 'maapetit-exploration';

export function normalizeExplorationSettings(
  saved?: Partial<ExplorationSettings>,
  legacy?: Record<string, OptionValue>,
): ExplorationSettings {
  return Object.fromEntries(explorationFeatures.map(({ key, defaultValue }) => {
    const old = legacy?.[key];
    const value = typeof saved?.[key] === 'boolean' ? saved[key]
      : old?.type === 'switch' ? old.value
      : old?.type === 'select' ? old.caseName === 'Yes' : defaultValue;
    return [key, value];
  })) as ExplorationSettings;
}
