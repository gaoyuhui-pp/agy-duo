# Changelog

All notable changes to `agy-duo` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-02

### Added
- Standalone zero-dependency Codex MCP server (`src/mcp-server.mjs`) exposing `codex_status`, `codex_ask`, and `codex_run`.
- Dynamic Codex model catalog and `supportedReasoningEfforts` discovery via `codex app-server` with `~/.codex/config.toml` fallback (`src/codex-cli.mjs`).
- Non-blocking background execution (`async`, `waitMs`, `waitOnly`, `jobId`) and thread continuation (`sessionId`) surviving Antigravity's 180s MCP tool-call limit.
- `/duo` three-tier difficulty routing and balanced cross-model review protocol (`skills/duo/SKILL.md`, `rules/AGENTS.md`).
- Cross-platform install scripts (`install.sh`, `install.ps1`) and native Node.js unit test suite (`test/`).
- Bilingual documentation (`README.md` and `README.en.md`), GitHub Actions CI, and Issue templates.
