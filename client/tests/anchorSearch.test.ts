import { describe, expect, it } from 'vitest';
import { compactSpecialties } from '@/catalog/isletTargets';
import { groupMatches, rankIslets, suggestions, type PlanTarget } from '@/records/isletFilters';
import { anchorCatalog } from '@/catalog/anchorCatalog';
import { isletById } from '@/catalog/handbookStarsea';

function rank(targets: PlanTarget[], missingOnly = true) {
  const plan = { targets: new Set(targets), caught: new Set(['41001']), missingOnly };
  return rankIslets(plan, new Set(['lakebend-luca']));
}

describe('星锚搜索', () => {
  it('账号记录未读取时仍可浏览，不能把候选当作未收集', () => {
    const plan = { targets: new Set<PlanTarget>(['id:41001']), caught: null, missingOnly: true };
    const rows = rankIslets(plan, null, '', true);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(({ missing }) => missing === null)).toBe(true);
    expect(suggestions(anchorCatalog('zh-CN'), plan, null, 'ssjl', String).map(({ key }) => key)).toEqual(['id:41001']);
  });

  it('搜索花色和作物变体只返回家族与基础作物，未收集开关只排除生物和卡', () => {
    const catalog = anchorCatalog('zh-CN');
    const plan = { targets: new Set<PlanTarget>(), caught: new Set(['41001']), missingOnly: true };
    const search = (query: string, missingOnly = true) =>
      suggestions(catalog, { ...plan, missingOnly }, new Set(['lakebend-luca']), query, (section) => section)
        .map(({ key }) => key);
    expect(search('青小丽花')).toEqual(['family:dahlia']);
    expect(search('奇异蓝莓')).toEqual([120208]);
    expect(search('ssjl')).toEqual([]);
    expect(search('ssjl', false)).toEqual(['id:41001']);
    expect(search('')).not.toContain('card:lakebend-luca');
    expect(search('', false)).toContain('card:lakebend-luca');
  });

  it('雪莓屿合并蓝莓变异，保留各色花和其他特产', () => {
    const berry = isletById.get('berry')!;
    expect(compactSpecialties(berry).map(({ itemId }) => itemId).sort((a, b) => a - b))
      .toEqual([51016, 52064, 52067, 52070, 120208]);
    expect(rank([120208])).toMatchObject([{ islet: { id: 'berry' }, count: 1 }]);
  });

  it('单色只匹配对应花色，选整种小丽花时每岛只计一次', () => {
    const yellow = rank([50207]).map(({ islet }) => islet.id);
    expect(yellow).toContain('boardwalk-maze-luca');
    expect(yellow).not.toContain('lakebend-luca');
    const family = rank(['family:dahlia']);
    expect(family.map(({ islet }) => islet.id)).toContain('lakebend-luca');
    expect(family.map(({ islet }) => islet.id)).toContain('heartsea');
    expect(family.every(({ count }) => count === 1)).toBe(true);
  });

  it('按命中目标数降序，已收集的生物和卡只在关闭仅未收集时计入', () => {
    const targets: PlanTarget[] = ['id:41001', 'card:lakebend-luca', 'family:dahlia', 120208];
    const rows = rank(targets, false);
    expect(rows[0]).toMatchObject({ islet: { id: 'lakebend-luca' }, count: 3 });
    expect(rows.slice(1).every(({ count }) => count === 1)).toBe(true);
    expect(rank(targets).find(({ islet }) => islet.id === 'lakebend-luca')?.count).toBe(1);
    expect(rank(['card:lakebend-luca'])).toEqual([]);
    expect(rank(['card:lakebend-luca'], false)).toMatchObject([{ islet: { id: 'lakebend-luca' }, count: 1 }]);
  });

  it('相同命中组只显示一次，不合并数量相同但目标不同的组', () => {
    const targets: PlanTarget[] = ['id:41001', 'family:dahlia', 120208];
    const rows = rank(targets, false);
    const groups = groupMatches(rows);
    expect(groups[0].hits).toEqual(['id:41001', 'family:dahlia']);
    expect(groups.filter(({ hits }) => hits.length === 1).length).toBeGreaterThan(1);
    expect(groups.length).toBeLessThan(rows.length);
    expect(new Set(groups.flatMap((group) => group.rows))).toEqual(new Set(rows));
    expect(new Set(groups.map(({ hits }) => JSON.stringify(hits))).size).toBe(groups.length);
  });

  it('固定岛可指定卡片，但不计入通用丰饶卡', () => {
    expect(rank(['card:pot-garden'])).toMatchObject([{ islet: { id: 'pot-garden' }, count: 1 }]);
    expect(rank(['card'], false).map(({ islet }) => islet.id)).not.toContain('pot-garden');
  });
});
