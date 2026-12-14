# Documentation Guidelines

`docs/` serves GitHub browsing, offline bundles, MCP `read_manual`, and the static docs site.

## Layout & Mirroring

- `docs/zh-cn/` and `docs/en-us/` must stay a strict 1:1 file mirror within the same commit.
- `manual/` targets players (what it is, how to enable, common fixes); `protocol/` targets integrators; `develop/` targets contributors.
- Keep `docs/manual.md` and `docs/manual.en.md` intact as legacy redirect indexes.

## Maintaining `docs/nav.json`

- `file` uses paths relative to `docs/<locale>/`; directory `README.md` pages omit `/README` in `slug`.
- Match each page's `# ` H1 title with its `title` in `nav.json`; do not write manual TOCs or back-to-home bars.
- Do not remove existing keys in `legacyManualAnchors`.

## Formatting Rules

- **No raw HTML**: Do not use HTML tags in `docs/zh-cn/` or `docs/en-us/`; wrap angle-bracket placeholders in backticks (e.g. `<socket_id>`).
- **Callouts**: Use GFM alerts (`[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`), never adjacent or nested.
- **Internal links**: Use relative `.md` paths.
- **Punctuation & style**: Avoid em dashes (`—`); no emoji in headings or list items; use straight quotes `"` / `'` and backticks for keys/commands; link to source files instead of hand-copying volatile counts.

## Screenshots (`docs/images/`)

- Use lowercase kebab-case `.png` shared by both locales; pages with 5+ images go under `docs/images/<feature>/` (annotated diagrams use `*.png` and `*-en.png`).
- Mask bottom-right player UIDs on all in-game captures.

## Verification

```powershell
uv run --frozen pytest tests/test_docs_and_mcp.py -v
```
