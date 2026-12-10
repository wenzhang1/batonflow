<a id="readme-top"></a>

# batonflow

在多个 AI 编码 CLI 之间接力执行任务，遇到限流时自动切换，并从 Git 检查点继续工作。

[![npm 版本][npm-badge]][npm-package]
[![CI 状态][ci-badge]][ci-workflow]
[![MIT 许可证][license-badge]](LICENSE)

[体验演示](#体验模拟接力) · [使用指南](examples/USAGE_GUIDE.zh-CN.md) · [报告问题][bug-report] · [提出功能建议][feature-request] · [English](README.md)

<details>
<summary>目录</summary>

- [项目介绍](#项目介绍)
- [快速开始](#快速开始)
- [使用方法](#使用方法)
- [配置](#配置)
- [CLI 参考](#cli-参考)
- [参与贡献](#参与贡献)
- [许可证](#许可证)
- [致谢](#致谢)

</details>

## 项目介绍

`batonflow` 是一个基于 Node.js 的本地命令行工具，无需任何第三方运行时依赖。**规划者（Planner）** 在 `PLAN.md` 中拆分工作，将任务派发给 **执行者（Executor）**，例如 Codex CLI、Claude Code、Antigravity（`agy`）或自定义命令。

- **按任务复杂度派发。** 规划者可以单独派发复杂任务，也可以把相关的常规任务合并派发。每次派发都可以选择 `high` 或 `low` 模型档位，并设置推理强度。
- **限流时自动切换执行者。** 执行者触发短期限流或硬配额上限后，batonflow 会记录其冷却时间，并按配置顺序尝试下一个执行者。
- **更换规划者后继续工作。** 规划者审查代码改动、运行验证命令，并通过 `PLAN.md` 和 Git 提交记录进度。其他规划者可以读取这些检查点并继续下一项任务。

## 快速开始

### 环境要求

- macOS 或 Linux，安装 Node.js 18 或更高版本及 npm。
- 规划工作流和提交检查点需要 Git。
- 实际执行任务时，至少需要安装并登录一个 AI CLI。模拟演示只需 Node.js 和 npm。

### 体验模拟接力

在临时目录中运行以下命令。演示会先模拟 Codex 触发限流，再将同一任务交给模拟的 Claude 执行者。整个过程不会调用 AI API，模拟状态和日志会写入 `.batonflow/`。

```bash
npx --yes batonflow --mock failover --tier high --task "为解析器添加测试"
```

### 安装与初始化

```bash
npm install -g batonflow
cd /path/to/your-project
batonflow init
```

如需从源码安装，请克隆[项目仓库][repository]，然后在仓库目录中运行 `npm link`。

初始化会创建以下项目文件，并将运行日志和状态文件的忽略规则写入 `.gitignore`。

| 文件 | 用途 |
| --- | --- |
| `batonflow.config.json` | 执行者顺序、模型、命令和故障转移策略 |
| `.batonflow/WORKFLOW.md` | 规划者派发任务、验证和恢复工作时遵循的流程 |
| `PLAN.md` | 任务清单、验证命令和交接记录 |

初始化默认还会安装项目级 Skill 和适配器。只使用 Claude Code 时，可运行 `batonflow init --adapter claude-code`。只使用终端命令时，可运行 `batonflow init --adapter none`。如需为当前用户全局安装 Skill，请运行 `batonflow init --global-skill`，再分别初始化各个项目。具体路径见[通用 Skill 安装说明](examples/USAGE_GUIDE.zh-CN.md#选择通用-batonflow-skill-的安装方式)。

编辑 `batonflow.config.json`，将已安装的 CLI 按优先级放入 `executor_chain`。确认每个执行者都有对应的命令，并在 `high` 和 `low` 两个档位填入你的账户可用的模型。示例配置中的 `gemini` 条目使用 `agy` 作为可执行命令。

## 使用方法

### 通过规划者派发任务

在能加载 [batonflow Skill](skills/batonflow/SKILL.md) 的客户端中打开已初始化的项目，然后让它规划并派发任务。

> 请用 batonflow 规划并派发「为解析器添加测试」这项任务。执行前先给我看计划。

规划者会读取 `.batonflow/WORKFLOW.md`，整理 `PLAN.md` 并派发任务。切换客户端后，在同一个仓库中让新客户端根据 `PLAN.md` 和最近的 Git 检查点继续执行即可。

batonflow 会为执行者添加角色提示，并阻止执行者再次调用 batonflow 派发任务。Claude Code 适配器会在现有 `CLAUDE.md` 中添加带标记的区块，以保留项目原有说明。任务分批和恢复流程见[规划工作流](templates/WORKFLOW.md)。

### 从终端派发任务

先预览实际会运行的命令，再直接派发任务，或从文件读取较长的任务说明。

```bash
batonflow --dry-run --tier low --task "为解析器添加测试"
batonflow --tier low --task "为解析器添加测试"
batonflow --tier high --effort xhigh --task-file ./task.md
```

预演模式只显示路由和命令，不会启动执行者。直接派发会运行指定任务。审查改动、更新计划和提交代码由规划工作流负责。

### 自动接力流程

```mermaid
flowchart TD
    P["规划者或终端派发任务"] --> E["运行配置中的下一个执行者"]
    E -->|"成功"| S["返回退出码 0"]
    E -->|"错误或超时"| F["返回退出码 1 并提供日志路径"]
    E -->|"限流、配额耗尽或命令缺失"| C{"还有可用的执行者吗？"}
    C -->|"有"| E
    C -->|"无"| A["应用耗尽策略"]
    A -->|"等待结束后重试"| E
    A -->|"暂停或由规划者接手"| X["返回退出码 2 或 3，并提供 next_action"]
    S --> V["规划者审查改动、运行检查并提交"]
```

使用 `batonflow --status` 查看冷却状态和最近一次运行结果。执行日志默认保存在 `.batonflow/logs/`。更多接力与恢复示例见[使用指南](examples/USAGE_GUIDE.zh-CN.md)。

## 配置

可以从[完整配置示例](batonflow.config.example.json)开始。

| 配置项 | 用途 |
| --- | --- |
| `executor_chain` | 尝试执行者的顺序 |
| `tiers` | 各执行者在不同能力档位使用的模型 |
| `commands` | 各执行者的命令模板。参数数组支持 `{{model}}`、`{{effort}}` 和 `{{task}}` |
| `default_effort`、`effort_map` | 各档位的默认推理强度，以及各执行者的强度映射 |
| `rate_limit_patterns`、`weekly_limit_patterns` | 用于识别短期限流和硬配额耗尽的错误输出匹配规则 |
| `exhaustion_policy`、`cooldown_seconds` | 执行链耗尽后的处理方式，以及跳过受限执行者的时长 |
| `timeout_seconds`、`idle_timeout_seconds` | 最长运行时间（默认 30 分钟）和最长无输出时间（默认 10 分钟）。将空闲超时设为 `0` 可关闭该检查 |
| `log_dir`、`state_file` | 执行日志和冷却状态的保存路径 |

执行者以非交互方式运行。`batonflow mode safe` 为内置执行命令应用默认权限预设。只有在隔离环境中且确实需要跳过执行者权限检查时，才使用 `batonflow mode yolo`。

### 耗尽策略

可以分别为 `short_limit`（例如 HTTP 429 或滚动用量限制）和 `weekly_limit`（例如每周、每月或账单配额）设置处理策略。

| 策略 | 行为 |
| --- | --- |
| `manual_pause` | 在有恢复时间提示时将其输出，供规划者暂停任务。适用于短期限流的默认策略。 |
| `planner_takeover` | 提示规划者直接接手剩余工作。适用于硬配额耗尽的默认策略。 |
| `auto_wait` | 等到检测到的恢复时间，或按配置的轮询间隔等待，然后重试。达到最长等待时间后，采用 `exhaustion_policy.auto_wait.on_timeout` 指定的策略。 |

### 添加执行者

将执行者加入 `executor_chain`，为两个模型档位添加对应条目，并定义命令模板。以下示例使用项目内的可执行脚本，将模型和任务作为参数传入。

```json
{
  "executor_chain": ["codex", "local"],
  "tiers": {
    "high": { "local": "large" },
    "low": { "local": "small" }
  },
  "commands": {
    "local": ["./scripts/run-local-executor", "{{model}}", "{{task}}"]
  }
}
```

将这些条目合并到现有配置，保留 Codex 的模型和命令条目。分别用两个档位运行 `--dry-run`，查看新命令的解析结果。

## CLI 参考

| 命令或参数 | 用途 |
| --- | --- |
| `init [dir]` | 初始化项目。`--adapter` 选择客户端配置，`--permission-mode` 选择执行权限预设，`--force` 覆盖已有初始化文件。 |
| `init --global-skill [target]` | 为 `all`、`antigravity`、`claude-code` 或 `codex` 安装全局 Skill。 |
| `upgrade [dir]` | 更新由 batonflow 管理的工作流和适配器文件，并保留设置和任务清单。使用 `upgrade --global-skill [target]` 更新全局 Skill。 |
| `archive [name]` | 将已完成的计划移至 `.batonflow/archive/` 并生成新的 `PLAN.md`。支持 `--plan` 和 `--force`。 |
| `mode <safe\|yolo>` | 切换内置执行命令的权限预设。 |
| `--tier <high\|low>` | 选择派发任务所需的模型档位。 |
| `--effort <level>` | 将档位的默认推理强度改为 `low`、`medium`、`high`、`xhigh` 或 `max`。 |
| `--task <text>`、`--task-file <path\|->` | 直接提供任务提示词，从文件读取，或用 `-` 从标准输入读取。 |
| `--executor <name>` | 只运行指定的执行者，并关闭链式故障转移。 |
| `--config <path>` | 使用指定的配置文件。 |
| `--dry-run`、`--mock [scenario]` | 预览路由，或运行模拟场景。使用 `batonflow --help` 查看场景列表。 |
| `--status`、`--reset-state`、`--ignore-cooldown` | 查看、清除或忽略已保存的冷却状态。 |
| `--no-prefix` | 本次派发时省略配置中的执行者角色提示。 |

| 退出码 | 含义 |
| --- | --- |
| `0` | 执行者成功完成任务。 |
| `1` | CLI 因错误停止，例如配置无效、执行者普通报错或超时。 |
| `2` | 执行链耗尽，且至少有一个执行者触发短期限流，或配置中的可执行命令全部缺失。 |
| `3` | 执行链因硬配额限制耗尽，且没有触发短期限流。 |

执行链耗尽后，可在标准错误输出中查看带有 `limit_type` 和 `next_action` 的 `[batonflow] RESULT` 记录。

## 参与贡献

可使用 GitHub Issue 模板[报告问题][bug-report]、[提出功能建议][feature-request]，或[建议新增执行者或适配器][adapter-request]。提交 Pull Request 时，请说明改动内容并附上相关验证结果。

```bash
npm test
npm pack --dry-run
```

测试套件使用模拟执行者验证 CLI。项目通过 npm Trusted Publishing 发布。[发布工作流](.github/workflows/publish.yml)会核对发布标签与 `package.json` 中的版本，运行测试并检查打包内容，然后发布。

## 许可证

batonflow 使用 [MIT 许可证](LICENSE)。

## 致谢

本 README 的结构参考了 [Best README Template](https://github.com/othneildrew/Best-README-Template)。

[返回顶部](#readme-top)

[npm-badge]: https://img.shields.io/npm/v/batonflow
[npm-package]: https://www.npmjs.com/package/batonflow
[ci-badge]: https://github.com/wenzhang1/batonflow/actions/workflows/ci.yml/badge.svg
[ci-workflow]: https://github.com/wenzhang1/batonflow/actions/workflows/ci.yml
[license-badge]: https://img.shields.io/github/license/wenzhang1/batonflow
[repository]: https://github.com/wenzhang1/batonflow
[bug-report]: https://github.com/wenzhang1/batonflow/issues/new?template=bug_report.yml
[feature-request]: https://github.com/wenzhang1/batonflow/issues/new?template=feature_request.yml
[adapter-request]: https://github.com/wenzhang1/batonflow/issues/new?template=cli_adapter_request.yml
