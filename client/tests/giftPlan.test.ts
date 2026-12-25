import { describe, expect, it } from 'vitest';
import { countedAs, dislikeTests, planGifts, type GiftGoal, type GiftLike, type GiftSupply, type Receiver } from '@/utils/giftPlan';

const like = (name: string, items: string[], more: Partial<GiftLike> = {}): GiftLike =>
  ({ reaction: 'like', name, found: false, items: new Set(items), inferred: new Set(), ...more });
const person = (id: string, likes: GiftLike[], more: Partial<Receiver> = {}): Receiver =>
  ({ id, likes, dislikes: [], skipped: new Set(), ...more });
const supply = ({ bag = {}, shop = {}, ...more }: { bag?: Record<string, [count: number, value: number | null]>; shop?: Record<string, number> } & Partial<Omit<GiftSupply, 'bag' | 'shop'>>): GiftSupply => ({
  bag: new Map(Object.entries(bag).map(([name, [count, value]]) => [name, { id: name, count, value }])),
  made: new Map(), materials: new Map(), shop: new Map(Object.entries(shop)), purchases: 5, ...more,
});
const names = (receivers: Receiver[], have: GiftSupply, goal: GiftGoal = 'cost') => {
  const plan = planGifts(receivers, have, goal);
  return { ...Object.fromEntries([...plan.gifts].map(([id, { name }]) => [id, name])), 花费: plan.cost, 家数: plan.visits };
};

describe('what to give the neighbors today', () => {
  it('puts something new before something cheap', () => {
    const heyu = person('heyu', [like('白色', ['石头'], { found: true }), like('水景', ['水缸'])]);
    expect(names([heyu], supply({ bag: { 石头: [9, 1], 水缸: [1, 76] } }))).toEqual({ heyu: '水缸', 花费: 76, 家数: 0 });
  });

  it('does not promise something new when nobody noted whether it was found out', () => {
    const heyu = person('heyu', [like('白色', ['石头'], { unsure: true }), like('水景', ['水缸'])]);
    const gift = (receiver: Receiver, bag: Record<string, [number, number]>) => planGifts([receiver], supply({ bag }), 'cost').gifts.get('heyu');
    expect(gift(heyu, { 石头: [9, 1], 水缸: [1, 76] })).toMatchObject({ name: '水缸', fresh: true, doubtful: false });
    expect(gift(heyu, { 石头: [9, 1] })).toMatchObject({ name: '石头', fresh: true, doubtful: true });
    // It may count for the one that is not known, and tell nothing new.
    const both = person('heyu', [like('白色', ['水缸'], { unsure: true }), like('水景', ['水缸'])]);
    expect(gift(both, { 水缸: [1, 76] })).toMatchObject({ match: { name: '白色' }, fresh: true, doubtful: true });
  });

  it('uses an outfit bought for neighbors first where it discovers something, and keeps it elsewhere', () => {
    const have = { ...supply({ shop: { 水缸: 20 } }), bag: new Map([['睡袍', { id: '1', count: 2, value: 500, outfit: true }], ['石头', { id: '2', count: 9, value: 300 }]]) };
    const fresh = person('a', [like('浪漫', ['睡袍', '石头', '水缸'])]);
    const known = person('b', [like('白色', ['睡袍', '石头'], { found: true })]);
    expect(names([fresh, known], have)).toEqual({ a: '睡袍', b: '石头', 花费: 800, 家数: 0 });
  });

  it('never gives what is disliked, even when it is loved too', () => {
    const heyu = person('heyu', [like('绿色', ['斗笠', '盆栽'], { reaction: 'love' })], { dislikes: [{ name: '古典', found: false, items: new Set(['斗笠']) }] });
    expect(names([heyu], supply({ bag: { 斗笠: [1, 1], 盆栽: [1, 50] } }))).toMatchObject({ heyu: '盆栽' });
    expect(planGifts([heyu], supply({ bag: { 斗笠: [1, 1] } }), 'cost').gifts.size).toBe(0);
  });

  it('shares single pieces so that everyone finds out something', () => {
    // Taking the cheapest for the first one would leave the second one with nothing.
    const a = person('a', [like('木制', ['凳子', '桌子'])]);
    const b = person('b', [like('绿色', ['凳子'])]);
    expect(names([a, b], supply({ bag: { 凳子: [1, 10], 桌子: [1, 12] } }))).toEqual({ a: '桌子', b: '凳子', 花费: 22, 家数: 0 });
    expect(names([a, b], supply({ bag: { 凳子: [2, 10], 桌子: [1, 12] } }))).toEqual({ a: '凳子', b: '凳子', 花费: 20, 家数: 0 });
  });

  it('spends the least, or goes to the fewest shops', () => {
    const a = person('a', [like('白色', ['杯子', '水缸'])]);
    const b = person('b', [like('水景', ['水缸'])]);
    const c = person('c', [like('木制', ['黑板', '木架'])]);
    const d = person('d', [like('运动', ['黑板'])]);
    const shop = { 杯子: 50, 水缸: 380, 黑板: 230, 木架: 20 };
    expect(names([a, b, c, d], supply({ shop }))).toEqual({ a: '杯子', b: '水缸', c: '木架', d: '黑板', 花费: 680, 家数: 4 });
    expect(names([a, b, c, d], supply({ shop }), 'visits')).toEqual({ a: '水缸', b: '水缸', c: '黑板', d: '黑板', 花费: 1220, 家数: 2 });
  });

  it('goes out only for something new when the goal is to stay home', () => {
    const a = person('a', [like('白色', ['杯子'])]);
    const b = person('b', [like('木制', ['凳子', '木架'], { found: true })]);
    const have = supply({ bag: { 凳子: [1, 90] }, shop: { 杯子: 50, 木架: 20 } });
    expect(names([a, b], have, 'visits')).toEqual({ a: '杯子', b: '凳子', 花费: 140, 家数: 1 });
    expect(names([a, b], have)).toEqual({ a: '杯子', b: '木架', 花费: 70, 家数: 2 });
  });

  it('buys no more pieces than are left today', () => {
    const people = ['a', 'b', 'c', 'd'].map((id) => person(id, [like('白色', ['杯子'])]));
    const plan = planGifts(people, supply({ shop: { 杯子: 50 }, purchases: 3 }), 'visits');
    expect([plan.gifts.size, plan.visits, plan.cost]).toEqual([3, 1, 150]);
    expect(planGifts(people, supply({ shop: { 杯子: 50 }, purchases: 0 }), 'cost').gifts.size).toBe(0);
  });

  it('does not use the same materials twice', () => {
    const a = person('a', [like('草', ['草球', '草席'])]);
    const b = person('b', [like('木', ['草椅'])]);
    const made: GiftSupply['made'] = new Map([
      ['草球', { source: 'craft', materials: new Map([['50000', 15]]), value: 15 }],
      ['草椅', { source: 'craft', materials: new Map([['50000', 10]]), value: 10 }],
    ]);
    const have = supply({ made, materials: new Map([['50000', 20]]), bag: { 草席: [1, 40] } });
    expect(names([a, b], have)).toEqual({ a: '草席', b: '草椅', 花费: 50, 家数: 0 });
    expect(names([a], have)).toMatchObject({ a: '草球' });
  });

  it('uses what is only a guess, or has no known price, last', () => {
    const a = person('a', [like('白色', ['杯子'], { inferred: new Set(['白玫瑰']) })]);
    const have = { 白玫瑰: [9, 1] as [number, number], 杯子: [1, 500] as [number, number] };
    expect(names([a], supply({ bag: have }))).toMatchObject({ a: '杯子' });
    expect(planGifts([a], supply({ bag: { 白玫瑰: [9, 1] } }), 'cost').gifts.get('a')).toMatchObject({ name: '白玫瑰', doubtful: true, fresh: true });
    const b = person('b', [like('肥料袋', ['肥料']), like('白色', ['杯子'])]);
    expect(names([b], supply({ bag: { 肥料: [9, null], 杯子: [1, 500] } }))).toMatchObject({ b: '杯子' });
  });

  it('expects nothing new of a gift that counts for something found out before', () => {
    // As seen in the game: black slippers counted as something black, which was found out, and not as slippers.
    const manna = person('manna', [like('黑色', ['黑拖鞋', '黑板'], { found: true }), like('拖鞋', ['黑拖鞋', '黄拖鞋'])]);
    const gift = (bag: Record<string, [number, number]>) => planGifts([manna], supply({ bag }), 'cost').gifts.get('manna');
    expect(gift({ 黑拖鞋: [1, 10], 黄拖鞋: [1, 90] })).toMatchObject({ name: '黄拖鞋', fresh: true, doubtful: false });
    expect(gift({ 黑拖鞋: [1, 50], 黑板: [1, 10] })).toMatchObject({ name: '黑板', match: { name: '黑色' }, fresh: false });
    expect(gift({ 黑拖鞋: [1, 50] })).toMatchObject({ match: { name: '黑色' }, fresh: false, doubtful: false });
  });

  it('is sure of something new only when nothing else could take its place', () => {
    // The other way round was never seen.
    const tika = person('tika', [like('农牧装饰', ['谷仓', '草垛']), like('木制', ['谷仓', '凳子'], { found: true })]);
    const have = supply({ bag: { 谷仓: [1, 10], 草垛: [1, 90] } });
    expect(planGifts([tika], have, 'cost').gifts.get('tika')).toMatchObject({ name: '草垛', fresh: true, doubtful: false });
    expect(planGifts([tika], supply({ bag: { 谷仓: [1, 10] } }), 'cost').gifts.get('tika')).toMatchObject({ name: '谷仓', fresh: true, doubtful: true });
    // What is loved goes before what is liked, so a like found out before takes nothing away.
    const msafiri = person('msafiri', [like('风滚草', ['风滚草'], { reaction: 'love' }), like('藤草', ['风滚草'], { found: true })]);
    expect(planGifts([msafiri], supply({ bag: { 风滚草: [1, 9] } }), 'cost').gifts.get('msafiri')).toMatchObject({ fresh: true, doubtful: false });
    // Of two that are both hidden, the one further up on the page.
    const both = person('tika', [like('木制', ['谷仓']), like('农牧装饰', ['谷仓'])]);
    expect(planGifts([both], supply({ bag: { 谷仓: [1, 10] } }), 'cost').gifts.get('tika')).toMatchObject({ match: { name: '木制' }, doubtful: false });
  });

  it('knows what a flower counts for only when its colours do not matter', () => {
    const guess = (more: Partial<GiftLike> = {}) => like('红色', [], { inferred: new Set(['玫瑰']), ...more });
    const flowers = (more: Partial<GiftLike> = {}) => like('鲜花', ['玫瑰'], more);
    const counted = (likes: GiftLike[]) => { const { match, ...rest } = countedAs(likes, '玫瑰')!; return { ...rest, as: match.name }; };
    // Perhaps red, which was found out or would be found out instead.
    expect(counted([guess({ found: true }), flowers()])).toEqual({ as: '鲜花', fresh: true, doubtful: true });
    expect(counted([guess(), flowers()])).toEqual({ as: '鲜花', fresh: true, doubtful: true });
    expect(counted([flowers(), guess()])).toEqual({ as: '鲜花', fresh: true, doubtful: false });
    expect(counted([guess(), flowers({ found: true })])).toEqual({ as: '红色', fresh: true, doubtful: true });
    expect(counted([flowers({ found: true }), guess()])).toEqual({ as: '鲜花', fresh: false, doubtful: false });
    expect(countedAs([flowers()], '石头')).toBeNull();
  });

  it('has something made that was never collected only when nothing else is there', () => {
    const a = person('a', [like('木制', ['凳子', '书柜'])]);
    const made: GiftSupply['made'] = new Map([['书柜', { source: 'craft', materials: new Map([['30104', 3]]), value: 6, untried: true }]]);
    const have = { made, materials: new Map([['30104', 9]]) };
    expect(names([a], supply({ ...have, bag: { 凳子: [1, 90] } }))).toMatchObject({ a: '凳子' });
    expect(planGifts([a], supply(have), 'cost').gifts.get('a')).toMatchObject({ name: '书柜', untried: true });
  });

  it('leaves out what was put aside', () => {
    const a = person('a', [like('木制', ['凳子', '桌子'])], { skipped: new Set(['凳子']) });
    expect(names([a], supply({ bag: { 凳子: [1, 10], 桌子: [1, 12] } }))).toMatchObject({ a: '桌子' });
    const have = supply({ bag: { 桌子: [1, 12] } });
    have.bag.get('桌子')!.last = true;
    expect(planGifts([a], have, 'cost').gifts.size).toBe(0);
  });

  it('is as good as trying everything', () => {
    let seed = 5;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 60; round++) {
      const goods = Array.from({ length: 6 }, (_, i) => `物${i}`);
      const people = Array.from({ length: 4 }, (_, i) => person(`p${i}`, [
        like('新', goods.filter(() => random(4) === 0)), like('旧', goods.filter(() => random(3) === 0), { found: true })]));
      const bag = Object.fromEntries(goods.filter(() => random(2)).map((name) => [name, [1 + random(2), 1 + random(50)] as [number, number]]));
      const shop = Object.fromEntries(goods.filter(() => random(2)).map((name) => [name, 1 + random(50)]));
      const have = supply({ bag, shop, purchases: random(4) });
      for (const goal of ['cost', 'visits'] as const) {
        // [new, given, first goal, second goal]; the larger one of the first difference is better
        const score = (picks: ([string, 'bag' | 'shop'] | null)[]) => {
          const bought = picks.filter((pick) => pick?.[1] === 'shop').map((pick) => pick![0]);
          for (const name of goods) if (picks.filter((pick) => pick?.[0] === name && pick[1] === 'bag').length > (bag[name]?.[0] ?? 0)) return null;
          if (bought.length > have.purchases) return null;
          const cost = picks.reduce((sum, pick) => sum + (pick ? (pick[1] === 'bag' ? bag[pick[0]][1] : shop[pick[0]]) : 0), 0);
          const visits = new Set(bought).size;
          const doubts = picks.filter((pick, i) => pick && people[i].likes.every(({ items }) => items.has(pick[0]))).length;
          return [picks.filter((pick, i) => pick && people[i].likes[0].items.has(pick[0])).length, picks.filter(Boolean).length, -doubts,
            ...(goal === 'cost' ? [-cost, -visits] : [-visits, -cost])];
        };
        const better = (a: number[], b: number[]) => { const i = a.findIndex((v, n) => v !== b[n]); return i >= 0 && a[i] > b[i]; };
        let best = score([null, null, null, null])!;
        const walk = (picks: ([string, 'bag' | 'shop'] | null)[]) => {
          if (picks.length === people.length) { const s = score(picks); if (s && better(s, best)) best = s; return; }
          walk([...picks, null]);
          const wanted = new Set(people[picks.length].likes.flatMap(({ items }) => [...items]));
          for (const name of wanted) { if (bag[name]) walk([...picks, [name, 'bag']]); if (shop[name]) walk([...picks, [name, 'shop']]); }
        };
        walk([]);
        const plan = planGifts(people, have, goal);
        const mine = [[...plan.gifts.values()].filter(({ fresh }) => fresh).length, plan.gifts.size, -[...plan.gifts.values()].filter(({ doubtful }) => doubtful).length, ...(goal === 'cost' ? [-plan.cost, -plan.visits] : [-plan.visits, -plan.cost])];
        expect(mine.map((v) => v + 0), `${round} ${goal}`).toEqual(best.map((v) => v + 0));
      }
    }
  });
});

it('tries a dislike with something held that is not liked as well, if there is one', () => {
  const heyu = person('heyu', [like('绿色', ['斗笠'])], { dislikes: [
    { name: '古典', found: false, items: new Set(['斗笠', '屏风']) }, { name: '荤菜', found: true, items: new Set(['烤肉']) }, { name: '塑料', found: false, items: new Set(['时钟']) }] });
  expect(dislikeTests(heyu, supply({ bag: { 斗笠: [1, 1], 屏风: [1, 42], 烤肉: [1, 5] } }))).toEqual([{ name: '古典', item: '屏风' }]);
  expect(dislikeTests(heyu, supply({ bag: { 斗笠: [1, 1] } }))).toEqual([{ name: '古典', item: '斗笠' }]);
});
