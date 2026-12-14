# 协议规范总览

MaaPetit 协议层包含三个接口：

- [Interface 与任务配置](interface-schema.md)：`interface.json`、`tasks/*.json`、`options/*.json` 的合并规则、任务与预设索引、配置落盘格式。
- [Pipeline 与模型约定](pipeline-schema.md)：`resource/pipeline/*.json` 节点规范、自定义 Action/Recognition 注册表、ONNX 模型清单。
- [MCP 工具协议](mcp-protocol.md)：`python -m maapetit.mcp` 的 stdio JSON-RPC 2.0 通信、权限模式与 8 个工具定义。
