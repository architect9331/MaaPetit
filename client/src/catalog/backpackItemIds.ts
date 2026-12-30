/**
 * 物品中文名 → 背包记录里的物品 id。友邻礼物清单这类只有名字的地方，用它找背包里有几件。
 *
 * 名单和 agent 认背包用的是同一份（`resource/data/bag_items.json`，家具和服饰以外的物品），加上家具和服饰两份图鉴。
 * 都比较大，第一次用到时才加载。
 */
export type BackpackItemIds = ReadonlyMap<string, ItemId>;

/** 一样东西在游戏里的编号。记录里认东西都用它：名字会改，也会重名 */
export type ItemId = `${number}`;

let ids: Promise<BackpackItemIds> | null = null;

async function load(): Promise<BackpackItemIds> {
  const [goods, { furnitureCatalog }, { clothingCatalog }] = await Promise.all([
    import('@resource-data/bag_items.json'), import('./furnitureCatalog'), import('./clothingCatalog'),
  ]);
  // 同名的以先列的为准：「竹子」是砍下来的材料（30109），不是种在地里的植株（50270）
  const rows = [...(goods.default as unknown as readonly (readonly [number, string, number, number])[])].reverse();
  return new Map([
    ...[...furnitureCatalog.items, ...clothingCatalog.items].map(({ id, name }) => [name, `${id}`] as const),
    // 手册把「大花马齿苋」简称「马齿苋」（见 handbookFlowers.ts），两种叫法都能查
    ...rows.map(([id, name]) => [name.replace('大花马齿苋', '马齿苋'), `${id}`] as const),
    ...rows.map(([id, name]) => [name, `${id}`] as const),
  ]);
}

/** 加载失败时下次再试 */
export function loadBackpackItemIds(): Promise<BackpackItemIds> {
  ids ??= load().catch((error: unknown) => {
    ids = null;
    throw error;
  });
  return ids;
}
