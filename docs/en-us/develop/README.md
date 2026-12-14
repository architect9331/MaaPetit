# Developer Overview

MaaPetit targets *Petit Planet* on desktop (Windows x64 primary, Linux x86_64 experimental), combining a Tauri 2 Rust host, MaaFramework core, and a Python 3.12 Agent.

## Repository Layout

```text
MaaPetit/
├── interface.json            # ProjectInterface v2 manifest & project version
├── tasks/                    # Task, pretask, and preset definitions (*.json)
├── options/                  # Global game keys & runtime options (*.json)
├── resource/                 # i18n dicts, templates, ONNX models, pipeline/*.json
├── src/maapetit/             # Python 3.12 package (paths.py / mcp.py / agent/)
├── client/src/               # React 19 + TypeScript + Zustand frontend
├── client/src-tauri/         # Rust workspace (mxu / maapetit-core / maapetit-daemon)
├── ai/                       # Bundled MCP setup skill
├── build/                    # Runtime locks, OCR model locks, update mirrors
├── scripts/                  # Build, validation, delta patch, and release scripts
├── tests/                    # Python pytest offline test suite
└── docs/                     # Bilingual docs (zh-cn / en-us) & nav.json
```

## Toolchain Pins

- **Node.js**: `24.13.0` (`.node-version`)
- **pnpm**: `10.28.0` (`client/package.json`)
- **Rust**: `1.99.0` (`rust-toolchain.toml`)
- **Python / uv**: `3.12.10` (`.python-version` + `uv.lock`)
- **MaaFramework**: `5.14.2` (`pyproject.toml`)

## Reading Path

- Setup, dev run, packaging: [Build & Packaging](build.md)
- Tests, CI, and releases: [Testing, CI & Release](testing-and-ci.md)
- Module boundaries & privacy: [Architecture](architecture.md)
- Custom Python actions/recognitions: [Custom Agent Guide](custom-agent.md)
- Task & pipeline specs: [Interface & Task Schema](../protocol/interface-schema.md), [Pipeline & Model Spec](../protocol/pipeline-schema.md)
- PR workflow & docs style: [Contributing & PR Guide](contributing.md), [Documentation Guidelines](documentation-guidelines.md)
