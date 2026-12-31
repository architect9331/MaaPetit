import { countLiving, CRAFT_WAY, GLENN_WAY, livingWays, type LivingCatalog, type LivingCatalogId } from './livingCatalog';

/** 图鉴保留所有获取途径，组名只用于筛选。一个物品可以在多个组中出现。 */
export function livingWayGroup(id: LivingCatalogId, way: string): string {
  if (way === CRAFT_WAY || way === GLENN_WAY) return way;
  if (way.startsWith('络米电视购')) return '络米电视购';
  if (way.startsWith('星空街市')) return '星空街市';
  if (way.startsWith('星海唤舟')) return 'summon';
  if (way.startsWith('新春')) return 'newYear';
  if (id === 'clothing') {
    return ['初始拥有', '奖励', '季卡', '奇物商城礼包'].includes(way) ? way : 'other';
  }
  if (way === '万象收藏奖励' || way === '万礼馆兑换') return way;
  if (way.includes('礼盒')) return 'boxes';
  if (way.includes('旅行惊喜箱')) return 'travel';
  if (way.includes('备忘')) return 'memo';
  if (way.includes('赠礼')) return 'gifts';
  if (way.includes('特别玩法') || way.includes('友邻游戏')) return 'games';
  if (way.includes('友邻')) return 'neighbors';
  if (way.includes('漂流星')) return 'drift';
  if (/生日|西薇|节奏挑战/.test(way)) return 'events';
  return 'other';
}

/** 同一件家具可能来自好几种同组礼盒，主菜单只计一次，细分菜单各自计数。 */
export function livingWayOptions({ id, items }: LivingCatalog) {
  const ways = countLiving(items, livingWays);
  return countLiving(items, item => [...new Set(livingWays(item).map(way => livingWayGroup(id, way)))])
    .sort(([a], [b]) => Number(a === 'other') - Number(b === 'other'))
    .map(([group, count]) => ({
      group, count,
      ways: ways.filter(([way]) => livingWayGroup(id, way) === group),
    }));
}
