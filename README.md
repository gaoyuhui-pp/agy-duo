# agy-duo

**Standalone Gemini × OpenAI Codex orchestration plugin for Antigravity** — ships with a built-in, zero-dependency Codex MCP server and the `/duo` automatic routing + balanced cross-model review workflow.

[中文文档](./README.zh-CN.md)

## Why `agy-duo`?

- **Self-contained**: No extra bridge plugins or npm dependencies required. Install `agy-duo` once and Antigravity can invoke your local OpenAI Codex CLI directly.
- **Dynamic model discovery**: Queries `codex app-server` (with `~/.codex/config.toml` fallback) at runtime to discover exact model slugs and `supportedReasoningEfforts`—no hardcoded model versions.
- **Difficulty-based routing**:
  - **Tier 1 (Light)**: Simple Q&A or tiny edits stay single-model for speed.
  - **Tier 2 (Medium)**: Routine coding goes to Codex Fast Worker with Gemini verifying diffs & tests; UI/writing stays on Gemini with optional read-only logic checks.
  - **Tier 3 (High)**: Architecture, core algorithms, hard bugs, and flagship articles run adversarial cross-model review (capped at 2 rounds) with mandatory diff/test verification.
- **Non-blocking background runs**: Built-in `codex_run` supports `async: true` / `waitOnly: true` so long Codex tasks survive Antigravity's 180s MCP tool-call limit.

## Prerequisites

1. **Antigravity** (Desktop or CLI)
2. **Node.js ≥ 20**
3. **OpenAI Codex CLI** (`codex` installed and signed in, e.g. `npm i -g @openai/codex`)

## Installation

### Option 1: Install script (macOS / Linux)

```bash
git clone https://github.com/gaoyuhui-pp/agy-duo.git
cd agy-duo
./install.sh          # or ./install.sh --link for symlinked dev mode
```

### Option 2: Windows (PowerShell)

```powershell
git clone https://github.com/gaoyuhui-pp/agy-duo.git
cd agy-duo
.\install.ps1         # or .\install.ps1 -Link
```

### Option 3: Direct clone into Antigravity plugins directory

```bash
git clone https://github.com/gaoyuhui-pp/agy-duo.git ~/.gemini/config/plugins/duo
```

## Usage

- **Explicit**: Type `/duo <your task>` in Antigravity.
- **Automatic**: Non-trivial architecture, core algorithms, multi-file coding, complex frontend logic, and deep technical writing automatically activate `/duo`.
- **Override anytime**: Tell the agent `"Gemini only"` or `"use <model> with max effort"` to override automatic selection.

## Built-in MCP Tools (`codex`)

| Tool | Purpose |
| :--- | :--- |
| `codex_status` | Detect local Codex CLI, read dynamic model catalog & `supportedReasoningEfforts`, and inspect background jobs |
| `codex_ask` | Fast ephemeral `read-only` query for critiques, second opinions, or fact-checking |
| `codex_run` | Autonomous workspace worker (`read-only` / `workspace-write`) with `async`, `waitOnly`, and `sessionId` resume |

## Personal Overrides

Create `rules/AGENTS.local.md` (gitignored) inside your installed plugin directory to pin personal model preferences or local skills without dirtying the repo.

## Testing

```bash
npm test
```

## License

MIT
