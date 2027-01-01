import type { OptionValue, ProjectInterface } from '@/types/interface';

/** 支持「后台运行」模式的纯界面领奖 / 进程控制任务 */
const BACKGROUND_SUPPORTED_TASKS = new Set<string>([
  'start_game',
  'claim_mail',
  'claim_events',
  'claim_footprints',
  'claim_encyclopedia',
  'redeem_codes',
  'open_meteors',
  'close_game',
]);

/** 判断当前全局设置是否启用了「后台运行」模式 */
export const isBackgroundModeEnabled = (
  globalOptionValues: Record<string, OptionValue> | undefined,
  projectInterface: ProjectInterface | null | undefined,
): boolean => {
  const value = globalOptionValues?.FocusLostBehavior;
  if (value && value.type === 'select') {
    return value.caseName === 'Background';
  }
  const optDef = projectInterface?.option?.FocusLostBehavior;
  if (optDef && (!optDef.type || optDef.type === 'select')) {
    return (optDef.default_case || optDef.cases?.[0]?.name) === 'Background';
  }
  return false;
};

/** 判断任务在后台运行模式下是否允许执行（MXU 内置/前置任务及纯界面领奖任务允许，3D 寻路/钓鱼等仅限前台） */
export const isTaskBackgroundAllowed = (
  taskName: string | undefined,
  backgroundMode: boolean,
): boolean => {
  if (!backgroundMode || !taskName) return true;
  if (taskName.startsWith('__MXU_')) return true;
  return BACKGROUND_SUPPORTED_TASKS.has(taskName);
};
