<a id="readme-top"></a>

[![贡献者][contributors-shield]][contributors-url]
[![Fork 数][forks-shield]][forks-url]
[![Star 数][stars-shield]][stars-url]
[![问题][issues-shield]][issues-url]
[![MIT 许可证][license-shield]](LICENSE)

<br />
<div align="center">
  <a id="batonflow"></a>
  <h1>batonflow</h1>
  <p>
    <strong>Pass the coding baton across any AI CLI—with automatic failover and zero lost context.</strong>
    <br />
    <a href="examples/USAGE_GUIDE.zh-CN.md"><strong>查看使用指南 »</strong></a>
    <br />
    <br />
    <a href="#3-零额度消耗体验内置-mock-接力">查看演示</a>
    &middot;
    <a href="https://github.com/wenzhang1/batonflow/issues/new?template=bug_report.yml">报告问题</a>
    &middot;
    <a href="https://github.com/wenzhang1/batonflow/issues/new?template=feature_request.yml">功能建议</a>
    <br />
    <a href="README.md">English</a> · 简体中文
  </p>
</div>

<details>
  <summary>目录</summary>
  <ol>
    <li><a href="#项目介绍">项目介绍</a></li>
    <li><a href="#架构与接力流程图">架构与接力流程图</a></li>
    <li>
      <a href="#快速开始">快速开始</a>
      <ul>
        <li><a href="#环境要求">环境要求</a></li>
        <li><a href="#1-通过-npm-安装或源码链接">1. 通过 npm 安装（或源码链接）</a></li>
        <li><a href="#2-进入你的项目一键初始化">2. 进入你的项目一键初始化</a></li>
        <li><a href="#3-零额度消耗体验内置-mock-接力">3. 零额度消耗体验内置 Mock 接力</a></li>
        <li><a href="#4-演练检查配置dry-run">4. 演练检查配置（Dry Run）</a></li>
      </ul>
    </li>
    <li>
      <a href="#配置说明batonflowconfigjson">配置说明（batonflow.config.json）</a>
      <ul>
        <li><a href="#核心字段">核心字段</a></li>
        <li><a href="#为执行者启用-acp">为执行者启用 ACP</a></li>
        <li><a href="#5-小时限额-vs-周限额三模式耗尽策略配置">5 小时限额 vs 周限额：三模式耗尽策略配置</a></li>
        <li><a href="#命令参数与退出码">命令、参数与退出码</a></li>
      </ul>
    </li>
    <li><a href="#与现有-agentsmd--claudemd-安全共存">与现有 AGENTS.md / CLAUDE.md 安全共存</a></li>
    <li><a href="#常见接力场景">常见接力场景</a></li>
    <li><a href="#扩展接入新的-ai-cli">扩展接入新的 AI CLI</a></li>
    <li><a href="#测试与发版流程">测试与发版流程</a></li>
    <li><a href="#开源协议">开源协议</a></li>
  </ol>
</details>

## 项目介绍

`batonflow` 是一个轻量级、**零外部依赖**、与客户端完全解耦的本地多智能体（**Planner + Executor**）接力调度框架。你可以将任意支持命令行/终端调用的 AI 编码工具（如 **Antigravity / Gemini**、**Claude Code**、**Codex CLI** 或自定义脚本）自由组合为 **规划验收者（Planner）** 与 **代码执行者（Executor）**，实现：

- **按复杂度动态分批派发**：高风险核心逻辑单步执行，低风险强关联样板 2~3 个打包执行。
- **按能力档位（`high` / `low`）动态路由模型**：屏蔽各家 CLI 模型命名差异，统一按档位调度。
- **分层限流识别与自动接力**：自动区分 **5 小时滚动/短周期限流（`short_limit`）** 与 **周限额/硬配额耗尽（`weekly_limit`）**，按 `executor_chain` 顺位交接。
- **三模式耗尽策略自由配置**：针对 5 小时限额和周限额分别支持 **`planner_takeover`（由 Planner 接手）**、**`manual_pause`（等待后手动继续）**、**`auto_wait`（时间到达自动重试继续）** 三种策略。
- **一行命令初始化（`batonflow init`）**：进入任意项目目录直接执行 `batonflow init`，零冲突初始化配置、工作流、任务板与**全客户端通用 Agent Skill**（自动写入 `.agents/skills/` 与 `.claude/skills/`，同时支持 `batonflow init --global-skill` 一键全局安装到 Antigravity、Claude Code、Codex、Gemini CLI、Cursor 与 OpenCode）。
- **基于 Git 与 `PLAN.md` 的跨客户端断点续传**：随时切换不同 AI 客户端无缝接着干，零上下文丢失。
- **与项目原有 `AGENTS.md` / `CLAUDE.md` 安全共存**：三层防串台保护（幂等锚点追加、`[BATONFLOW_EXECUTOR_MODE]` 身份前缀、硬递归环境变量锁），保留原有编码规范且杜绝死循环。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

## 架构与接力流程图

```mermaid
flowchart TD
    P["Planner (Antigravity / Claude Code / 任意客户端)"] -->|"读取 PLAN.md 与 WORKFLOW.md"| B["动态分批与档位决策 (high / low)"]
    B -->|"batonflow --tier high --task ..."| C["batonflow 调度器 (零依赖 Node.js)"]
    C -->|"首选 Executor"| E1["Codex CLI"]
    E1 -->|"退出码 0"| V["Planner 审查 git diff 并运行测试/构建"]
    E1 -->|"429 / 5小时限流 / 周限额"| E2["备用 Executor: Claude Code"]
    E2 -->|"退出码 0"| V
    E2 -->|"限流 / 周限额"| E3["备用 Executor: Gemini CLI"]
    E3 -->|"退出码 0"| V
    E1 & E2 & E3 -->|"普通代码报错 / 超时"| ERR["退出码 1: 查看日志并重试 (最多 2 次)"]
    E3 -->|"全链路耗尽"| POL{"识别限额类型并执行 exhaustion_policy"}
    POL -->|"short_limit + auto_wait"| WAIT["解析恢复时间 / 轮询等待并自动重试"]
    WAIT --> C
    POL -->|"manual_pause (5小时限额默认)"| PAUSE["退出码 2/3: 清理脏状态、标记 [!] 并暂停等待"]
    POL -->|"planner_takeover (周限额默认)"| TAKE["退出码 2/3: Planner 直接接管 PLAN.md 剩余任务"]
    V -->|"验收通过"| GIT["PLAN.md 标记 [x] + git commit 存档"]
    V -->|"验收失败"| ERR
```

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

## 快速开始

### 环境要求
- **Node.js ≥ 18**（零第三方 npm 依赖，`dependencies: {}`）
- **macOS 或 Linux** + `git`
- 本地已安装一个或多个 AI 编码 CLI（如 `codex`、`claude`、`gemini`）

### 1. 通过 npm 安装（或源码链接）

```bash
# 方式 A：通过 npm 全局安装（推荐）
npm install -g batonflow

# 方式 B：免安装直接用 npx 初始化
npx batonflow init

# 方式 C：从源码直接链接（无需 npm install）
git clone https://github.com/wenzhang1/batonflow.git
cd batonflow && npm link
```

### 2. 进入你的项目一键初始化

```bash
cd /path/to/your-project
batonflow init
# 可选适配器：batonflow init --adapter antigravity | claude-code | codex | all | none

# 可选：一次性将通用 Agent Skill 安装到全局（默认覆盖 Antigravity / Claude Code / Codex 等全部客户端）
batonflow init --global-skill
# 或仅安装到单个客户端：batonflow init --global-skill antigravity | claude-code | codex
```

`batonflow init` 会安全完成以下操作：
- 生成 `batonflow.config.json`（已有文件默认跳过，不覆盖）
- 生成 `.batonflow/WORKFLOW.md`（标准化 Planner 工作流规范）
- 生成 `PLAN.md`（任务板与断点恢复日志模板）
- 安装**全客户端通用 Agent Skill**：
  - `.agents/skills/batonflow/SKILL.md`（Antigravity / Codex / Gemini CLI / Cursor / OpenCode 通用）与 `.agent/rules/batonflow.md`
  - `.claude/skills/batonflow/SKILL.md`（Claude Code 原生 Skill，支持 `/batonflow`）
- 以幂等锚点块（`<!-- batonflow:start --> ... <!-- batonflow:end -->`）追加到 `CLAUDE.md`，**100% 保留原有规则**，并按需写入 `.claude/settings.json` 权限白名单
- 自动将 `.batonflow/logs/` 和 `.batonflow/*.json` 追加到 `.gitignore`

> **初始化后怎么使用？** 直接在 **Antigravity、Claude Code、Codex 或 Cursor** 中打开项目并对话即可，例如说：*「请用 batonflow 按 `.batonflow/WORKFLOW.md` 把 XXX 拆解进 `PLAN.md` 并分批派发验收」*。平时普通提问不会触发 Skill。
>
> 完整端到端对话示例、通用 Skill 安装、限流交接与跨客户端续传演示，请参阅 **[examples/USAGE_GUIDE.zh-CN.md](examples/USAGE_GUIDE.zh-CN.md)**（[English Guide](examples/USAGE_GUIDE.md)）。

### 3. 零额度消耗体验内置 Mock 接力

```bash
# 模拟 Codex 触发 5 小时 429 限流 -> 自动接力给 Claude 执行成功（退出码 0）
batonflow --mock failover --tier high --task "实现 JWT 刷新中间件"

# 模拟全链路触发周限额 -> 退出码 3 + next_action=planner_takeover
batonflow --mock weekly-limit --tier high --task "执行数据库 Schema 迁移"

# 模拟 auto_wait 自动等待 1 秒后重试恢复 -> 退出码 0
batonflow --mock auto-wait --tier low --task "补充单元测试"
```

### 4. 演练检查配置（Dry Run）

```bash
cd /path/to/your-project
batonflow --dry-run --tier high --task "验证执行链路与模型路由"
```

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

## 配置说明（`batonflow.config.json`）

完整示例见 [`batonflow.config.example.json`](batonflow.config.example.json)。

### 核心字段

```json
{
  "executor_chain": ["codex", "claude", "gemini"],
  "tiers": {
    "high": {
      "codex": "gpt-6.2-astra",
      "claude": "claude-opus-5-5",
      "gemini": "gemini-4-neon"
    },
    "low": {
      "codex": "gpt-6.2-sol",
      "claude": "claude-sonnet-5-5",
      "gemini": "gemini-4-hydrogen"
    }
  },
  "default_effort": {
    "high": "high",
    "low": "medium"
  },
  "effort_map": {
    "gemini": {
      "max": "xhigh"
    }
  },
  "commands": {
    "codex": ["codex", "exec", "--sandbox", "workspace-write", "-m", "{{model}}", "-c", "model_reasoning_effort={{effort}}", "{{task}}"],
    "claude": ["claude", "-p", "--permission-mode", "acceptEdits", "--model", "{{model}}", "--effort", "{{effort}}", "{{task}}"],
    "gemini": ["agy", "--mode=auto", "-p", "{{task}}", "--model", "{{model}}", "--effort", "{{effort}}"]
  }
}
```

> **非交互模式权限预设（`safe` vs `yolo`）**：
> 由于 `batonflow` 以无头非交互方式调用 Executor（关闭 `stdin`），子进程无法停下来等你按 `y/n`。`batonflow` 内置了两套权限预设，支持一行命令随时切换：
>
> | Executor | `safe` 模式（默认 — 本地开发推荐） | 权限范围 | `yolo` 模式（仅限隔离容器/虚拟机） |
> | :--- | :--- | :--- | :--- |
> | **Codex CLI** | `--sandbox workspace-write` | 仅允许读写**当前工作区**，保护系统文件与 `.git` | `--yolo` |
> | **Claude Code** | `--permission-mode acceptEdits` | 自动允许工作区读写/改文件；如需顺便跑测试可追加 `--allowedTools "Read,Edit,Bash(npm test:*)"` | `--dangerously-skip-permissions` |
> | **Gemini 4 (`agy`)** | `--mode=auto` | 自动执行常规工作区编辑，同时拦截高危破坏操作 | `--dangerously-skip-permissions` |
>
> 一行命令自由切换（自动保留你自定义的模型、限额策略与其他第三方 Executor）：
> ```bash
> # 初始化时直接启用隔离容器全放开模式：
> batonflow init --permission-mode yolo
>
> # 对已有项目随时切换：
> batonflow mode yolo    # 警告：仅建议在 Docker 容器、临时虚拟机或隔离 CI 环境使用！
> batonflow mode safe    # 一键切回安全的工作区受限写入模式
> ```
>
> **双保险超时控制（`idle_timeout_seconds` + `timeout_seconds`）**：
> 两个定时器并行生效、谁先触发以谁为准：
> - **`idle_timeout_seconds`** *（默认 `600` 秒 = 10 分钟，设为 `0` 可关闭）*：**无输出空闲超时**。只要 Executor 的 `stdout`/`stderr` 有任何新输出就自动续期，正常长时间编码/推理任务不会被误杀；彻底卡死无输出超限时才会强杀进程组（`exit 1`，`reason=idle_timeout`）。*提示：如果项目存在超过 10 分钟全程零输出的静默构建/全量测试，可调大该值或设为 `"idle_timeout_seconds": 0` 关闭空闲检测。*
> - **`timeout_seconds`** *（默认 `1800` 秒 = 30 分钟）*：**单次任务总时长硬上限**，防止死循环不断打印日志导致空闲计时器无限续期（`exit 1`，`reason=timeout`）。
>
> **思维/推理强度控制（`--effort`）**：原生支持 `low` / `medium` / `high` / `xhigh` / `max` 5 档。不传 `--effort` 时自动采用 `default_effort[tier]`（默认 `high` 档用 `high`，`low` 档用 `medium`）；`effort_map` 可在接力时自动把目标 CLI 不支持的档位做平滑降级（例如把 `max` 自动映射为 `agy`/Gemini 4 支持的 `xhigh`，防止接力报错）。
>
> **命令模板双格式安全兼容**：推荐使用**参数数组格式**（`shell: false` 直接传递参数，任务中包含多行代码块、引号、反引号、`$VAR` 也不会产生转义错误）；同时也兼容单行**字符串模板**（如 `"codex exec -m {{model}} -c model_reasoning_effort={{effort}} \"{{task}}\""`），内部会自动安全分词或 POSIX 转义。

### 为执行者启用 ACP

CLI 仍是默认调用方式。要为某个执行者启用 [Agent Client Protocol v1](https://agentclientprotocol.com/protocol/v1/overview)，请在 `batonflow.config.json` 的 `acp_commands` 中添加该执行者的 stdio 启动命令。默认配置以 `gemini` 作为 Antigravity 的执行者 ID。登录支持 `agy acp` 的 Antigravity CLI 后，即可使用以下配置。参见 [Antigravity ACP 配置说明](https://antigravity.google/docs/cli/acp/)。

```json
{
  "acp_commands": {
    "gemini": ["agy", "acp"]
  }
}
```

将这个字段合并到现有配置。删除相应条目即可切回该执行者的 CLI 命令。同一条 `executor_chain` 可以混用 CLI 和 ACP。运行 `batonflow --dry-run --executor gemini --tier high --task "检查 ACP 路由"`，输出中的 `transport=acp` 表示该执行者将通过 ACP 调用。

ACP 启动命令使用参数数组，任务则在新建的 ACP 会话中发送。对于支持相应启动参数的执行者，参数中可以使用 `{{model}}` 和 `{{effort}}`。会话公布的选项与配置匹配时，batonflow 也会在会话中设置模型和推理强度。

ACP 沿用现有的超时和日志机制。执行者报告限流错误时，可以切换到接力链中的下一个执行者。派发任务前请先登录执行者，并在执行者中配置无人值守所需的权限。batonflow 会取消交互式 ACP 权限请求，`batonflow mode` 只调整 CLI 权限预设。

### 5 小时限额 vs 周限额：三模式耗尽策略配置

`batonflow` 会优先匹配 `weekly_limit_patterns`（周/月/余额硬配额），再匹配 `rate_limit_patterns`（5 小时滚动窗口/429/速率限制）。全链路耗尽时，按 `exhaustion_policy` 执行：

```json
"exhaustion_policy": {
  "short_limit": "manual_pause",
  "weekly_limit": "planner_takeover",
  "auto_wait": {
    "poll_interval_seconds": 900,
    "max_wait_seconds": 21600,
    "buffer_seconds": 30,
    "on_timeout": "manual_pause"
  }
}
```

`short_limit`（5 小时限额）和 `weekly_limit`（周限额）均支持以下 **3 个配置项**：

| 配置值 | 行为说明 | 适用场景 |
| :--- | :--- | :--- |
| **`"planner_takeover"`** | 输出 `next_action=planner_takeover`，通知当前 Planner 直接用原生能力接管剩余 `PLAN.md` 任务。 | **周限额默认推荐**（外部额度多日后才恢复，直接接管不中断交付） |
| **`"manual_pause"`** | 输出 `next_action=manual_pause` 与 `reset_hint`，Planner 清理半成品脏 diff、标记 `[!]` 并暂停，等额度恢复后由你手动恢复。 | **5 小时限额默认推荐**；也适合希望保护 Planner 自身额度的用户配给周限额 |
| **`"auto_wait"`** | 调度器自动从报错文本解析恢复时间（解析不到则按 `poll_interval_seconds` 轮询），在 `max_wait_seconds` 预算内自动休眠等待并重新执行；超时后按 `on_timeout` 兜底。 | 无人值守/过夜任务，希望 5 小时窗口一恢复就自动继续 |

### 命令、参数与退出码

| 命令 / 参数 | 说明 |
| :--- | :--- |
| `init [目录] [--adapter ...] [--permission-mode safe\|yolo] [--force]` | 初始化配置、工作流、任务板、通用 Skill（`.agents/skills/` 与 `.claude/skills/`）与适配器到指定目录（默认当前目录） |
| `init --global-skill [目标] [--force]` | 一次性将通用 Skill 安装到全局（`all` / `antigravity` / `claude-code` / `codex`），不生成项目文件 |
| `mode <safe\|yolo> [--config <路径>]` | 一键切换 `batonflow.config.json` 中内置 Executor 的权限模式（`safe` 安全工作区写入 / `yolo` 隔离容器全放开） |
| `archive [名称] [--force] [--plan <路径>]` | 将已完成的 `PLAN.md` 归档至 `.batonflow/archive/YYYY-MM-DD-<名称>.md`，并重置为干净的 `IDLE` 空白计划（自动保留技术栈与测试命令，清空旧任务与旧需求专属约束） |
| `upgrade [目录] [--adapter ...] [--global-skill [目标]]` | 升级 `batonflow` 后一键安全刷新项目的 `.batonflow/WORKFLOW.md`、`SKILL.md`、规则与 `CLAUDE.md` 锚点块，**绝不覆盖** `batonflow.config.json`、`PLAN.md` 与 `.claude/settings.json` |
| `--tier <high\|low>` | 指定能力档位（派发任务时必填） |
| `--effort <强度>` | 指定推理/思维强度：`low \| medium \| high \| xhigh \| max`（可选，默认读取 `default_effort[tier]`） |
| `--task "<任务描述>"` | 内联任务文本 |
| `--task-file <路径\|->` | 从文件或标准输入（`-`）读取长任务 Prompt |
| `--executor <名称>` | 强制指定单个 Executor（不走链路接力） |
| `--config <路径>` | 指定自定义配置文件路径 |
| `--dry-run` | 仅打印解析后的链路、模型与命令，不实际执行 |
| `--mock [场景]` | 内置零消耗模拟（`failover`、`success`、`short-limit`、`weekly-limit`、`error`、`auto-wait`） |
| `--status` | 查看当前冷却状态（`.batonflow/state.json`）与策略配置 |
| `--reset-state` | 清空已记录的冷却期状态 |
| `--ignore-cooldown` | 本次执行忽略冷却期限制 |
| `--no-prefix` | 本次执行不附加 `executor_prompt_prefix` |

| 退出码 | 含义 |
| :---: | :--- |
| **`0`** | Executor 执行成功 |
| **`1`** | 普通执行失败（代码/编译报错、超时、配置错误或递归调用拦截）——**不触发盲目接力** |
| **`2`** | 全链路不可用/耗尽，且至少包含一个**短周期 / 5 小时限额** |
| **`3`** | 全链路所有可用 Executor 均命中**周限额 / 硬配额耗尽** |

退出码为 `2` 或 `3` 时，`stderr` 末尾会输出标准化的结构指令，供任意 Planner 精确解析：

```text
[batonflow] RESULT exit=3 limit_type=weekly_limit next_action=planner_takeover reset_hint="resets on Monday" executors=codex:weekly_limit,claude:weekly_limit,gemini:weekly_limit
```

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

## 与现有 `AGENTS.md` / `CLAUDE.md` 安全共存

当 Planner 在同一仓库内调用 `claude` 或 `codex` 作为 Executor 时，子进程会自动读取仓库内的 `AGENTS.md` / `CLAUDE.md`。`batonflow` 通过三层机制彻底避免覆盖与角色串台：

1. **无损初始化**：`batonflow init` 永不覆盖已有 `CLAUDE.md`，仅在末尾追加/更新 `<!-- batonflow:start --> ... <!-- batonflow:end -->` 轻量指引块。
2. **Executor 身份前缀**：默认自动向子任务附加 `[BATONFLOW_EXECUTOR_MODE]` 声明，指示 Executor 遵守仓库原有编码规范、直接修改代码，禁止修改 `PLAN.md`。
3. **硬防递归锁**：子进程自动注入 `BATONFLOW_ROLE=executor` 与 `BATONFLOW_DEPTH=1`，任何嵌套调用 `batonflow` 都会被立即拦截报错。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

## 常见接力场景

1. **Antigravity 做 Planner → Codex / Claude / Gemini 接力执行**
   - Antigravity 维护 `PLAN.md`，复杂核心模块用 `--tier high`，样板与单测打包用 `--tier low`，每次完成自动跑 `git diff` + 测试并 `git commit`。
2. **Claude Code 做 Planner → Codex / Gemini 接力执行**
   - 执行 `batonflow init --adapter claude-code` 初始化，Claude Code 专注架构把控与代码审查，重体力编码交由 Codex 与 Gemini 接力完成。
3. **5 小时限额等待 vs 周限额自动降级接管**
   - 仅触发 5 小时限额（退出码 `2`）：按配置默认暂停并在 `PLAN.md` 记录恢复提示（或设为 `auto_wait` 到点自动继续）。
   - 全部触发周限额（退出码 `3`）：默认下发 `next_action=planner_takeover`，Planner 无缝接手剩余任务直至交付。
4. **跨客户端断点续传**
   - 早上用 Antigravity 推进到 `T3` 并提交了 checkpoint，下午换 Claude Code 打开同一仓库，读取 `.batonflow/WORKFLOW.md` 与 `PLAN.md` 即可从 `T4` 无损续传。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

## 扩展接入新的 AI CLI

接入任意新工具（如 Aider、OpenCode、Qwen Code 或自研 CLI）**无需修改一行源码**，只需在 `batonflow.config.json` 中增加配置：

```json
{
  "executor_chain": ["codex", "opencode", "claude"],
  "tiers": {
    "high": { "opencode": "openai/gpt-5.3" },
    "low":  { "opencode": "openai/gpt-5-mini" }
  },
  "commands": {
    "opencode": ["opencode", "run", "--model", "{{model}}", "{{task}}"]
  }
}
```

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

## 测试与发版流程

```bash
# 运行包含 19 个核心场景的零 API 消耗自动化测试
npm test

# 预览 npm 打包清单
npm pack --dry-run
```

维护者通过 **npm Trusted Publishing（OIDC，无需配置长期 `NPM_TOKEN`）** + 受保护的 `npm-release` GitHub Environment（`.github/workflows/publish.yml`）自动发布新版本：
1. **首次发版初始化（`v0.1.0`）**：在本地运行一次 `npm login && npm publish --access public`，然后在 `npmjs.com/package/batonflow/access` → **Trusted Publisher** 中绑定 GitHub Actions（`wenzhang1` / `batonflow` / `publish.yml` / `npm-release`）。
2. **后续全部发版**：通过 PR 更新 `package.json` 版本号并合入 `main` → 推送对应 Tag（如 `git tag v0.1.1 && git push origin v0.1.1`）→ 在 **Actions → Publish to npm** 中点击批准 `npm-release` 人工门禁，自动通过 OIDC 附带 `--provenance` 发布到 npm。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

## 开源协议

[MIT](LICENSE)

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

[contributors-shield]: https://img.shields.io/github/contributors/wenzhang1/batonflow.svg?style=for-the-badge
[contributors-url]: https://github.com/wenzhang1/batonflow/graphs/contributors
[forks-shield]: https://img.shields.io/github/forks/wenzhang1/batonflow.svg?style=for-the-badge
[forks-url]: https://github.com/wenzhang1/batonflow/forks
[stars-shield]: https://img.shields.io/github/stars/wenzhang1/batonflow.svg?style=for-the-badge
[stars-url]: https://github.com/wenzhang1/batonflow/stargazers
[issues-shield]: https://img.shields.io/github/issues/wenzhang1/batonflow.svg?style=for-the-badge
[issues-url]: https://github.com/wenzhang1/batonflow/issues
[license-shield]: https://img.shields.io/github/license/wenzhang1/batonflow.svg?style=for-the-badge
