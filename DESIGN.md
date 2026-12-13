# MaaPetit 设计约定

我们希望代码尽可能容易推理。每一个额外的状态、分支、抽象、依赖和兼容性承诺，都应该能够解释它为什么值得被维护。

> 现在有哪些代码可以删了？

1. **内部 API 可以破坏性变更。**
2. **删除不合适的测试。**如果未来有人用一个更简单、行为完全相同的实现替换现有代码，这个测试是否仍然应该通过？
3. **同一概念不换同义词。**而且，修饰词必须承担区分作用。
4. **PR不追求最小化改动大小。** PR不应当破坏可推理性、模块分层。

## 从调用者出发
- 把需要一起理解的代码放在一起。一个好接口能隐藏内部步骤，让调用者只关心输入、结果和有意义的失败。
- 让依赖指向提供能力的一方。比如路线执行和任务入口都需要移动操作，可以让二者依赖移动模块。若拆出的路线模块反过来访问主模块几十个私有函数，先重新划分职责。
- 为现有需求设计。引入配置、缓存、策略或回调时，说明实际变化点、要维护的约束或测得的开销。能沿用项目约定和现有库就沿用。

## 在边界解析数据

用户配置、框架回调、FFI 和识别结果进入业务逻辑时，先解析出有明确含义的值。内部函数直接接收这些值，避免沿调用链重复解析、补默认值或用反射探测能力。

把必须同步更新的状态交给一个对象维护，只开放有效的操作。独立的数据字段可以直接读取。给每个字段加一层同名转发无法减少调用者需要了解的细节。

## 观察、失败与取消

一次识别只描述当时的画面。进入下一步前，游戏可能已经切换页面。需要时重新截图确认，尤其是在购买、领取等重复执行会产生副作用的操作前。

| 情况 | 处理方式 |
| --- | --- |
| 画面中没有目标 | 返回未命中，由了解当前任务阶段的流程决定下一步 |
| 动画尚未结束 | 由一层流程管理等待、截止时间和重试，等待期间响应停止请求 |
| 模板损坏、模型加载失败 | 保留原始错误和资源上下文，交给能报告或恢复的边界处理 |
| 用户停止任务 | 让 TaskStopped 传播到任务边界，清理已持有的输入和资源，避免进入重试 |

## 架构检查

面向 main 的 PR 有一个 [Architecture 工作流](.github/workflows/architecture.yml)。目前暂时非阻塞。

Errors flagged by `deslop-please` must be fixed from first principles, don't do mechanical moves to hide them.
- `module-cycle` & `tangle`: what is the indented layer of abstraction? Which module should be at which layer?
- `field-leak` & `shallow-module`: Why we have these fields/functions at all? What are the patterns of use? Can they be hidden behind a narrow interface? Don't fix each leak one at a time, fix them holistically.
- `time-in-test`: what is the test waiting for? Wait for that itself, or pass the clock in and let the test set it.
- Draw a diagram to help user understand the before and proposed after structure.
