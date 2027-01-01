# 花朵单轮求解基准

在包含提交 `c3b2fc0d` 的仓库根目录使用 Node.js 24 运行。脚本用 `git show` 读取原版模块，在同一进程中交替调用原版和工作树。无需切换分支或导入外部样本。

```sh
# 原版的求解器配上现在的配方、判定、评分和第一遍求解，逐个深比较 QUICK 与 DEEP 的完整返回值
node client/benchmarks/flowerQuality.mjs --score

# 先看典型输入和混合参数，再单独测试逐色下限
node client/benchmarks/flowerQuality.mjs demo holdout
node client/benchmarks/flowerQuality.mjs holdout --protect
node client/benchmarks/flowerQuality.mjs holdout --protect-quick --json

# 测短预算，逐行输出 JSON，最后一行包含运行参数和汇总
node client/benchmarks/flowerQuality.mjs stress fresh --seconds 1 --json

# 不指定分组时运行全部样本。可在独立进程分别传 --shard 1/2 和 --shard 2/2
node client/benchmarks/flowerQuality.mjs
```

| 分组 | 数量 | 范围 |
| --- | ---: | --- |
| `verify`、`demo`、`trial` | 4、4、16 | 退火回退反例、常用示例、8 条单独试算路线的两种目标 |
| `holdout` | 168 | 84 个连通配方组合的随机地形、库存、成功率与优先级，固定种子 |
| `exact`、`matrix` | 136、504 | 小田与障碍、48 条默认配方及连通组合的六种环境 |
| `dimensions`、`stress` | 52、28 | 不限空间的库存比例、大田与扩展画布、极端求解层参数 |
| `sweep` | 582 | 7×7 与 8×6 内单个障碍逐格移动，覆盖两种目标与三种用量模式 |
| `fresh` | 19 | 新种子、15 格与 260 格阈值、32×32、零库存、缺配方等 |

前五行共 1,494 组历史回归。样本有意覆盖边界，含超出看板范围的求解层输入。组名沿用历史分组，已参与调优的输入不作盲测。

默认比较当前输入的原版完整 DEEP 与限时优化结果，每次上限 5 秒，`--seconds` 可选 1～30 的整数。用 `--protect` 时，取原版 DEEP 的每种目标色解析期望作为对应下限。出现硬约束或评分校验错误时，脚本打印组名和组内下标并以非零状态退出。

### 统计分母

每个输入只归入一个 `status`。限时测试中以下六项相加等于总输入数 `n`。仅 `feasible` 参与主目标、总期望和逐色期望的比较。前四项都会核验是否原样保留 QUICK。

| 状态 | 含义 |
| --- | --- |
| `noRecipe` | 未选配方，或按实际分色库存过滤后没有可用配方 |
| `insufficient` | 有配方，但自动配比的总株数不足 |
| `noBaseline` | 有效输入在截止前未完成 DEEP 保护基线 |
| `unmet` | 已完成保护基线，仍未得到同时满足所有约束的方案 |
| `feasible` | 已得到合格方案，含复核通过且原样保留的阵型 |
| `failed` | 执行或校验失败 |

`fresh` 中下标 14、16、17 属于 `noRecipe`，18 属于 `insufficient`。因此 1,513 个输入最多有 1,509 个可比较，预算较短时还要扣除 `noBaseline` 等。单独运行 `--score` 时全部输入都参与 QUICK 和 DEEP 的完整返回值比较，按 `equivalent` 和 `failed` 计数。

### 从 QUICK 预览保留当前期望

`--protect-quick` 模拟在点击深度优化前，为每种有产出的目标色设置当前期望下限。与界面一致，使用未四舍五入的解析值。主目标及逐色期望与 QUICK 比较，串色、受阻、孤株和可摆放尺寸仍以原版完整 DEEP 为保护条件，原版 DEEP 有判定的花色仍要有判定。该选项与 `--score`、`--protect` 互斥。

`--json` 中的 `before` 和 `delta` 以 QUICK 为参照，`deep` 和 `deltaDeep` 记录原版 DEEP 及相对它的变化。原版 DEEP 可能违反本次下限，`belowDeep` 单独列出主目标低于该参考值的可行结果数。回退时不输出两项差值。

### 通用统计

- `up/same/down` 按各自选定的主目标计数，「最高判定」比的是等效尝试次数，三项之和等于 `feasible`，比较容差为 10⁻⁶。`yieldDown` 统计总期望下降，`mixedDown / mixed` 表示多目标可行解中至少一个花色期望下降的组数及其分母。分色与总量均由原版求解器的评分给出，是近似值，不是页面上模拟出来的分布。
- `proof` 包括已证明主目标最优的 `optimal` 和已证明不可行的 `infeasible`。后者属于 `unmet`，其余未达标组只说明本轮未找到。
- `oldMs` 是原版 DEEP 耗时，`first` 为首次获得可用检查点的耗时，`ms` 为本次优化总耗时。均用毫秒，P50、P95 取向上取整的分位次序。限时统计排除 `noRecipe`、`insufficient` 和 `failed`，`first` 还会排除没有可用检查点的组。时长不含 QUICK、Worker 通信、渲染及基准自身的独立复算。
- `timeout` 统计求解器因达到时间限制而停止的次数，可能已保留可行解。`overBudget` 统计纯函数实际耗时超过预算的次数。界面会在截止时终止 Worker，只采用此前收到的有效结果，因此与直接调用的结果可能有差异。
- `--json` 输出每组从 0 开始的下标、前后判定与期望、按 `targetColors` 顺序对应的分色数据、限制项、完成批次与耗时。并行度和机器负载会影响限时内实际完成的批次。比较耗时时请固定设备、并行度和分组顺序。
