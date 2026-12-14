import type { JournalScope, JournalTag } from '@/services/journalService';

type LanguageKey = 'zh-CN' | 'zh-TW' | 'en-US' | 'ja-JP' | 'ko-KR';

/** 手账簿事项库分类：全部 / 日常必清 / 种植采集 / 商贸社交 / 每周计划 */
export type JournalCategory = 'daily' | 'planting' | 'trade' | 'weekly';

export const JOURNAL_CATEGORIES: JournalCategory[] = ['daily', 'planting', 'trade', 'weekly'];

type Localized = { 'zh-CN': string } & Partial<Record<LanguageKey, string>>;

export interface JournalTemplate {
  id: string;
  scope: JournalScope;
  tag: JournalTag;
  category: JournalCategory;
  /** 首次进入手账时默认填入 */
  default?: boolean;
  title: Localized;
  note: Localized;
}

export const JOURNAL_TEMPLATES: JournalTemplate[] = [
  // 日常必清
  {
    id: 'daily-footprint',
    scope: 'daily',
    tag: 'achievement',
    category: 'daily',
    default: true,
    title: { 'zh-CN': '攒满今日足迹首圈' },
    note: { 'zh-CN': '下厨、钓鱼、聊天都能涨进度，满圈领取当日露芽' },
  },
  {
    id: 'daily-tv-shop',
    scope: 'daily',
    tag: 'misc',
    category: 'daily',
    default: true,
    title: { 'zh-CN': '电视购补货星锚' },
    note: { 'zh-CN': '每日限购 3 枚，包里最多存 10 枚，登岛探险必备' },
  },
  {
    id: 'daily-delivery',
    scope: 'daily',
    tag: 'cooking',
    category: 'daily',
    default: true,
    title: { 'zh-CN': '接收星订单送餐' },
    note: { 'zh-CN': '手机接单配送美食，留意左上角今日剩余单数' },
  },
  {
    id: 'daily-neighbor',
    scope: 'daily',
    tag: 'neighbor',
    category: 'daily',
    default: true,
    title: { 'zh-CN': '找友邻唠嗑送礼' },
    note: { 'zh-CN': '每位友邻当天首次聊天涨好感，每天可赠 1 份心意' },
  },
  {
    id: 'daily-market',
    scope: 'daily',
    tag: 'starsea',
    category: 'daily',
    default: true,
    title: { 'zh-CN': '星空市街攒果冻' },
    note: { 'zh-CN': '街市日常与小游戏共享每天 80 枚上限，别忘摇免费转盘' },
  },
  {
    id: 'daily-main-quest',
    scope: 'daily',
    tag: 'misc',
    category: 'daily',
    title: { 'zh-CN': '推进主线与友邻剧情' },
    note: { 'zh-CN': '做到提示「等待明天」即可收手，隔天再看新章' },
  },
  {
    id: 'daily-recipe-mastery',
    scope: 'daily',
    tag: 'cooking',
    category: 'daily',
    title: { 'zh-CN': '练菜刷料理熟练度' },
    note: { 'zh-CN': '挑几道目标菜谱每天各做一遍，稳步提升厨艺' },
  },
  {
    id: 'daily-month-card',
    scope: 'daily',
    tag: 'achievement',
    category: 'daily',
    title: { 'zh-CN': '领种星月卡每日露芽' },
    note: { 'zh-CN': '月卡生效期每天领 40 露芽，漏领最多保留 3 天' },
  },
  {
    id: 'daily-checkin',
    scope: 'daily',
    tag: 'achievement',
    category: 'daily',
    title: { 'zh-CN': '社区每日签到领福利' },
    note: { 'zh-CN': '米游社（国服）或 HoYoLAB（国际服）每天打卡 1 次' },
  },

  // 种植采集
  {
    id: 'daily-farm',
    scope: 'daily',
    tag: 'crop',
    category: 'planting',
    default: true,
    title: { 'zh-CN': '照料农田与收菜' },
    note: { 'zh-CN': '雨雪天气田地自带湿润，无需手动浇水' },
  },
  {
    id: 'daily-flower',
    scope: 'daily',
    tag: 'flower',
    category: 'planting',
    default: true,
    title: { 'zh-CN': '花圃浇水等杂交' },
    note: { 'zh-CN': '同色花卉相邻并留好空地，次日查看杂交新色' },
  },
  {
    id: 'daily-gather',
    scope: 'daily',
    tag: 'misc',
    category: 'planting',
    default: true,
    title: { 'zh-CN': '砍树敲石翻土包' },
    note: { 'zh-CN': '顺手囤足木料、树胶、矿石与土包陨石素材' },
  },
  {
    id: 'daily-meteor',
    scope: 'daily',
    tag: 'starsea',
    category: 'planting',
    title: { 'zh-CN': '捕飞流星与海边拾星' },
    note: { 'zh-CN': '自家星球可捕 3 颗飞流星，海岸边顺手拾 1 颗漂流星' },
  },
  {
    id: 'daily-snowman',
    scope: 'daily',
    tag: 'misc',
    category: 'planting',
    title: { 'zh-CN': '积雪日清雪堆雪人' },
    note: { 'zh-CN': '星球有积雪时清理雪堆，每天上限堆 3 个雪人' },
  },
  {
    id: 'daily-weather-creature',
    scope: 'daily',
    tag: 'fishing',
    category: 'planting',
    title: { 'zh-CN': '按天气补生物图鉴' },
    note: { 'zh-CN': '留意当前时段与晴雨限定的鱼、虫和赶海生物' },
  },

  // 商贸社交
  {
    id: 'daily-price-watch',
    scope: 'daily',
    tag: 'misc',
    category: 'trade',
    title: { 'zh-CN': '盯盘今日菜市报价' },
    note: { 'zh-CN': '12:00 与 20:00 两次调价，比兑高价再出手' },
  },
  {
    id: 'daily-shop-new',
    scope: 'daily',
    tag: 'misc',
    category: 'trade',
    title: { 'zh-CN': '逛格连与电视购上新' },
    note: { 'zh-CN': '每天看看格连展示柜和络米电视购上了哪些新品' },
  },
  {
    id: 'daily-furniture-buy',
    scope: 'daily',
    tag: 'misc',
    category: 'trade',
    title: { 'zh-CN': '问格连今日高价收家具' },
    note: { 'zh-CN': '打听格连今天点名回收的家具款式，轻松赚星币' },
  },
  {
    id: 'daily-street-trade',
    scope: 'daily',
    tag: 'starsea',
    category: 'trade',
    title: { 'zh-CN': '街市阿莱限时主题收购' },
    note: { 'zh-CN': '12:00–19:00 前往街市找阿莱按当日主题提交物品' },
  },
  {
    id: 'daily-quiz',
    scope: 'daily',
    tag: 'achievement',
    category: 'trade',
    title: { 'zh-CN': '墨尔斯答题攒万象礼' },
    note: { 'zh-CN': '每天找墨尔斯答题拿礼券，再去爪爪处兑换当日礼品' },
  },
  {
    id: 'daily-neighbor-visit',
    scope: 'daily',
    tag: 'neighbor',
    category: 'trade',
    title: { 'zh-CN': '串门好友星球互助' },
    note: { 'zh-CN': '逛好友商店（合限 5 次）、用满 3 次采集，顺手收发星念信' },
  },
  {
    id: 'daily-consignment-shelf',
    scope: 'daily',
    tag: 'misc',
    category: 'trade',
    title: { 'zh-CN': '打理自家寄售货架' },
    note: { 'zh-CN': '每栏放置同一种货品，访客每天最多可购 3 次' },
  },
  {
    id: 'daily-star-bay-invite',
    scope: 'daily',
    tag: 'neighbor',
    category: 'trade',
    title: { 'zh-CN': '星湾邀访心仪友邻' },
    note: { 'zh-CN': '亲密度满 2 级的友邻可邀请来自己星球小聚' },
  },

  // 每周计划
  {
    id: 'weekly-dinner',
    scope: 'weekly',
    tag: 'neighbor',
    category: 'weekly',
    default: true,
    title: { 'zh-CN': '邀友邻共进聚餐' },
    note: { 'zh-CN': '每周最多主动邀约 2 场，同一位友邻每天限邀 1 次' },
  },
  {
    id: 'weekly-voyage',
    scope: 'weekly',
    tag: 'starsea',
    category: 'weekly',
    default: true,
    title: { 'zh-CN': '星海远航探岛' },
    note: { 'zh-CN': '带好星锚出发采宝，顺便补齐外岛限定图鉴' },
  },
  {
    id: 'weekly-star-market',
    scope: 'weekly',
    tag: 'misc',
    category: 'weekly',
    title: { 'zh-CN': '逛星友集市淘高价菜与好物' },
    note: { 'zh-CN': '每周顺手看看星友发布的菜价摊位与格连特惠' },
  },
  {
    id: 'weekly-handbook-review',
    scope: 'weekly',
    tag: 'achievement',
    category: 'weekly',
    title: { 'zh-CN': '盘点本周图鉴收集进度' },
    note: { 'zh-CN': '核对新解锁的服饰、家具与套组奖励，更新收集手账' },
  },
];

export function resolveJournalText(text: Localized, language: string): string {
  const localized = text as Partial<Record<LanguageKey, string>>;
  return localized[language as LanguageKey] ?? localized['en-US'] ?? localized['zh-CN'] ?? '';
}
