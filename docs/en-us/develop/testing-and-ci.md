# Testing, CI & Release

## Local Checks

```powershell
# Manifests, versions, lockfiles, JSON/Python syntax, and OCR hashes
uv run --no-project python scripts/release.py check

# Python typecheck and tests
uv run --frozen ty check
uv run --frozen pytest

# Docs and MCP tests
uv run --frozen pytest tests/test_docs_and_mcp.py -v

# Frontend tests and build
pnpm --dir client install --frozen-lockfile
pnpm --dir client test
pnpm --dir client run build

# Rust check and tests
cargo check --manifest-path client/src-tauri/Cargo.toml --locked
cargo test --manifest-path client/src-tauri/Cargo.toml --lib --locked
```

## CI Workflows

There are 9 workflows under `.github/workflows/`:

| File | Trigger | Purpose |
| --- | --- | --- |
| `ci.yml` | `push` / `pull_request` on `main` | Runs `preflight` plus path-filtered Python / client / Rust checks |
| `pr-frontend-screenshot.yml` | `pull_request` on `main` | Requires UI screenshots when `client/src/` changes |
| `antispam-guard.yml` | Issue / PR comment created or edited | Detects and removes spam comments |
| `tracking-issue-sync.yml` | `issues` events, `main` push, manual | Syncs `Part of #N` checklists and sub-issues |
| `build-windows.yml` | Manual on `main` or `release/*` | Finalizes version and `CHANGELOG.md`, builds Windows packages, publishes Release, and triggers Linux/mirrors |
| `build-linux.yml` | `workflow_call` / manual | Builds portable `.tar.gz` and attaches it to the Release |
| `sync-update-mirrors.yml` | `workflow_call` / manual | Syncs release assets to SourceForge |
| `mirrorchyan_release.yml` | Manual (dispatched by `publish`) | Uploads Windows zip to MirrorChyan |
| `mirrorchyan_release_note.yml` | `release: edited` / manual | Syncs release notes to MirrorChyan |

## Release & Mirrors

Routine merges do not release; user-visible changes go into `changelog.d/` fragments. To release, trigger `build-windows.yml`:

```powershell
# Auto-bump patch version on main
gh workflow run build-windows.yml --ref main

# Specific version or release branch
gh workflow run build-windows.yml --ref release/0.2.5 -f version=0.2.5
```

- `scripts/publish_release.py` rolls `changelog.d/` into `CHANGELOG.md`, bumps `interface.json` (and client versions if `client/` changed), verifies hashes, and publishes the Release.
- `build-windows.yml` then triggers `build-linux.yml` for `.tar.gz`, MirrorChyan uploads, and SourceForge sync (requires `sourceforge_project` in `build/update-mirrors.json` plus `SOURCEFORGE_USERNAME`, `SOURCEFORGE_SSH_KEY`, `SOURCEFORGE_KNOWN_HOSTS`).

## Delta Patches & Update Mirrors

- `scripts/incremental.py` generates direct `.patch.zip` files for the last 10 versions alongside `*-update.json`; user paths (`config`, `cache`, `logs`, `debug`) are strictly excluded.
- Update mirrors live in `build/update-mirrors.json`; the client races GitHub and proxy nodes (6s timeout) and falls back to SourceForge if all else fails.
