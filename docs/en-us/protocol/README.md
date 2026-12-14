# Protocol Overview

MaaPetit exposes three protocol layers:

- [Interface & Task Schema](interface-schema.md): Merge rules, task/preset index, and config persistence for `interface.json`, `tasks/*.json`, and `options/*.json`.
- [Pipeline & Model Spec](pipeline-schema.md): Node conventions under `resource/pipeline/*.json`, custom action/recognition registries, and ONNX models.
- [MCP Tool Protocol](mcp-protocol.md): stdio JSON-RPC 2.0 transport, permission modes, and all 8 tools in `python -m maapetit.mcp`.
