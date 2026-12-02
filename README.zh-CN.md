# agy-duo

**面向 Antigravity 的独立 Gemini × OpenAI Codex 双模型协同插件**——内置零依赖的 Codex MCP 服务与 `/duo` 自动路由、分级互审协议，装上就能用。

[English README](./README.md)

## 核心特性

- **完全独立、零依赖**：不依赖任何第三方桥接插件或 npm 包。只装 `agy-duo` 这一个插件，就能让 Antigravity 直接调用本机 OpenAI Codex CLI。
- **动态模型发现**：运行时自动通过 `codex app-server`（及 `~/.codex/config.toml` 兜底）读取本机可用的模型列表和 `supportedReasoningEfforts`，不写死模型版本号。
- **三档难度自动路由（平衡档）**：
  - **Tier 1 轻量**：简单问答、几十行内小改动直接单模型直出，不浪费时间。
  - **Tier 2 中等**：常规代码与测试交由 Codex Fast Worker 并由主控核对 diff 与测试；前端审美与文章以 Gemini 为主，必要时拉 Codex 只读核对逻辑/公式。
  - **Tier 3 高难**：架构设计、核心算法、疑难 Bug 与深度长文终稿，走双向对抗审查（最多 2 轮强制收敛），禁止甩手不管。
- **突破 180 秒 MCP 超时**：内置 `codex_run` 支持 `async: true` 并行启动与 `waitOnly: true` 断点续等，长任务后台稳跑不中断。

## 环境要求

1. **Antigravity**（桌面端或 CLI）
2. **Node.js ≥ 20**
3. **OpenAI Codex CLI**（本机已安装 `codex` 并完成登录）

## 安装方法

### macOS / Linux

```bash
git clone https://github.com/gaoyuhui-pp/agy-duo.git
cd agy-duo
./install.sh          # 开发调试可用 ./install.sh --link 建立软链接
```

### Windows (PowerShell)

```powershell
git clone https://github.com/gaoyuhui-pp/agy-duo.git
cd agy-duo
.\install.ps1         # 开发调试可用 .\install.ps1 -Link
```

## 使用方式

- **手动触发**：在输入框直接打 `/duo 你的任务`。
- **自动触发**：遇到架构设计、核心算法、多文件开发、复杂前端逻辑或深度技术文章时会自动启用。
- **随时覆盖**：直接说“这次只用 Gemini”或指定某个模型与推理档位即可覆盖默认路由。

## 内置 MCP 工具

- `codex_status`：探测本机 Codex CLI 状态、动态模型目录与后台任务。
- `codex_ask`：快速一次性只读问答、架构挑刺与审稿。
- `codex_run`：工作区自主执行（支持 `read-only` / `workspace-write`、`async`、`waitOnly` 与 `sessionId` 续聊）。

## 本地个人偏好覆盖

可以在插件目录下新建 `rules/AGENTS.local.md`（已加入 `.gitignore`）来写自己的默认模型或私有 Skill 偏好，不会影响仓库干净提交。

## 运行测试

```bash
npm test
```

## 开源协议

MIT
