# AI Assistant & MCP Setup

MaaPetit bundles no LLM. If you use Codex, Claude Code, or Cursor, connect them via the local `stdio` MCP server to read the manual or update your config.

## Setup

1. Open **Settings → AI Assistant** and optionally enable **Allow AI to Edit Config** (off/read-only by default; adds `--allow-write` when on).
2. Copy the generated snippet into your AI client's MCP config (uses the bundled Python runtime offline).
3. Optional: copy `ai/skills/maapetit-setup/` into `~/.codex/skills` or `~/.claude/skills`.
4. Ask your AI in plain language, e.g., *"Use maapetit to set up daily claims and auto-dialogue."*

## Permissions & Safety

- **Read-only (default)**: Inspects status, tasks, options, and manual pages (4 read tools).
- **Write (`--allow-write`)**: Enables toggling/adding tasks and updating options or game keys (4 write tools). It can **never** start tasks, control the game, read credentials, or accept the first-run notice.
- **Write guards**: Refuses writes while MaaPetit is running, validates against JSON schemas, and backs up `config/mxu-MaaPetit.json` to `config/ai-backups/` (keeps last 20).

See [MCP Tool Protocol](../protocol/mcp-protocol.md) for wire details.
