# 开发者导览

MaaPetit 面向《星布谷地》桌面端（Windows x64 为主，Linux x86_64 实验性），由 Tauri 2 Rust 宿主、MaaFramework 核心与 Python 3.12 Agent 组成。

## 目录结构

```text
MaaPetit/
├── interface.json            # ProjectInterface v2 清单与项目版本号
├── tasks/                    # 任务、预任务与内置预设 (*.json)
├── options/                  # 全局游戏键位、运行参数 (*.json)
├── resource/                 # i18n 字典、模板图片、ONNX 模型、pipeline/*.json
├── src/maapetit/             # Python 3.12 包 (paths.py / mcp.py / agent/)
├── client/src/               # React 19 + TypeScript + Zustand 前端
├── client/src-tauri/         # Rust Workspace (mxu / maapetit-core / maapetit-daemon)
├── ai/                       # 随包分发的 MCP 配置引导技能
├── build/                    # 运行时锁、OCR 模型锁、更新镜像配置
├── scripts/                  # 构建、校验、增量补丁与发版脚本
├── tests/                    # Python pytest 离线单测
└── docs/                     # 双语文档 (zh-cn / en-us) 与 nav.json
```

## 工具链版本

- **Node.js**：`24.13.0`（`.node-version`）
- **pnpm**：`10.28.0`（`client/package.json`）
- **Rust**：`1.99.0`（`rust-toolchain.toml`）
- **Python / uv**：`3.12.10`（`.python-version` + `uv.lock`）
- **MaaFramework**：`5.14.2`（`pyproject.toml`）

## 阅读路径

- 搭环境、运行、打包：[本地构建与打包](build.md)
- 跑测试、看 CI 与发版：[测试、CI 与发布](testing-and-ci.md)
- 理解模块边界与隐私设计：[系统架构](architecture.md)
- 写 Python 自定义动作/识别：[Agent 扩展开发](custom-agent.md)
- 查任务与流水线规范：[Interface 与任务配置](../protocol/interface-schema.md)、[Pipeline 与模型约定](../protocol/pipeline-schema.md)
- 提 PR 与写文档：[参与贡献与 PR 指南](contributing.md)、[文档编写规范](documentation-guidelines.md)
