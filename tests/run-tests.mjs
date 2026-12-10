#!/usr/bin/env node
/**
 * Zero-dependency automated test suite for batonflow.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const BIN_PATH = path.join(PROJECT_ROOT, 'bin', 'batonflow');
const MOCK_EXECUTOR = path.join(__dirname, 'mock-executor.mjs');
const MOCK_ACP_AGENT = path.join(__dirname, 'mock-acp-agent.mjs');

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'batonflow-tests-'));

function createTestWorkspace(name, configOverrides = {}) {
  const dir = path.join(tmpBase, name);
  fs.mkdirSync(dir, { recursive: true });

  const baseConfig = {
    executor_chain: ['codex', 'claude', 'gemini'],
    tiers: {
      high: {
        codex: 'codex-high-model',
        claude: 'claude-high-model',
        gemini: 'gemini-high-model',
      },
      low: {
        codex: 'codex-low-model',
        claude: 'claude-low-model',
        gemini: 'gemini-low-model',
      },
    },
    commands: {
      codex: [process.execPath, MOCK_EXECUTOR, '--executor', 'codex', '--model', '{{model}}', '--effort', '{{effort}}', '--task', '{{task}}'],
      claude: [process.execPath, MOCK_EXECUTOR, '--executor', 'claude', '--model', '{{model}}', '--effort', '{{effort}}', '--task', '{{task}}'],
      gemini: [process.execPath, MOCK_EXECUTOR, '--executor', 'gemini', '--model', '{{model}}', '--effort', '{{effort}}', '--task', '{{task}}'],
    },
    exhaustion_policy: {
      short_limit: 'manual_pause',
      weekly_limit: 'planner_takeover',
      auto_wait: {
        poll_interval_seconds: 1,
        max_wait_seconds: 3,
        buffer_seconds: 0,
        on_timeout: 'manual_pause',
      },
    },
    cooldown_seconds: {
      short_limit: 60,
      weekly_limit: 3600,
    },
    timeout_seconds: 15,
    log_dir: '.batonflow/logs',
    state_file: '.batonflow/state.json',
    ...configOverrides,
  };

  const configPath = path.join(dir, 'batonflow.config.json');
  fs.writeFileSync(configPath, JSON.stringify(baseConfig, null, 2), 'utf8');
  return { dir, configPath };
}

function runBatonflow(args, { cwd, env = {} }) {
  return spawnSync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      BATONFLOW_ROLE: '',
      BATONFLOW_DEPTH: '0',
      BATONFLOW_MOCK_STATE_FILE: path.join(cwd, '.batonflow', 'mock-counter.json'),
      ...env,
    },
  });
}

function parseMockJson(stdout) {
  const line = stdout
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('{') && l.endsWith('}'));
  assert.ok(line, `Expected JSON line in stdout, got:\n${stdout}`);
  return JSON.parse(line);
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('1. Tier mapping routes high and low tiers to exact models', () => {
  const { dir } = createTestWorkspace('tier-mapping');

  const highRes = runBatonflow(['--tier', 'high', '--task', 'Build auth'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:ok' },
  });
  assert.equal(highRes.status, 0, highRes.stderr);
  const highPayload = parseMockJson(highRes.stdout);
  assert.equal(highPayload.executor, 'codex');
  assert.equal(highPayload.model, 'codex-high-model');
  assert.equal(highPayload.role, 'executor');
  assert.equal(highPayload.depth, '1');

  const lowRes = runBatonflow(['--tier', 'low', '--task', 'Add tests'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:ok' },
  });
  assert.equal(lowRes.status, 0, lowRes.stderr);
  const lowPayload = parseMockJson(lowRes.stdout);
  assert.equal(lowPayload.executor, 'codex');
  assert.equal(lowPayload.model, 'codex-low-model');
});

test('2. Automatic failover on 429 / 5-hour rate limit hands off to next executor', () => {
  const { dir } = createTestWorkspace('failover-short');
  const res = runBatonflow(['--tier', 'high', '--task', 'Implement caching'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:short_limit,claude:ok,gemini:ok' },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /HANDOFF codex \(short_limit/);
  const payload = parseMockJson(res.stdout);
  assert.equal(payload.executor, 'claude');
  assert.equal(payload.model, 'claude-high-model');
});

test('3. Mixed exhaustion (weekly + 5-hour short limit) returns exit 2 with manual_pause', () => {
  const { dir } = createTestWorkspace('mixed-exhaustion');
  const res = runBatonflow(['--tier', 'high', '--task', 'Refactor API'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:weekly_limit,claude:short_limit,gemini:weekly_limit' },
  });
  assert.equal(res.status, 2, res.stderr);
  assert.match(res.stderr, /RESULT exit=2 limit_type=short_limit next_action=manual_pause/);
  assert.match(res.stderr, /executors=codex:weekly_limit,claude:short_limit,gemini:weekly_limit/);
});

test('4. All weekly/hard quota exhausted returns exit 3 with default planner_takeover', () => {
  const { dir } = createTestWorkspace('weekly-exhaustion-default');
  const res = runBatonflow(['--tier', 'high', '--task', 'Migrate schema'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:weekly_limit,claude:quota_exceeded,gemini:weekly_limit' },
  });
  assert.equal(res.status, 3, res.stderr);
  assert.match(res.stderr, /RESULT exit=3 limit_type=weekly_limit next_action=planner_takeover/);
});

test('5. Configurable weekly_limit=manual_pause disables automatic planner takeover', () => {
  const { dir } = createTestWorkspace('weekly-manual-pause', {
    exhaustion_policy: {
      short_limit: 'manual_pause',
      weekly_limit: 'manual_pause',
      auto_wait: {
        poll_interval_seconds: 1,
        max_wait_seconds: 3,
        buffer_seconds: 0,
        on_timeout: 'manual_pause',
      },
    },
  });
  const res = runBatonflow(['--tier', 'low', '--task', 'Update docs'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:weekly_limit,claude:weekly_limit,gemini:weekly_limit' },
  });
  assert.equal(res.status, 3, res.stderr);
  assert.match(res.stderr, /RESULT exit=3 limit_type=weekly_limit next_action=manual_pause/);
});

test('6. Configurable short_limit=planner_takeover lets Planner take over immediately on 5h limit', () => {
  const { dir } = createTestWorkspace('short-planner-takeover', {
    exhaustion_policy: {
      short_limit: 'planner_takeover',
      weekly_limit: 'planner_takeover',
      auto_wait: {
        poll_interval_seconds: 1,
        max_wait_seconds: 3,
        buffer_seconds: 0,
        on_timeout: 'manual_pause',
      },
    },
  });
  const res = runBatonflow(['--tier', 'high', '--task', 'Fix race condition'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:short_limit,claude:short_limit,gemini:short_limit' },
  });
  assert.equal(res.status, 2, res.stderr);
  assert.match(res.stderr, /RESULT exit=2 limit_type=short_limit next_action=planner_takeover/);
});

test('7. Configurable short_limit=auto_wait waits and automatically resumes to exit 0', () => {
  const { dir } = createTestWorkspace('short-auto-wait-recover', {
    exhaustion_policy: {
      short_limit: 'auto_wait',
      weekly_limit: 'planner_takeover',
      auto_wait: {
        poll_interval_seconds: 1,
        max_wait_seconds: 5,
        buffer_seconds: 0,
        on_timeout: 'manual_pause',
      },
    },
  });
  const res = runBatonflow(['--tier', 'high', '--task', 'Auto resume task'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:short_limit_once,claude:short_limit_fast,gemini:short_limit_fast' },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /AUTO_WAIT limit_type=short_limit retry=1/);
  const payload = parseMockJson(res.stdout);
  assert.equal(payload.status, 'ok_after_wait');
  assert.equal(payload.executor, 'codex');
});

test('8. auto_wait timeout falls back to configured on_timeout action', () => {
  const { dir } = createTestWorkspace('short-auto-wait-timeout', {
    exhaustion_policy: {
      short_limit: 'auto_wait',
      weekly_limit: 'planner_takeover',
      auto_wait: {
        poll_interval_seconds: 1,
        max_wait_seconds: 1,
        buffer_seconds: 0,
        on_timeout: 'planner_takeover',
      },
    },
  });
  const res = runBatonflow(['--tier', 'low', '--task', 'Still exhausted'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:short_limit_fast,claude:short_limit_fast,gemini:short_limit_fast' },
  });
  assert.equal(res.status, 2, res.stderr);
  assert.match(res.stderr, /next_action=planner_takeover reason=auto_wait_timeout/);
});

test('9. Normal code error returns exit 1 immediately WITHOUT failing over', () => {
  const { dir } = createTestWorkspace('normal-error');
  const res = runBatonflow(['--tier', 'high', '--task', 'Broken build'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:error,claude:ok,gemini:ok' },
  });
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /RESULT exit=1 reason=normal_error executor=codex/);
  assert.doesNotMatch(res.stderr, /DISPATCH executor=claude/);
});

test('10. --executor forces a single executor without unintended chain failover', () => {
  const { dir } = createTestWorkspace('forced-executor');
  const res = runBatonflow(['--tier', 'high', '--executor', 'claude', '--task', 'Forced run'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:ok,claude:short_limit,gemini:ok' },
  });
  assert.equal(res.status, 2, res.stderr);
  assert.doesNotMatch(res.stderr, /DISPATCH executor=codex/);
  assert.doesNotMatch(res.stderr, /DISPATCH executor=gemini/);
  assert.match(res.stderr, /executors=claude:short_limit/);
});

test('11. Timeout enforcement terminates hung process group and returns exit 1', () => {
  const { dir } = createTestWorkspace('timeout-check', { timeout_seconds: 1 });
  const res = runBatonflow(['--tier', 'low', '--task', 'Hung job'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:hang,claude:ok' },
  });
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /TIMEOUT: executor "codex"/);
  assert.match(res.stderr, /RESULT exit=1 reason=timeout/);
});

test('12. Missing CLI binary (ENOENT) gracefully fails over to next executor', () => {
  const { dir } = createTestWorkspace('missing-cli', {
    commands: {
      codex: ['definitely-nonexistent-cli-binary-xyz', '--model', '{{model}}', '{{task}}'],
      claude: [process.execPath, MOCK_EXECUTOR, '--executor', 'claude', '--model', '{{model}}', '--task', '{{task}}'],
      gemini: [process.execPath, MOCK_EXECUTOR, '--executor', 'gemini', '--model', '{{model}}', '--task', '{{task}}'],
    },
  });
  const res = runBatonflow(['--tier', 'low', '--task', 'Skip missing CLI'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'claude:ok' },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /HANDOFF codex \(cli_not_found\) -> claude/);
  const payload = parseMockJson(res.stdout);
  assert.equal(payload.executor, 'claude');
});

test('13. String command template safely preserves quotes, backticks, $VAR, and newlines', () => {
  const { dir } = createTestWorkspace('string-template-escaping', {
    commands: {
      codex: `${process.execPath} ${MOCK_EXECUTOR} --executor codex --model "{{model}}" --task "{{task}}"`,
      claude: [process.execPath, MOCK_EXECUTOR, '--executor', 'claude', '--model', '{{model}}', '--task', '{{task}}'],
      gemini: [process.execPath, MOCK_EXECUTOR, '--executor', 'gemini', '--model', '{{model}}', '--task', '{{task}}'],
    },
    executor_prompt_prefix: '',
  });
  const trickyTask = 'Fix "$HOME" & `whoami` with \'single\' quotes\nand line 2 $(echo nope)';
  const res = runBatonflow(['--tier', 'high', '--task', trickyTask], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:ok' },
  });
  assert.equal(res.status, 0, res.stderr);
  const payload = parseMockJson(res.stdout);
  assert.equal(payload.task, trickyTask);
});

test('14. Recursion guard blocks Executor from calling batonflow recursively', () => {
  const { dir } = createTestWorkspace('recursion-guard');
  const res = runBatonflow(['--tier', 'low', '--task', 'Attempt nested dispatch'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:try_nested' },
  });
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /Nested batonflow invocation blocked/);
});

test('15. Cooldown state skips exhausted executor on next call until --reset-state', () => {
  const { dir } = createTestWorkspace('cooldown-memory');

  const run1 = runBatonflow(['--tier', 'low', '--task', 'Task 1'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:weekly_limit,claude:ok' },
  });
  assert.equal(run1.status, 0, run1.stderr);

  const run2 = runBatonflow(['--tier', 'low', '--task', 'Task 2'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:ok,claude:ok' },
  });
  assert.equal(run2.status, 0, run2.stderr);
  assert.match(run2.stderr, /SKIP codex: active weekly_limit cooldown/);
  assert.equal(parseMockJson(run2.stdout).executor, 'claude');

  const reset = runBatonflow(['--reset-state'], { cwd: dir });
  assert.equal(reset.status, 0, reset.stderr);

  const run3 = runBatonflow(['--tier', 'low', '--task', 'Task 3'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:ok,claude:ok' },
  });
  assert.equal(run3.status, 0, run3.stderr);
  assert.equal(parseMockJson(run3.stdout).executor, 'codex');
});

test('16. Built-in --dry-run and --mock failover modes succeed', () => {
  const dry = runBatonflow(['--dry-run', '--tier', 'high', '--task', 'Preview relay'], {
    cwd: PROJECT_ROOT,
  });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /batonflow Dry Run/);
  assert.match(dry.stdout, /\[codex\]/);

  const mock = runBatonflow(['--mock', 'failover', '--tier', 'high', '--task', 'Demo relay'], {
    cwd: PROJECT_ROOT,
  });
  assert.equal(mock.status, 0, mock.stderr);
  assert.match(mock.stderr, /HANDOFF codex \(short_limit/);
  assert.equal(parseMockJson(mock.stdout).executor, 'claude');
});

test('17. `batonflow init` initializes current working directory with zero args', () => {
  const dir = path.join(tmpBase, 'init-cwd');
  fs.mkdirSync(dir, { recursive: true });

  const res = runBatonflow(['init'], { cwd: dir });
  assert.equal(res.status, 0, res.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'batonflow.config.json')));
  assert.ok(fs.existsSync(path.join(dir, '.batonflow', 'WORKFLOW.md')));
  assert.ok(fs.existsSync(path.join(dir, 'PLAN.md')));
  assert.ok(fs.existsSync(path.join(dir, '.agents', 'skills', 'batonflow', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(dir, '.agent', 'rules', 'batonflow.md')));
  assert.ok(fs.existsSync(path.join(dir, '.claude', 'skills', 'batonflow', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(dir, 'CLAUDE.md')));
  assert.ok(fs.existsSync(path.join(dir, '.claude', 'settings.json')));

  const skillContent = fs.readFileSync(path.join(dir, '.agents', 'skills', 'batonflow', 'SKILL.md'), 'utf8');
  assert.match(skillContent, /^---\nname: batonflow\n/);
  const claudeSkillContent = fs.readFileSync(path.join(dir, '.claude', 'skills', 'batonflow', 'SKILL.md'), 'utf8');
  assert.equal(claudeSkillContent, skillContent);

  const gitignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
  assert.match(gitignore, /\.batonflow\/logs\//);
  assert.match(gitignore, /\.batonflow\/\*\.json/);
});

test('18. `batonflow init` preserves existing CLAUDE.md and updates marker block idempotently', () => {
  const dir = path.join(tmpBase, 'init-idempotent');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# My Custom Rules\nAlways use strict mode.\n', 'utf8');

  const r1 = runBatonflow(['init'], { cwd: dir });
  assert.equal(r1.status, 0, r1.stderr);

  // Customize PLAN.md to verify second run skips overwriting it
  fs.writeFileSync(path.join(dir, 'PLAN.md'), '# Custom Plan\n', 'utf8');

  const r2 = runBatonflow(['init'], { cwd: dir });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'PLAN.md'), 'utf8'), '# Custom Plan\n');

  const claudeMd = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
  assert.match(claudeMd, /# My Custom Rules/);
  assert.match(claudeMd, /Always use strict mode\./);
  const startMatches = claudeMd.match(/<!-- batonflow:start -->/g) || [];
  assert.equal(startMatches.length, 1, 'Marker block should appear exactly once after repeated init');
});

test('19. `batonflow init --adapter <client>` installs only the selected client skill & adapter', () => {
  const dirAgy = path.join(tmpBase, 'init-antigravity-only');
  fs.mkdirSync(dirAgy, { recursive: true });

  const resAgy = runBatonflow(['init', '--adapter', 'antigravity'], { cwd: dirAgy });
  assert.equal(resAgy.status, 0, resAgy.stderr);
  assert.ok(fs.existsSync(path.join(dirAgy, '.agents', 'skills', 'batonflow', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(dirAgy, '.agent', 'rules', 'batonflow.md')));
  assert.ok(!fs.existsSync(path.join(dirAgy, 'CLAUDE.md')));
  assert.ok(!fs.existsSync(path.join(dirAgy, '.claude', 'skills', 'batonflow', 'SKILL.md')));

  const dirClaude = path.join(tmpBase, 'init-claude-only');
  fs.mkdirSync(dirClaude, { recursive: true });

  const resClaude = runBatonflow(['init', '--adapter', 'claude-code'], { cwd: dirClaude });
  assert.equal(resClaude.status, 0, resClaude.stderr);
  assert.ok(fs.existsSync(path.join(dirClaude, '.claude', 'skills', 'batonflow', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(dirClaude, 'CLAUDE.md')));
  assert.ok(fs.existsSync(path.join(dirClaude, '.claude', 'settings.json')));
  assert.ok(!fs.existsSync(path.join(dirClaude, '.agent', 'rules', 'batonflow.md')));
});

test('20. `batonflow init --global-skill [target]` installs universal SKILL.md without creating project files', () => {
  const cwdDir = path.join(tmpBase, 'init-global-cwd');
  const fakeHome = path.join(tmpBase, 'fake-home');
  fs.mkdirSync(cwdDir, { recursive: true });
  fs.mkdirSync(fakeHome, { recursive: true });

  // Default `all` installs to all 3 standard global client paths
  const res = runBatonflow(['init', '--global-skill'], {
    cwd: cwdDir,
    env: { BATONFLOW_HOME: fakeHome },
  });
  assert.equal(res.status, 0, res.stderr);

  const universalSkill = path.join(fakeHome, '.agents', 'skills', 'batonflow', 'SKILL.md');
  const agySkill = path.join(fakeHome, '.gemini', 'config', 'skills', 'batonflow', 'SKILL.md');
  const claudeSkill = path.join(fakeHome, '.claude', 'skills', 'batonflow', 'SKILL.md');

  for (const p of [universalSkill, agySkill, claudeSkill]) {
    assert.ok(fs.existsSync(p), `Expected global skill at ${p}`);
    assert.match(fs.readFileSync(p, 'utf8'), /^---\nname: batonflow\n/);
  }
  // Must NOT pollute cwd with project files
  assert.ok(!fs.existsSync(path.join(cwdDir, 'PLAN.md')));
  assert.ok(!fs.existsSync(path.join(cwdDir, 'batonflow.config.json')));

  // Targeted `--global-skill claude-code` respects existing file unless `--force` is passed
  fs.writeFileSync(claudeSkill, 'custom-claude-skill', 'utf8');
  const r2 = runBatonflow(['init', '--global-skill', 'claude-code'], {
    cwd: cwdDir,
    env: { BATONFLOW_HOME: fakeHome },
  });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(fs.readFileSync(claudeSkill, 'utf8'), 'custom-claude-skill');

  const r3 = runBatonflow(['init', '--global-skill', 'claude-code', '--force'], {
    cwd: cwdDir,
    env: { BATONFLOW_HOME: fakeHome },
  });
  assert.equal(r3.status, 0, r3.stderr);
  assert.match(fs.readFileSync(claudeSkill, 'utf8'), /^---\nname: batonflow\n/);
});

test('21. Reasoning effort defaults per tier, --effort overrides, and effort_map downgrades on failover', () => {
  const { dir } = createTestWorkspace('effort-routing');

  // Default effort: high -> high, low -> medium
  const highDefault = runBatonflow(['--tier', 'high', '--task', 'Core design'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:ok' },
  });
  assert.equal(highDefault.status, 0, highDefault.stderr);
  assert.equal(parseMockJson(highDefault.stdout).effort, 'high');

  const lowDefault = runBatonflow(['--tier', 'low', '--task', 'Simple tests'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:ok' },
  });
  assert.equal(lowDefault.status, 0, lowDefault.stderr);
  assert.equal(parseMockJson(lowDefault.stdout).effort, 'medium');

  // Explicit --effort xhigh override
  const xhigh = runBatonflow(['--tier', 'high', '--effort', 'xhigh', '--task', 'Deep debug'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:ok' },
  });
  assert.equal(xhigh.status, 0, xhigh.stderr);
  assert.equal(parseMockJson(xhigh.stdout).effort, 'xhigh');

  // Failover with --effort max -> codex & claude hit limit -> gemini receives mapped `xhigh`
  const mappedFailover = runBatonflow(['--tier', 'high', '--effort', 'max', '--task', 'Hardest bug'], {
    cwd: dir,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:short_limit,claude:short_limit,gemini:ok' },
  });
  assert.equal(mappedFailover.status, 0, mappedFailover.stderr);
  const payload = parseMockJson(mappedFailover.stdout);
  assert.equal(payload.executor, 'gemini');
  assert.equal(payload.effort, 'xhigh');
});

test('22. `batonflow init --permission-mode yolo` and `batonflow mode safe|yolo` switch presets safely', () => {
  const dir = path.join(tmpBase, 'permission-modes');
  fs.mkdirSync(dir, { recursive: true });

  // 1. Initialize directly in yolo mode
  const initYolo = runBatonflow(['init', '--permission-mode', 'yolo'], { cwd: dir });
  assert.equal(initYolo.status, 0, initYolo.stderr);
  const cfgPath = path.join(dir, 'batonflow.config.json');
  let cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.ok(cfg.commands.codex.includes('--yolo'));
  assert.ok(cfg.commands.claude.includes('--dangerously-skip-permissions'));
  assert.ok(cfg.commands.gemini.includes('--dangerously-skip-permissions'));

  // Add a custom executor & custom timeout to ensure `batonflow mode` preserves them
  cfg.commands.opencode = ['opencode', 'run', '{{task}}'];
  cfg.timeout_seconds = 1234;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

  // 2. Switch back to safe mode
  const toSafe = runBatonflow(['mode', 'safe'], { cwd: dir });
  assert.equal(toSafe.status, 0, toSafe.stderr);
  cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.ok(cfg.commands.codex.includes('workspace-write'));
  assert.ok(cfg.commands.claude.includes('acceptEdits'));
  assert.ok(cfg.commands.gemini.includes('--mode=auto'));
  assert.deepEqual(cfg.commands.opencode, ['opencode', 'run', '{{task}}']);
  assert.equal(cfg.timeout_seconds, 1234);

  // 3. Switch to yolo mode again
  const toYolo = runBatonflow(['mode', 'yolo'], { cwd: dir });
  assert.equal(toYolo.status, 0, toYolo.stderr);
  cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.ok(cfg.commands.codex.includes('--yolo'));
  assert.ok(cfg.commands.claude.includes('--dangerously-skip-permissions'));
  assert.ok(cfg.commands.gemini.includes('--dangerously-skip-permissions'));
});

test('23. `batonflow archive` refuses unfinished PLAN.md unless --force, and avoids archive overwrites', () => {
  const dir = path.join(tmpBase, 'archive-guard');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(runBatonflow(['init'], { cwd: dir }).status, 0);

  const planPath = path.join(dir, 'PLAN.md');
  const wipPlan = `# batonflow Task Plan (\`PLAN.md\`)

## 2. Task Board

| ID | Status | Tier | Batch | Depends On | Task Description | Acceptance Criteria |
| :--- | :---: | :---: | :---: | :---: | :--- | :--- |
| \`T1\` | \`[ ]\` | \`high\` | single | \`-\` | Unfinished work | Tests pass |
`;
  fs.writeFileSync(planPath, wipPlan, 'utf8');

  // Unfinished [ ] task -> must refuse without --force
  const blocked = runBatonflow(['archive', 'wip-feature'], { cwd: dir });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /Refusing to archive/);

  // With --force -> archives cleanly and resets to IDLE with zero [ ] tasks
  const forced1 = runBatonflow(['archive', 'wip-feature', '--force'], { cwd: dir });
  assert.equal(forced1.status, 0, forced1.stderr);
  const archiveDir = path.join(dir, '.batonflow', 'archive');
  const files1 = fs.readdirSync(archiveDir);
  assert.equal(files1.length, 1);
  assert.match(files1[0], /^\d{4}-\d{2}-\d{2}-wip-feature\.md$/);

  // Second archive with same slug creates -2.md without overwriting the first
  const forced2 = runBatonflow(['archive', 'wip-feature'], { cwd: dir });
  assert.equal(forced2.status, 0, forced2.stderr);
  const files2 = fs.readdirSync(archiveDir).sort();
  assert.equal(files2.length, 2);
  assert.ok(files2.some((f) => /-wip-feature-2\.md$/.test(f)));
});

test('24. `batonflow archive` resets PLAN.md to clean IDLE state, keeps Tech Stack/Verification, clears old constraints', () => {
  const dir = path.join(tmpBase, 'archive-smart-reset');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(runBatonflow(['init'], { cwd: dir }).status, 0);

  const planPath = path.join(dir, 'PLAN.md');
  const completedPlan = `# batonflow Task Plan (\`PLAN.md\`)

---

## 1. Global Goal & Constraints

- **Objective**: Implement frontend-only login UI
- **Tech Stack**: TypeScript, Node 22, PostgreSQL, Vitest
- **Repo Conventions**: Follow existing \`AGENTS.md\` / \`CLAUDE.md\`.
- **Verification Commands**:
  - Test: \`pnpm test\`
  - Build / Typecheck: \`pnpm typecheck\`
  - Lint: \`pnpm lint\`
- **Hard Constraints / Do Not Touch**:
  - Frontend UI only: do NOT build any backend login API

---

## 2. Task Board

Status legend: \`[ ]\` Pending · \`[x]\` Verified & Committed · \`[!]\` Interrupted / Blocked

| ID | Status | Tier | Batch | Depends On | Task Description | Acceptance Criteria |
| :--- | :---: | :---: | :---: | :---: | :--- | :--- |
| \`T1\` | \`[x]\` | \`high\` | single | \`-\` | Build login form | Tests pass |
| \`T2\` | \`[x]\` | \`low\` | single | \`T1\` | Add unit tests | Tests pass |

---

## 3. Relay & Checkpoint Recovery Log

- **State**: \`COMPLETED\`
`;
  fs.writeFileSync(planPath, completedPlan, 'utf8');

  const res = runBatonflow(['archive', 'login-ui'], { cwd: dir });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Reset PLAN\.md to IDLE/);

  // Archived copy contains original completed plan
  const archiveDir = path.join(dir, '.batonflow', 'archive');
  const archivedFiles = fs.readdirSync(archiveDir);
  assert.equal(archivedFiles.length, 1);
  const archivedContent = fs.readFileSync(path.join(archiveDir, archivedFiles[0]), 'utf8');
  assert.match(archivedContent, /Implement frontend-only login UI/);
  assert.match(archivedContent, /Frontend UI only: do NOT build any backend login API/);

  // Reset PLAN.md is IDLE, has ZERO fake [ ] tasks, keeps Tech Stack & Verification, and drops stale Hard Constraints
  const resetContent = fs.readFileSync(planPath, 'utf8');
  assert.match(resetContent, /- \*\*State\*\*: `IDLE`/);
  assert.doesNotMatch(resetContent, /^\|\s*`?T\d+`?\s*\|\s*`?\[\s\]`?/m);
  assert.doesNotMatch(resetContent, /Implement frontend-only login UI/);
  assert.doesNotMatch(resetContent, /Frontend UI only: do NOT build any backend login API/);
  assert.match(resetContent, /TypeScript, Node 22, PostgreSQL, Vitest/);
  assert.match(resetContent, /pnpm test/);
  assert.match(resetContent, /\n\n---\n\n## 2\. Task Board/);
});

test('25. `batonflow upgrade` refreshes framework files while preserving user config, PLAN.md, and settings', () => {
  const dir = path.join(tmpBase, 'upgrade-project');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(runBatonflow(['init'], { cwd: dir }).status, 0);

  // Customize user-owned files AND simulate outdated framework files (including missing Skill from older version)
  const cfgPath = path.join(dir, 'batonflow.config.json');
  const planPath = path.join(dir, 'PLAN.md');
  const settingsPath = path.join(dir, '.claude', 'settings.json');
  const claudeMdPath = path.join(dir, 'CLAUDE.md');
  const workflowPath = path.join(dir, '.batonflow', 'WORKFLOW.md');
  const agySkillPath = path.join(dir, '.agents', 'skills', 'batonflow', 'SKILL.md');
  const agyRulePath = path.join(dir, '.agent', 'rules', 'batonflow.md');
  const claudeSkillPath = path.join(dir, '.claude', 'skills', 'batonflow', 'SKILL.md');

  fs.writeFileSync(cfgPath, '{"executor_chain":["codex"],"custom_keep":true}\n', 'utf8');
  fs.writeFileSync(planPath, '# My Active Plan\nKeep this untouched!\n', 'utf8');
  fs.writeFileSync(settingsPath, '{"permissions":{"allow":["Bash(custom:*)"]}}\n', 'utf8');
  fs.writeFileSync(
    claudeMdPath,
    '# Repo Custom Rules\n\n<!-- batonflow:start -->\nOLD SNIPPET\n<!-- batonflow:end -->\n',
    'utf8'
  );
  fs.writeFileSync(workflowPath, 'OLD WORKFLOW', 'utf8');
  fs.writeFileSync(agyRulePath, 'OLD RULE', 'utf8');
  // Simulate pre-0.2.0 project that did not yet have SKILL.md files
  fs.unlinkSync(agySkillPath);
  fs.unlinkSync(claudeSkillPath);

  const res = runBatonflow(['upgrade'], { cwd: dir });
  assert.equal(res.status, 0, res.stderr);

  // User-owned files MUST be 100% untouched
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), '{"executor_chain":["codex"],"custom_keep":true}\n');
  assert.equal(fs.readFileSync(planPath, 'utf8'), '# My Active Plan\nKeep this untouched!\n');
  assert.equal(
    fs.readFileSync(settingsPath, 'utf8'),
    '{"permissions":{"allow":["Bash(custom:*)"]}}\n'
  );

  // Framework-managed files MUST be refreshed/installed to latest
  assert.match(fs.readFileSync(workflowPath, 'utf8'), /Single Active Milestone/);
  assert.match(fs.readFileSync(agyRulePath, 'utf8'), /batonflow archive/);
  assert.ok(fs.existsSync(agySkillPath));
  assert.ok(fs.existsSync(claudeSkillPath));
  assert.match(fs.readFileSync(agySkillPath, 'utf8'), /^---\nname: batonflow\n/);

  // CLAUDE.md keeps repo rules AND updates marker block
  const claudeMd = fs.readFileSync(claudeMdPath, 'utf8');
  assert.match(claudeMd, /# Repo Custom Rules/);
  assert.doesNotMatch(claudeMd, /OLD SNIPPET/);
  assert.match(claudeMd, /batonflow archive/);

  // Verify `batonflow upgrade --global-skill` refreshes global skill files
  const fakeHome = path.join(tmpBase, 'upgrade-global-home');
  const globalAgySkill = path.join(fakeHome, '.gemini', 'config', 'skills', 'batonflow', 'SKILL.md');
  fs.mkdirSync(path.dirname(globalAgySkill), { recursive: true });
  fs.writeFileSync(globalAgySkill, 'OLD GLOBAL SKILL', 'utf8');

  const gRes = runBatonflow(['upgrade', '--global-skill'], {
    cwd: dir,
    env: { BATONFLOW_HOME: fakeHome },
  });
  assert.equal(gRes.status, 0, gRes.stderr);
  assert.match(fs.readFileSync(globalAgySkill, 'utf8'), /^---\nname: batonflow\n/);
});

test('26. Dual timeout: idle_timeout_seconds resets on live output, kills silent hangs, and can be disabled with 0', () => {
  // 26a. Active heartbeat output (>2s total) keeps resetting 1s idle timeout and succeeds (exit 0)
  const { dir: dirAlive } = createTestWorkspace('idle-timeout-alive', {
    timeout_seconds: 10,
    idle_timeout_seconds: 1,
  });
  const aliveRes = runBatonflow(['--tier', 'low', '--task', 'Long active task'], {
    cwd: dirAlive,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:heartbeat' },
  });
  assert.equal(aliveRes.status, 0, aliveRes.stderr);
  assert.equal(parseMockJson(aliveRes.stdout).status, 'ok_heartbeat');

  // 26b. Silent hang triggers idle_timeout (~1s) well before 15s total timeout
  const { dir: dirIdle } = createTestWorkspace('idle-timeout-hang', {
    timeout_seconds: 15,
    idle_timeout_seconds: 1,
  });
  const startMs = Date.now();
  const idleRes = runBatonflow(['--tier', 'low', '--task', 'Silent hung task'], {
    cwd: dirIdle,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:hang' },
  });
  const elapsedMs = Date.now() - startMs;
  assert.equal(idleRes.status, 1, idleRes.stderr);
  assert.match(idleRes.stderr, /IDLE_TIMEOUT: executor "codex" produced no output for 1s/);
  assert.match(idleRes.stderr, /RESULT exit=1 reason=idle_timeout/);
  assert.ok(elapsedMs < 6000, `Expected idle timeout to fire well before 15s, took ${elapsedMs}ms`);

  // 26c. idle_timeout_seconds: 0 disables idle timeout cleanly (hard timeout_seconds still fires)
  const { dir: dirDisabled } = createTestWorkspace('idle-timeout-disabled', {
    timeout_seconds: 1,
    idle_timeout_seconds: 0,
  });
  const hardRes = runBatonflow(['--tier', 'low', '--task', 'Hard cap only'], {
    cwd: dirDisabled,
    env: { BATONFLOW_MOCK_BEHAVIOR: 'codex:hang' },
  });
  assert.equal(hardRes.status, 1, hardRes.stderr);
  assert.match(hardRes.stderr, /TIMEOUT: executor "codex" exceeded total timeout of 1s/);
  assert.match(hardRes.stderr, /RESULT exit=1 reason=timeout/);
});

function mockAcpCommand(scenario) {
  return [process.execPath, MOCK_ACP_AGENT, scenario, '{{model}}', '{{effort}}'];
}

test('27. ACP dispatch sends the task over JSON-RPC and uses model and effort routing', () => {
  const { dir } = createTestWorkspace('acp-dispatch', {
    acp_commands: { codex: mockAcpCommand('success') },
    executor_prompt_prefix: 'Executor instructions.\n\n',
  });
  const task = '添加测试\n保留 `quotes` 和 $VALUE';
  const args = ['--tier', 'high', '--effort', 'xhigh', '--task', task];
  const preview = runBatonflow([...args, '--dry-run'], { cwd: dir });
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /\[codex\].*transport=acp/);
  const acpLaunch = preview.stdout.split('\n').find((line) => line.includes('mock-acp-agent.mjs'));
  assert.ok(acpLaunch);
  assert.ok(!acpLaunch.includes('添加测试'));
  assert.ok(!fs.existsSync(path.join(dir, '.batonflow')));

  const res = runBatonflow(args, { cwd: dir });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(parseMockJson(res.stdout), {
    task: 'Executor instructions.\n\n' + task,
    model: 'codex-high-model',
    effort: 'xhigh',
    role: 'executor',
  });
  const state = JSON.parse(fs.readFileSync(path.join(dir, '.batonflow/state.json'), 'utf8'));
  assert.equal(state.last_result.executor, 'codex');
  const log = fs.readFileSync(state.last_result.log_path, 'utf8');
  assert.ok(log.includes(res.stdout.trim()));
  assert.match(log, /exit_code:\s+0/);
});

test('28. ACP rate limits classify RPC diagnostics and hand off to a CLI executor', () => {
  const { dir } = createTestWorkspace('acp-rate-limit', {
    acp_commands: { codex: mockAcpCommand('short-limit') },
  });
  const res = runBatonflow(['--tier', 'high', '--task', 'Update documentation'], { cwd: dir });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /HANDOFF codex \(short_limit/);
  assert.equal(parseMockJson(res.stdout).executor, 'claude');
  const state = JSON.parse(fs.readFileSync(path.join(dir, '.batonflow/state.json'), 'utf8'));
  assert.equal(state.executors.codex.limit_type, 'short_limit');
});

test('29. ACP refuses to treat an incomplete or refused prompt as successful', () => {
  for (const scenario of ['close', 'refusal']) {
    const { dir } = createTestWorkspace(`acp-${scenario}`, {
      acp_commands: { codex: mockAcpCommand(scenario) },
    });
    const res = runBatonflow(['--tier', 'high', '--task', 'Update documentation'], { cwd: dir });
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, scenario === 'close' ? /ACP.*closed/ : /ACP.*refusal/);
    assert.doesNotMatch(res.stderr, /HANDOFF/);
  }
});

test('30. ACP uses the executor idle timeout while waiting for the prompt response', () => {
  const { dir } = createTestWorkspace('acp-timeout', {
    acp_commands: { codex: mockAcpCommand('hang') },
    idle_timeout_seconds: 1,
  });
  const res = runBatonflow(['--tier', 'high', '--task', 'Update documentation'], { cwd: dir });
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /RESULT exit=1 reason=idle_timeout/);
});

test('31. ACP commands require an argv array and keep tasks out of startup arguments', () => {
  for (const command of ['gemini --acp', ['gemini', '--acp', '{{task}}']]) {
    const { dir } = createTestWorkspace('acp-invalid-config', { acp_commands: { codex: command } });
    const res = runBatonflow(['--dry-run', '--tier', 'high', '--task', 'Update documentation'], {
      cwd: dir,
    });
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /acp_commands\.codex/);
  }
});

test('32. ACP supports agents advertising a combined model and reasoning ID', () => {
  const { dir } = createTestWorkspace('acp-combined-model', {
    acp_commands: { codex: mockAcpCommand('combined-model') },
  });
  const res = runBatonflow(['--tier', 'high', '--effort', 'xhigh', '--task', 'Update documentation'], {
    cwd: dir,
  });
  assert.equal(res.status, 0, res.stderr);
});

test('33. ACP completion cleans up executor processes that ignore SIGTERM', () => {
  const { dir } = createTestWorkspace('acp-descendant', {
    acp_commands: { codex: mockAcpCommand('descendant') },
  });
  const res = runBatonflow(['--tier', 'high', '--task', 'Update documentation'], { cwd: dir });
  assert.equal(res.status, 0, res.stderr);
  const heartbeat = path.join(dir, 'background-heartbeat');
  const initialSize = fs.statSync(heartbeat).size;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
  const finalSize = fs.statSync(heartbeat).size;
  if (finalSize > initialSize) {
    const pid = Number(fs.readFileSync(path.join(dir, 'background-pid'), 'utf8'));
    process.kill(pid, 'SIGKILL');
  }
  assert.equal(finalSize, initialSize, 'ACP worker kept running after batonflow returned');
});

// Run all tests
let passed = 0;
let failed = 0;

for (const t of tests) {
  try {
    t.fn();
    passed += 1;
    console.log(`PASS  ${t.name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${t.name}`);
    console.error(`      ${err.message}`);
  }
}

fs.rmSync(tmpBase, { recursive: true, force: true });
// Clean up ephemeral mock state generated in PROJECT_ROOT by test #16
fs.rmSync(path.join(PROJECT_ROOT, '.batonflow'), { recursive: true, force: true });

console.log(`\nResults: ${passed} passed, ${failed} failed (total ${tests.length})`);
process.exit(failed > 0 ? 1 : 0);
