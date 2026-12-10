<a id="readme-top"></a>

# batonflow

Run coding tasks across AI CLIs with automatic failover and resume work from Git checkpoints.

[![npm version][npm-badge]][npm-package]
[![CI status][ci-badge]][ci-workflow]
[![MIT license][license-badge]](LICENSE)

[Try the demo](#try-the-mock-relay) · [Usage guide](examples/USAGE_GUIDE.md) · [Report a bug][bug-report] · [Request a feature][feature-request] · [简体中文](README.zh-CN.md)

<details>
<summary>Table of contents</summary>

- [About the project](#about-the-project)
- [Getting started](#getting-started)
- [Usage](#usage)
- [Configuration](#configuration)
- [CLI reference](#cli-reference)
- [Contributing](#contributing)
- [License](#license)
- [Acknowledgments](#acknowledgments)

</details>

## About the project

`batonflow` is a local Node.js CLI with zero runtime dependencies. A **Planner** breaks down work in `PLAN.md` and dispatches each task to an **Executor** such as Codex CLI, Claude Code, Antigravity (`agy`), or a custom command.

- **Route by task complexity.** The Planner can dispatch complex tasks individually and group related routine tasks. Choose a `high` or `low` model tier and set reasoning effort per task.
- **Switch executors on rate limits.** When an executor hits a short-term limit or a hard quota, batonflow records its cooldown and tries the next executor in your configured order.
- **Resume with another Planner.** The Planner reviews the diff, runs your verification commands, and records progress in `PLAN.md` and Git commits. Another Planner can read those checkpoints and pick up the next task.

## Getting started

### Prerequisites

- Node.js 18 or later and npm on macOS or Linux.
- Git for the Planner workflow and its checkpoints.
- At least one installed and authenticated AI CLI for live runs. The mock demo works with Node.js and npm alone.

### Try the mock relay

Run this in a scratch directory. The demo first simulates a Codex rate limit, then hands the same task to a mock Claude executor. It makes no AI API calls and writes mock state and logs under `.batonflow/`.

```bash
npx --yes batonflow --mock failover --tier high --task "Add parser tests"
```

### Install and initialize

```bash
npm install -g batonflow
cd /path/to/your-project
batonflow init
```

To install from source, clone [the repository][repository] and run `npm link` from the checkout.

Initialization creates these project files and adds runtime logs and state to `.gitignore`.

| File | Purpose |
| --- | --- |
| `batonflow.config.json` | Executor order, models, commands, and failover policies |
| `.batonflow/WORKFLOW.md` | Planner instructions for dispatch, verification, and recovery |
| `PLAN.md` | Tasks, verification commands, and handoff notes |

By default, initialization also installs the project skills and adapters. Use `batonflow init --adapter claude-code` for Claude Code only, or `batonflow init --adapter none` for CLI-only setup. To install the skill for your user account, run `batonflow init --global-skill` and initialize each project separately. See the [skill installation paths](examples/USAGE_GUIDE.md#choose-how-your-ai-clients-load-the-universal-batonflow-skill).

Edit `batonflow.config.json` to put your installed CLIs in `executor_chain` in priority order. Confirm that each executor has a command and a model your account can use in both `high` and `low` tiers. The example config uses `agy` as the executable for the `gemini` entry.

## Usage

### Work with a Planner

Open the initialized project in a client that loads the [batonflow skill](skills/batonflow/SKILL.md) and ask it to plan and dispatch a task.

> Use batonflow to plan and dispatch "Add parser tests". Show me the plan before running it.

The Planner reads `.batonflow/WORKFLOW.md`, prepares `PLAN.md`, and dispatches work. To resume in a different client, open the same repository and ask it to continue with batonflow using `PLAN.md` and the latest Git checkpoint.

batonflow gives executors a role prompt and blocks nested dispatch. The Claude Code adapter adds a marked block to an existing `CLAUDE.md` so the project's instructions stay in place. See the [Planner workflow](templates/WORKFLOW.md) for batching and recovery details.

### Dispatch from the terminal

Preview the resolved commands, then run a task or pass a longer prompt from a file.

```bash
batonflow --dry-run --tier low --task "Add parser tests"
batonflow --tier low --task "Add parser tests"
batonflow --tier high --effort xhigh --task-file ./task.md
```

A dry run shows routing without starting any executors. A direct dispatch runs the requested executor task. The Planner workflow manages reviews, plan updates, and commits.

### How failover works

```mermaid
flowchart TD
    P["Planner or terminal dispatch"] --> E["Run the next configured executor"]
    E -->|"Success"| S["Return exit 0"]
    E -->|"Error or timeout"| F["Return exit 1 and report the log"]
    E -->|"Rate limit, quota, or missing CLI"| C{"Another executor available?"}
    C -->|"Yes"| E
    C -->|"No"| A["Apply exhaustion policy"]
    A -->|"Retry when the wait ends"| E
    A -->|"Pause or Planner takeover"| X["Return exit 2 or 3 with next_action"]
    S --> V["Planner reviews the diff, runs checks, and commits"]
```

Use `batonflow --status` to inspect cooldowns and the last result. Executor logs go to `.batonflow/logs/` by default. For more relay and recovery examples, see the [usage guide](examples/USAGE_GUIDE.md).

## Configuration

Start with the [full example configuration](batonflow.config.example.json).

| Setting | What it controls |
| --- | --- |
| `executor_chain` | Order in which batonflow tries executors |
| `tiers` | Per-executor model for each capability tier |
| `commands` | Command templates for each executor. Argument arrays support `{{model}}`, `{{effort}}`, and `{{task}}` |
| `default_effort`, `effort_map` | Default reasoning effort per tier and remapping for each executor |
| `rate_limit_patterns`, `weekly_limit_patterns` | Error-output patterns used to classify short-term limits and hard quotas |
| `exhaustion_policy`, `cooldown_seconds` | What happens when every executor is exhausted and how long to skip rate-limited executors |
| `timeout_seconds`, `idle_timeout_seconds` | Maximum runtime (default 30 minutes) and time without output (default 10 minutes). Set the idle timeout to `0` to disable it |
| `log_dir`, `state_file` | Paths for executor logs and saved cooldowns |

Executors run non-interactively. `batonflow mode safe` applies the default permission presets for the built-in executor commands. Use `batonflow mode yolo` only in an isolated environment where you intend to bypass executor permission checks.

### Exhaustion policies

Set a policy independently for `short_limit` (such as HTTP 429 or rolling usage limits) and `weekly_limit` (such as weekly, monthly, or billing quotas).

| Policy | Behavior |
| --- | --- |
| `manual_pause` | Reports the reset hint when available so the Planner can pause. Default for short-term limits. |
| `planner_takeover` | Tells the Planner to continue the work directly. Default for hard quotas. |
| `auto_wait` | Waits for a detected reset or the configured polling interval, then retries. When the wait budget runs out, it uses `exhaustion_policy.auto_wait.on_timeout`. |

### Add an executor

Add your executor to `executor_chain`, add entries to both model tiers, and define its command template. This example uses an executable wrapper in the project that accepts a model and task as arguments.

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

Merge these entries into your existing configuration and keep the Codex model and command entries. Run `--dry-run` with each tier to check how the new command resolves.

## CLI reference

| Command or flag | Purpose |
| --- | --- |
| `init [dir]` | Set up a project. Use `--adapter` to select the client setup, `--permission-mode` to choose the executor preset, or `--force` to overwrite existing scaffold files. |
| `init --global-skill [target]` | Install the skill for `all`, `antigravity`, `claude-code`, or `codex`. |
| `upgrade [dir]` | Refresh managed workflow and adapter files while preserving settings and the task board. Use `upgrade --global-skill [target]` to refresh global skills. |
| `archive [name]` | Move a completed plan to `.batonflow/archive/` and open a fresh `PLAN.md`. Supports `--plan` and `--force`. |
| `mode <safe\|yolo>` | Switch the permission preset for built-in executor commands. |
| `--tier <high\|low>` | Select the required model tier for a dispatch. |
| `--effort <level>` | Override the tier default with `low`, `medium`, `high`, `xhigh`, or `max`. |
| `--task <text>`, `--task-file <path\|->` | Supply a prompt inline, from a file, or from stdin with `-`. |
| `--executor <name>` | Run a single executor and disable chain failover. |
| `--config <path>` | Use a different configuration file. |
| `--dry-run`, `--mock [scenario]` | Preview routing or run a mock scenario. Run `batonflow --help` for the scenario list. |
| `--status`, `--reset-state`, `--ignore-cooldown` | Inspect, clear, or bypass saved cooldowns. |
| `--no-prefix` | Omit the configured executor role prompt for a dispatch. |

| Exit code | Meaning |
| --- | --- |
| `0` | An executor completed successfully. |
| `1` | The CLI stopped on an error, such as an invalid config, an ordinary executor failure, or a timeout. |
| `2` | The chain ran out of executors after at least one short-term limit, or every configured executable was missing. |
| `3` | The chain ran out of executors after a hard quota limit with no short-term limit. |

After exhaustion, look for a `[batonflow] RESULT` line on stderr with `limit_type` and `next_action`.

## Contributing

Use the GitHub issue templates to [report a bug][bug-report], [request a feature][feature-request], or [suggest an executor or adapter][adapter-request]. For a pull request, explain what changed and include the relevant verification results.

```bash
npm test
npm pack --dry-run
```

The test suite exercises the CLI with mock executors. Releases use npm Trusted Publishing. The [publish workflow](.github/workflows/publish.yml) checks that the release tag matches `package.json`, runs tests, and verifies package contents before publishing.

## License

batonflow is available under the [MIT License](LICENSE).

## Acknowledgments

README structure adapted from [Best README Template](https://github.com/othneildrew/Best-README-Template).

[Back to top](#readme-top)

[npm-badge]: https://img.shields.io/npm/v/batonflow
[npm-package]: https://www.npmjs.com/package/batonflow
[ci-badge]: https://github.com/wenzhang1/batonflow/actions/workflows/ci.yml/badge.svg
[ci-workflow]: https://github.com/wenzhang1/batonflow/actions/workflows/ci.yml
[license-badge]: https://img.shields.io/github/license/wenzhang1/batonflow
[repository]: https://github.com/wenzhang1/batonflow
[bug-report]: https://github.com/wenzhang1/batonflow/issues/new?template=bug_report.yml
[feature-request]: https://github.com/wenzhang1/batonflow/issues/new?template=feature_request.yml
[adapter-request]: https://github.com/wenzhang1/batonflow/issues/new?template=cli_adapter_request.yml
