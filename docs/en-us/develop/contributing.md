# Contributing & PR Guide

## Before Starting

1. Check open issues and PRs to avoid duplicate work; comment or open a Draft PR to claim.
2. Fork `architect9331/MaaPetit` and branch from latest `main` (`feat/...`, `fix/...`, `docs/...`).
3. Keep each PR focused on a single topic.

## Pre-PR Checks

```powershell
uv run --no-project python scripts/release.py check
uv run --frozen ty check
uv run --frozen pytest
```

- Changed `client/src/`: run `pnpm --dir client test` and `pnpm --dir client run build`, and attach **built UI screenshots** to the PR body (use `no-ui-change: <reason>` if logic-only).
- Changed `client/src-tauri/`: run `cargo check --manifest-path client/src-tauri/Cargo.toml --locked` and `cargo test --manifest-path client/src-tauri/Cargo.toml --lib --locked`.
- Changed vision, navigation, cooking, resident assist, or HDR: verify in-game and note resolution/aspect (16:9 or 16:10), HDR state, and any untested paths in the PR body.

## Hard Rules

- **Config compatibility**: Never rename published `name` keys in `tasks/*.json` or `options/*.json`.
- **Versions**: Do not bump `interface.json` or client versions in routine PRs; the release workflow handles them.
- **Lockfiles**: Run `uv lock` after changing `pyproject.toml` (do not add `onnxruntime` or `torch`); update `build/resource-models.lock.json` and `THIRD_PARTY_NOTICES.md` when changing OCR models.
- **Bilingual & docs**: Sync `resource/i18n/zh_cn.json` and `en_us.json` for `$` keys; keep `docs/` 1:1 mirrored and run `uv run --frozen pytest tests/test_docs_and_mcp.py -v`.
- **Changelog**: Add a flat `- ` fragment in `changelog.d/<slug>.<feat|opt|fix|refactor|docs>.md`; do not edit `CHANGELOG.md` directly.
- **Privacy & hygiene**: Mask bottom-right player UIDs in screenshots; never commit `.build/`, `artifacts/`, `config/`, `logs/`, `debug/`, secrets, local paths, or personal AI configs (`AGENTS.override.md`, `CLAUDE*.md`, `.cursor/`, etc.).

## License & Community

- Licensed under `AGPL-3.0-only` (`LICENSE`); third-party notices live in `licenses/` and `THIRD_PARTY_NOTICES.md`.
- Open a GitHub Issue or join the dev QQ group `1136899996`.
