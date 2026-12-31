# 染发速查维护说明

花朵工作台通过 `@/features/flowers/dye` 导入 `useFlowerDye`。后续染发功能优先在本目录内修改，模块外的生产代码只引用这个入口。配方和花朵用色对每个玩家都一样，和别的游戏资料一起放在 `client/src/catalog/`。

| 修改内容 | 对应文件 |
| --- | --- |
| 导航、详情跳转、重置查询 | `index.tsx` |
| 按发色查、按花朵查和配方卡片 | `FlowerHairDye.tsx` |
| 原花色与配方列表 | `DyeFlowerList.tsx` |
| 列表和选花面板的展开收起动效 | `useDyeDisclosure.tsx`、`dyeFlowerList.css` |
| 对照表、色卡筛选、点选与锁定 | `FlowerDyeMatrix.tsx` |
| 选择框移动、分裂和合并 | `useDyeFrames.ts` |
| 表格样式、色点、品质描边 | `flowerDyeMatrix.css`、`DyeSwatch.tsx`、`DyeFlowerIcon.tsx` |
| 花朵详情中的染发用途 | `DyeDetail.tsx` |
| 花朵用色、配方和参考色调 | `client/src/data/handbook/flowerHairDye.json` |
| 用量、查询和排序 | `client/src/catalog/dyeLookup.ts` |

以图鉴的 `sourceId` 关联花朵，售价、品质和名称沿用图鉴数据。双色花同时参与两个分组。配方只记录无序组合，对照表和两个查询方向共用同一份数据。样式沿用 `mp-dye-` 前缀，动画遵循应用的动效设置。

六套文案沿用 `client/src/i18n/locales/*.ts` 的 `flowerWorkbench.dye`。数据测试在 `client/tests/flowerHairDye.test.ts`，工作台导航和详情回退测试在 `client/tests/workbenchLayouts.test.ts`。

## 移除功能

1. 在 `FlowerWorkbenchModal.tsx` 中移除 `useFlowerDye` 的导入和调用、`WorkbenchTab` 中的 `'dye'`、标签页、面板和共享详情中的 `renderHairDye` 传参。花朵详情会回退到原有的 `handbook.hairDye` 文案。
2. 移除本目录、上面两个资料文件、染发数据测试和工作台中测试染发跳转的用例。保留详情回退测试。
3. 清理六套文案中的 `flowerWorkbench.dye`、中英文工作台说明和未发布的染发更新日志。运行前端构建和测试，确认工作台仍可用。
