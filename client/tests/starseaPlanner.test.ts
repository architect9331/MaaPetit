import { describe, expect, it } from 'vitest';
import { shortRegion, tierSeries } from '@/catalog/isletResources';
import { flowersByFamily, planCreatures } from '@/catalog/isletTargets';
import { islandProgress, isletResults, matchesPlan, rankIslets, type PlanTarget } from '@/records/isletFilters';
import { getIsletCreatureIds, isletById, islets } from '@/catalog/handbookStarsea';
import { creatureById } from '@/catalog/handbookCreatures';

const islands = islets.filter((item) => item.region);
function matching(targets: PlanTarget[], caught: string[] = [], opened: string[] = []) {
  return islands.filter((item) => matchesPlan(item, new Set(targets), new Set(caught), new Set(opened)))
    .map((item) => item.id);
}

describe('星屿规划', () => {
  it('无目标时保留原顺序，友邻偶遇不参与规划', () => {
    expect(matching([])).toEqual(islands.map((item) => item.id));
    expect(matchesPlan(islets.find((item) => !item.region)!, new Set(['card']), new Set(), new Set())).toBe(true);
  });

  it('从图鉴链接汇总花种，单色不会命中只展示其他颜色的岛', () => {
    expect(flowersByFamily.size).toBe(7);
    expect([...flowersByFamily.values()].flatMap((colors) => [...colors])).toHaveLength(21);
    const yellow = matching([50207]);
    expect(yellow).toContain('boardwalk-maze-luca');
    expect(yellow).not.toContain('lakebend-luca');
    expect(matching([...flowersByFamily.get('dahlia')!])).toContain('lakebend-luca');
  });

  it.each(['fish', 'insect', 'shore'] as const)('只匹配可登记且未收集的 %s', (kind) => {
    const ids = islands.flatMap(getIsletCreatureIds).filter((id) => creatureById.get(id)?.kind === kind);
    expect(ids.length).toBeGreaterThan(0);
    expect(matching([kind], ids)).toEqual([]);
    const missing = ids[0];
    expect(matching([kind], ids.filter((id) => id !== missing))).toEqual(
      islands.filter((item) => getIsletCreatureIds(item).includes(missing)).map((item) => item.id),
    );
  });

  it('忽略无法登记的贝壳', () => {
    const island = isletById.get('bluehole-cliffs')!;
    expect(matchesPlan({ ...island, creatures: { fish: [], insects: [], shore: [42016] } },
      new Set(['shore']), new Set(), new Set())).toBe(false);
  });

  it('丰饶卡排除固定岛、未列卡岛和已开宝箱，四档岛只计一次', () => {
    const cards = matching(['card']);
    expect(cards).toHaveLength(30);
    expect(cards).toContain('fjord');
    for (const id of ['pot-garden', 'garden-shrub', 'glasswater']) expect(cards).not.toContain(id);
    expect(matching(['card'], [], ['fjord'])).toEqual(cards.filter((id) => id !== 'fjord'));
  });

  it('搜索和未开箱条件取交集，分区进度分母不随规划改变', () => {
    const region = isletById.get('heartsea')!.region!;
    const plan = { targets: new Set([50207]), caught: new Set<string>() };
    const opened = new Set(['heartsea']);
    const result = isletResults(region, '双滩', false, opened, plan);
    expect(result.fullRegion).toHaveLength(12);
    expect(result.visible.map((item) => item.id)).toEqual(['heartsea']);
    expect(isletResults(region, '双滩', true, opened, plan).visible).toEqual([]);
    expect(isletResults(region, '湖心', false, opened, plan).visible).toEqual([]);
  });

  it('组合目标取并集，每岛只出现一次', () => {
    const ids = new Set([...matching(['card']), ...matching([50207])]);
    expect(matching(['card', 50207])).toEqual(islands.map((item) => item.id).filter((id) => ids.has(id)));
  });
});

describe('跨区规划与推荐', () => {
  const all = new Set(planCreatures.map(({ id }) => id));
  function rank(targets: PlanTarget[], caught = new Set<string>(), missingOnly = true) {
    return rankIslets({ targets: new Set(targets), caught, missingOnly }, new Set());
  }

  it('默认按未收集种数降序，全收集可切换到全部生物', () => {
    const rows = rank([]);
    expect(new Set(rows.map(({ islet }) => islet.region)).size).toBe(3);
    expect(rows.every(({ count }, i) => i === 0 || count <= rows[i - 1].count)).toBe(true);
    expect(rank([], all)).toEqual([]);
    expect(rank([], all, false).map((row) => row.count)).toEqual(rows.map((row) => row.count));
  });

  it('青鳉属于河鱼，水边昆虫不混入鱼类，已收集的物种不参与缺口统计', () => {
    const caught = new Set(all);
    caught.delete('41013');
    expect(rank(['river'], caught)).toHaveLength(16);
    expect(rank(['sea'], caught)).toEqual([]);
    expect(rank(['river', 'sea']).flatMap((row) => row.animals).every((item) => item.kind === 'fish')).toBe(true);
    expect(rank(['id:41013'], all, false)).toHaveLength(16);
    expect(rank(['id:41013'], all)).toEqual([]);
  });

  it('指定三色锦鲤与小丑鱼时，水车屿唯一双命中，跨类别不重复加分', () => {
    const rows = rank(['id:41001', 'id:41287']);
    expect(rows[0]).toMatchObject({ islet: { id: 'braided-streams' }, count: 2 });
    expect(rows.slice(1).every((row) => row.count === 1)).toBe(true);
    expect(rank(['river', 'id:41001'])).toEqual(rank(['river']));
  });

  it('混选花色、卡片和生物时开箱只扣卡片，全收集不影响花色', () => {
    const plan = { targets: new Set<PlanTarget>([52055, 'card', 'id:41001']), caught: new Set<string>() };
    const lake = (opened: string[]) => rankIslets(plan, new Set(opened), '湖心屿')[0];
    expect(lake([]).count).toBe(3);
    expect(lake(['lakebend-luca']).count).toBe(2);
    expect(rank([52055], all).some(({ islet }) => islet.id === 'lakebend-luca')).toBe(true);
    expect(rankIslets(plan, new Set(['lakebend-luca']), '湖心屿', true)).toEqual([]);
  });
});

describe('星图资源清单', () => {
  it('默认星区去编号，赛季沿用季字前的短名', () => {
    expect(['禾夏H83区', '沐雪季·禾夏H84区', '塔法T31区', '海风季·星区'].map(shortRegion))
      .toEqual(['禾夏', '沐雪', '塔法', '海风']);
  });

  it('保留未知、实测零、固定岛和独立第四档', () => {
    expect(tierSeries([2, null, 0, null])).toBe('2/?/0/?');
    expect(tierSeries([null])).toBe('?');
  });

  it('筛选只改变匹配目标，不改变整岛的未收集数', () => {
    const caught = new Set(['41001']);
    const row = rankIslets({ targets: new Set(['id:41287']), caught }, new Set(), '水车屿')[0];
    const progress = islandProgress(row.islet, caught);
    expect(row.animals).toHaveLength(1);
    expect(progress.missing).toHaveLength(18);
    expect(row.missing).toBe(progress.missing.length);
    expect(progress.categories).toEqual(new Set(['river', 'sea']));
  });

  it('生物已收齐时仍能查看花和未开箱的岛', () => {
    const caught = new Set(planCreatures.map(({ id }) => id));
    const plan = { targets: new Set<PlanTarget>(['card', 52055]), caught };
    const row = rankIslets(plan, new Set(), '湖心屿')[0];
    expect(row.missing).toBe(0);
    expect(row.card).toBeTruthy();
    expect(row.flowers).toEqual([52055]);
    expect(rankIslets(plan, new Set(['lakebend-luca']), '湖心屿')[0].card).toBeNull();
  });
});
