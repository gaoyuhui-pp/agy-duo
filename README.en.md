<div align="center">

<img src="./assets/logo.svg" alt="agy-duo logo" width="64" height="64" />

<h1>agy-duo</h1>

**Standalone Gemini × OpenAI Codex orchestration plugin for Antigravity — built-in zero-dependency `codex` MCP server and `/duo` balanced cross-model review.**

Let **Antigravity (Gemini)** orchestrate your local **OpenAI Codex CLI** directly — dynamic model & reasoning-effort discovery, difficulty-based routing, and background execution surviving Antigravity's `180s` MCP limit.

![version](https://img.shields.io/badge/version-0.1.0-3B82F6?style=flat-square)
![platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-111827?style=flat-square)
![node](https://img.shields.io/badge/node-%3E%3D20-16A34A?style=flat-square&logo=node.js&logoColor=white)
![deps](https://img.shields.io/badge/npm%20deps-0-0D9488?style=flat-square)
[![CI](https://github.com/gaoyuhui-pp/agy-duo/actions/workflows/ci.yml/badge.svg)](https://github.com/gaoyuhui-pp/agy-duo/actions/workflows/ci.yml)
![tests](https://img.shields.io/badge/unit%20tests-10%20passing-22C55E?style=flat-square)
[![license](https://img.shields.io/badge/license-MIT-475569?style=flat-square)](./LICENSE)

<p>
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p>
  <a href="#features">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#routing-matrix">Routing Matrix</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#mcp-tools">MCP Tools</a> ·
  <a href="#project-structure">Project Structure</a> ·
  <a href="#faq">FAQ</a>
</p>

</div>

---

## Features

- **Self-contained, zero dependencies**: Built purely on Node.js standard modules with no external npm packages or third-party bridge plugins. Install `agy-duo` once to expose your local OpenAI Codex CLI to Antigravity.
- **Dynamic model & reasoning-effort discovery**: Queries `codex app-server` at runtime (with `~/.codex/config.toml` fallback) to discover exact model slugs and `supportedReasoningEfforts` — no hardcoded model versions.
- **Three-tier balanced routing**: Keeps trivial Q&A and tiny edits single-model for speed; delegates routine coding to Codex Fast Worker with Gemini diff/test verification; runs adversarial cross-model review on architecture, core algorithms, hard bugs, and flagship technical writing.
- **Four anti-handoff rules**: Always verify real diffs and test outputs before reporting; triage critique points critically instead of blindly accepting them; enforce `read-only` on all review steps; cap cross-model review at 2 rounds.
- **Non-blocking background execution (>180s)**: `codex_run` supports `async: true` / `waitMs: 0` for parallel launches, `waitOnly: true` to resume awaiting running jobs past Antigravity's `180s` MCP deadline, and `sessionId` to continue existing Codex threads.

## Architecture

```mermaid
flowchart LR
  User["User (/duo or auto-trigger)"] --> Host["Antigravity (Gemini Orchestrator)"]
  Host -->|stdio JSON-RPC| MCP["agy-duo MCP Server (src/mcp-server.mjs)"]
  MCP --> Status["codex_status: probe CLI & model catalog"]
  MCP --> Ask["codex_ask: fast read-only critique & Q&A"]
  MCP --> Run["codex_run: background workspace execution"]
  Status -->|app-server / config.toml| CLI["Local OpenAI Codex CLI"]
  Ask -->|codex exec read-only| CLI
  Run -->|async jobId / sessionId| CLI
  CLI --> Sandbox["Sandbox Modes (read-only / workspace-write)"]
```

## Routing Matrix

`skills/duo/SKILL.md` and `rules/AGENTS.md` automatically route tasks across three tiers:

| Tier | Typical Tasks | Lead Execution | Cross-Model Review |
| :--- | :--- | :--- | :--- |
| **Tier 1 (Light)** | Quick Q&A, lookups, tiny edits (< ~30 lines outside core contracts), one-off scripts | **Gemini** directly | **None** (fast single-pass) |
| **Tier 2 (Medium — Code)** | Routine modules, multi-file edits, Python engineering, unit tests | **Fast Worker** (`codex_run`, `workspace-write`) | **Gemini** reads real diff & test output; 1 targeted `sessionId` follow-up if needed |
| **Tier 2 (Medium — UI / Docs)** | UI/motion pages, technical drafts, tutorials | **Gemini** leads | Optional 1-shot `codex_ask` (`read-only`) to check state logic, formulas, or snippets |
| **Tier 3 (High — Architecture)** | System design, trade-off analysis, API/contract changes | **Gemini** researches & drafts | **Deep Worker** (`read-only`) adversarial critique → **Gemini** triages & revises (max 2 rounds) |
| **Tier 3 (High — Core Code)** | Core algorithms, numerical/scoring logic, hard bugs, large refactors | **Gemini** defines constraints & acceptance → **Deep Worker** implements & tests | **Gemini** audits diff, edge cases & test rigor → targeted `sessionId` fix if needed (max 2 rounds) |
| **Tier 3 (High — Flagship Writing)** | Public technical articles, specs, flagship docs | **Gemini** writes full draft | **Deep Worker** (`read-only`) critiques accuracy, derivations & gaps → **Gemini** polishes |

> [!NOTE]
> Every review step uses `read-only` permissions and is capped at 2 rounds. Explicit user instructions (e.g. `"Gemini only"` or naming a specific model/effort) always override automatic routing.

## Quick Start

### Prerequisites

1. **Antigravity** (Desktop or CLI)
2. **Node.js ≥ 20**
3. **OpenAI Codex CLI** (`codex` installed and signed in, e.g. `npm i -g @openai/codex`)

### Installation

#### Option 1: Install script (macOS / Linux)

```bash
git clone https://github.com/gaoyuhui-pp/agy-duo.git
cd agy-duo
./install.sh          # copies into ~/.gemini/config/plugins/duo
# ./install.sh --link # symlinked dev mode
```

#### Option 2: Windows (PowerShell)

```powershell
git clone https://github.com/gaoyuhui-pp/agy-duo.git
cd agy-duo
.\install.ps1         # copies into $HOME\.gemini\config\plugins\duo
# .\install.ps1 -Link # symlinked dev mode
```

#### Option 3: Direct clone into Antigravity plugins directory

```bash
git clone https://github.com/gaoyuhui-pp/agy-duo.git ~/.gemini/config/plugins/duo
```

To uninstall, run `./install.sh --uninstall` (or `.\install.ps1 -Uninstall` on Windows).

### Usage

- **Explicit**: Type `/duo <your task>` in Antigravity.
- **Automatic**: Non-trivial architecture, core algorithms, multi-file coding, complex frontend logic, and deep technical writing automatically activate `/duo`.
- **Override anytime**: Tell the agent `"Gemini only"` or `"use <model> with max effort"` to override automatic selection.

## MCP Tools

`mcp_config.json` runs `node ./src/mcp-server.mjs` to expose three native MCP tools:

| Tool | Purpose | Key Parameters |
| :--- | :--- | :--- |
| `codex_status` | Detect local Codex CLI availability, query dynamic model catalog & `supportedReasoningEfforts`, and list active/recent jobs | `forceRefresh` (boolean, bypass `60s` cache) |
| `codex_ask` | Fast ephemeral `read-only` question, critique, or fact-check | `prompt` (required), `systemPrompt`, `model`, `reasoningEffort`, `cwd`, `timeoutMs` (default `150000`) |
| `codex_run` | Autonomous workspace worker with background execution and thread resume | `prompt`, `cwd`, `permission` (`read-only` / `workspace-write` / `workspace-exec`), `model`, `reasoningEffort`, `role`, `async`, `waitMs` (default `120000`, max `150000`), `waitOnly`, `jobId`, `sessionId`, `timeoutMs` (default `1800000`, max `3600000`), `idleTimeoutMs` (default `900000`) |

### Personal Overrides

Create `rules/AGENTS.local.md` (gitignored) inside your installed plugin directory to pin personal model preferences or local skills without dirtying the repo.

## Project Structure

```text
agy-duo/
├── .github/
│   ├── ISSUE_TEMPLATE/     # Bug report & feature request templates
│   └── workflows/ci.yml    # GitHub Actions multi-OS unit tests
├── assets/logo.svg         # Plugin icon
├── rules/AGENTS.md         # Auto-activation rules
├── skills/duo/SKILL.md     # /duo orchestration & cross-model review protocol
├── src/
│   ├── codex-cli.mjs       # Codex CLI probe, app-server catalog & exec wrapper
│   └── mcp-server.mjs      # Zero-dependency stdio MCP server & job manager
├── test/                   # Native Node unit tests (node --test)
├── install.sh              # macOS / Linux installer
├── install.ps1             # Windows PowerShell installer
├── mcp_config.json         # Antigravity MCP server config
├── plugin.json             # Antigravity plugin manifest
└── package.json            # Package metadata & test script
```

Run the test suite locally:

```bash
npm test
```

## FAQ

**1. What happens if Codex CLI is not installed or not signed in?**
`codex_status` reports `available: false` with the exact reason, and Antigravity gracefully falls back to single-model execution without claiming cross-model review occurred.

**2. Why discover models dynamically instead of hardcoding them?**
Model slugs and supported reasoning efforts evolve with Codex releases. Calling `codex_status` once per session queries `codex app-server` live and validates `reasoningEffort` against `supportedReasoningEfforts`.

**3. How does `codex_run` handle tasks longer than 180 seconds?**
Each `codex_run` call caps `waitMs` at `150s`. If the worker is still running, it returns `stillRunning: true` and a `jobId`; the orchestrator then calls `codex_run({ jobId, waitOnly: true })` to continue waiting up to `3600s` total.

**4. How can I develop and test local changes?**
Install with `./install.sh --link` (or `.\install.ps1 -Link` on Windows) so Antigravity reads directly from your working copy.

## Contributing & License

- Bug reports and feature requests are welcome via [GitHub Issues](https://github.com/gaoyuhui-pp/agy-duo/issues) or Pull Requests.
- See [CHANGELOG.md](./CHANGELOG.md) for release notes.
- Licensed under the [MIT License](./LICENSE).
