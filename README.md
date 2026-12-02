<div align="center">

<img src="./assets/logo.svg" alt="agy-duo logo" width="64" height="64" />

<h1>agy-duo</h1>

**零依赖 Antigravity 双模型协同插件：内置原生 `codex` MCP 服务与 `/duo` 自动路由、分级互审协议。**

让 **Antigravity（Gemini）** 直接调度本机 **OpenAI Codex CLI** —— 动态发现模型与推理档位、按难度自动分工、后台异步执行突破 `180s` MCP 超时限制，装上即用。

![version](https://img.shields.io/badge/version-0.1.0-3B82F6?style=flat-square)
![platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-111827?style=flat-square)
![node](https://img.shields.io/badge/node-%3E%3D20-16A34A?style=flat-square&logo=node.js&logoColor=white)
![deps](https://img.shields.io/badge/npm%20%E4%BE%9D%E8%B5%96-0-0D9488?style=flat-square)
[![CI](https://github.com/gaoyuhui-pp/agy-duo/actions/workflows/ci.yml/badge.svg)](https://github.com/gaoyuhui-pp/agy-duo/actions/workflows/ci.yml)
![tests](https://img.shields.io/badge/%E5%8D%95%E5%85%83%E6%B5%8B%E8%AF%95-10%20passing-22C55E?style=flat-square)
[![license](https://img.shields.io/badge/license-MIT-475569?style=flat-square)](./LICENSE)

<p>
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

<p>
  <a href="#核心特性">核心特性</a> ·
  <a href="#架构概览">架构概览</a> ·
  <a href="#路由矩阵">路由矩阵</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#mcp-工具">MCP 工具</a> ·
  <a href="#项目结构">项目结构</a> ·
  <a href="#常见问题">常见问题</a>
</p>

</div>

---

## 核心特性

- **完全独立、零依赖**：不依赖任何第三方桥接插件或外部 npm 包，仅用 Node.js 原生标准库实现完整的 MCP stdio 服务端，安装 `agy-duo` 后即可直接调用本机 OpenAI Codex CLI。
- **动态模型与推理档位发现**：运行时通过 `codex app-server` 握手（并以 `~/.codex/config.toml` 作为兜底）动态读取本机可用的 model slug 与 `supportedReasoningEfforts`，不写死模型版本号。
- **三档难度自动路由**：简单问答与微调留在单模型直出；常规编码交由 Codex Fast Worker 并由主控审计 diff 与测试；复杂架构、核心算法与深度长文自动触发双向对抗审查。
- **四条防甩手验收纪律**：先核验真实 diff 与测试结果再汇报；对审查意见逐条甄别而非盲从；所有审查步骤强制 `read-only`；互审严格上限 2 轮收敛。
- **后台异步执行突破 180 秒限制**：内置 `codex_run` 支持 `async: true` / `waitMs: 0` 并行派发与 `waitOnly: true` 断点续等，搭配 `sessionId` 原线程续聊，长任务不因 Antigravity 的 `180s` MCP 调用超时而中断。

## 架构概览

```mermaid
flowchart LR
  User["用户请求 /duo 或自动触发"] --> Host["Antigravity (Gemini 主控)"]
  Host -->|stdio JSON-RPC| MCP["agy-duo MCP Server (src/mcp-server.mjs)"]
  MCP --> Status["codex_status: 探测可用性与模型目录"]
  MCP --> Ask["codex_ask: 轻量只读问答与挑刺"]
  MCP --> Run["codex_run: 后台工作区执行与续等"]
  Status -->|app-server / config.toml| CLI["本机 OpenAI Codex CLI"]
  Ask -->|codex exec read-only| CLI
  Run -->|async jobId / sessionId| CLI
  CLI --> Sandbox["沙箱权限控制 (read-only / workspace-write)"]
```

## 路由矩阵

插件内置的 `skills/duo/SKILL.md` 与 `rules/AGENTS.md` 会在合适场景自动激活，并按以下三档矩阵分配主执行与交叉审查角色：

| 难度档位 | 典型任务 | 主执行 | 交叉审查 |
| :--- | :--- | :--- | :--- |
| **Tier 1（轻量）** | 简单问答、快速查阅、30 行以内局部小改、一次性脚本 | **Gemini** 直接完成 | **无**（单模型直出） |
| **Tier 2（中等 · 代码）** | 常规模块开发、多文件修改、Python 工程、单元测试 | **Fast Worker**（`codex_run`，`workspace-write`） | **Gemini** 核对真实 diff 与测试输出；必要时按 `sessionId` 追改 1 次 |
| **Tier 2（中等 · UI / 文档）** | 前端交互页面、技术草稿、教程文档 | **Gemini** 主导 | 可选 1 次 `codex_ask`（`read-only`）核对状态逻辑、公式或代码片段 |
| **Tier 3（高难 · 架构）** | 系统架构设计、技术选型权衡、核心接口变更 | **Gemini** 调研并起草方案 | **Deep Worker**（`read-only`）对抗式挑刺 → **Gemini** 甄别并修订（最多 2 轮） |
| **Tier 3（高难 · 核心代码）** | 核心算法、数值与评分逻辑、疑难 Bug、大型重构 | **Gemini** 定约束与验收标准 → **Deep Worker** 实现并自测 | **Gemini** 审计 diff、边界条件与测试严谨性 → 按 `sessionId` 修复（最多 2 轮） |
| **Tier 3（高难 · 深度写作）** | 公开技术长文、工程规范、核心文档终稿 | **Gemini** 撰写完整初稿 | **Deep Worker**（`read-only`）审查事实准确性、推导与逻辑漏洞 → **Gemini** 润色 |

> [!NOTE]
> 所有 Tier 2 / Tier 3 任务在审查阶段都严格使用 `read-only` 权限，且最多进行 2 轮互审；你的明确指令（例如“只用 Gemini”或指定某个模型与推理档位）永远优先于默认路由。

## 快速开始

### 前置条件

1. **Antigravity**（桌面端或 CLI）
2. **Node.js ≥ 20**
3. **OpenAI Codex CLI**（已安装 `codex` 并完成本机登录，例如 `npm i -g @openai/codex`）

### 安装插件

#### 方式 1：macOS / Linux 一键脚本（推荐）

```bash
git clone https://github.com/gaoyuhui-pp/agy-duo.git
cd agy-duo
./install.sh          # 复制安装到 ~/.gemini/config/plugins/duo
# ./install.sh --link # 开发模式：建立软链接，本地改完即生效
```

#### 方式 2：Windows（PowerShell）

```powershell
git clone https://github.com/gaoyuhui-pp/agy-duo.git
cd agy-duo
.\install.ps1         # 复制安装到 $HOME\.gemini\config\plugins\duo
# .\install.ps1 -Link # 开发模式：建立符号链接
```

#### 方式 3：直接克隆到 Antigravity 插件目录

```bash
git clone https://github.com/gaoyuhui-pp/agy-duo.git ~/.gemini/config/plugins/duo
```

如需卸载，可在仓库目录执行 `./install.sh --uninstall`（Windows 下为 `.\install.ps1 -Uninstall`）。

### 使用方式

- **显式触发**：在 Antigravity 对话框中直接输入 `/duo 你的任务`。
- **自动触发**：当你提出架构设计、核心算法、多文件开发、复杂前端状态逻辑或深度技术写作需求时，规则会自动激活 `/duo` 流程。
- **随时覆盖**：在对话中说明“这次只用 Gemini”或指定模型名与推理档位，即可立即覆盖默认路由。

## MCP 工具

`mcp_config.json` 通过 `node ./src/mcp-server.mjs` 暴露三个原生 MCP 工具：

| 工具名 | 作用 | 核心参数 |
| :--- | :--- | :--- |
| `codex_status` | 探测本机 Codex CLI 是否可用、读取动态模型目录与 `supportedReasoningEfforts`，查看运行中或近期后台任务 | `forceRefresh`（布尔，跳过 `60s` 缓存重新探测） |
| `codex_ask` | 发送轻量、无状态的 `read-only` 提问、架构评审或事实核对 | `prompt`（必填）、`systemPrompt`、`model`、`reasoningEffort`、`cwd`、`timeoutMs`（默认 `150000`） |
| `codex_run` | 在指定工作区启动自主 Codex Worker，支持后台异步、多任务并行与原线程续聊 | `prompt`、`cwd`、`permission`（`read-only` / `workspace-write` / `workspace-exec`）、`model`、`reasoningEffort`、`role`、`async`、`waitMs`（默认 `120000`，上限 `150000`）、`waitOnly`、`jobId`、`sessionId`、`timeoutMs`（默认 `1800000`，上限 `3600000`）、`idleTimeoutMs`（默认 `900000`） |

### 本地个人偏好覆盖

可以在已安装的插件目录下新建 `rules/AGENTS.local.md`（已加入 `.gitignore`），用来固定个人偏好的模型、推理档位或私有触发条件，不会污染仓库提交。

## 项目结构

```text
agy-duo/
├── .github/
│   ├── ISSUE_TEMPLATE/     # Bug 反馈与功能建议模板
│   └── workflows/ci.yml    # GitHub Actions 多平台单元测试
├── assets/logo.svg         # 插件图标
├── rules/AGENTS.md         # 自动路由触发规则
├── skills/duo/SKILL.md     # /duo 协同与分级互审协议
├── src/
│   ├── codex-cli.mjs       # Codex CLI 探测、app-server 目录查询与 exec 封装
│   └── mcp-server.mjs      # 零依赖 MCP stdio 服务端与后台任务管理器
├── test/                   # Node 原生单元测试（node --test）
├── install.sh              # macOS / Linux 安装脚本
├── install.ps1             # Windows PowerShell 安装脚本
├── mcp_config.json         # Antigravity MCP 服务声明
├── plugin.json             # Antigravity 插件清单
└── package.json            # 包元信息与测试脚本
```

本地运行全部单元测试：

```bash
npm test
```

## 常见问题

**1. 本机没装 Codex CLI 或尚未登录时，插件会报错卡死吗？**
不会。`codex_status` 会返回 `available: false` 并说明原因，主控模型会自动回退为单模型直接完成任务，且不会虚构交叉审查结论。

**2. 为什么不直接把 Codex 模型名写死在提示词里？**
模型版本和支持的推理档位会随 Codex 更新而变化。每次会话首次调用 `codex_status` 时，`agy-duo` 会实时向本机 `codex app-server` 查询可用模型与 `supportedReasoningEfforts`（并在 `codex_ask` / `codex_run` 中做合法性校验），避免传出非法参数。

**3. 任务运行超过 180 秒被 MCP 截断怎么办？**
`codex_run` 单次等待上限收敛在 `150s` 以内；若后台任务仍在运行，会返回 `stillRunning: true` 与 `jobId`，主控只需继续调用 `codex_run({ jobId, waitOnly: true })` 即可无损续等，后台最长支持 `3600s` 总超时。

**4. 我想自己改插件源码，如何边改边测？**
使用 `./install.sh --link`（或 Windows 下 `.\install.ps1 -Link`）以软链接方式安装到插件目录，修改 `src/`、`skills/` 或 `rules/` 后在下一轮对话即可生效。

## 参与贡献与协议

- 遇到问题或有改进建议，欢迎提交 [GitHub Issues](https://github.com/gaoyuhui-pp/agy-duo/issues) 或发起 Pull Request。
- 版本更新记录见 [CHANGELOG.md](./CHANGELOG.md)。
- 本项目基于 [MIT License](./LICENSE) 开源。
