import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [scenario, model, effort] = process.argv.slice(2);
const sessionId = 'test-session';
const configOptions = [
  {
    id: 'provider_model',
    name: 'Model',
    type: 'select',
    category: 'model',
    currentValue: 'default',
    options: scenario === 'combined-model'
      ? [{ group: 'models', name: 'Models', options: [{ value: `${model}-${effort}`, name: 'Configured' }] }]
      : [{ value: 'default', name: 'Default' }, { value: model, name: 'Configured' }],
  },
  {
    id: 'provider_reasoning',
    name: 'Reasoning',
    type: 'select',
    category: 'thought_level',
    currentValue: 'low',
    options: [{ value: 'low', name: 'Low' }, { value: effort, name: 'Configured' }],
  },
];

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}

function startBackgroundWorker(onReady) {
  const worker = spawn(process.execPath, ['-e', `
    const { appendFileSync } = require('node:fs');
    process.on('SIGTERM', () => {});
    setInterval(() => appendFileSync('background-heartbeat', 'tick\\n'), 25);
    appendFileSync('background-heartbeat', 'ready\\n');
    process.send('ready');
  `], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  worker.once('message', () => {
    writeFileSync('background-pid', String(worker.pid));
    worker.disconnect();
    worker.unref();
    onReady();
  });
}

const lines = createInterface({ input: process.stdin });
let prompt;
lines.on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  switch (method) {
    case 'initialize':
      assert.equal(params.protocolVersion, 1);
      send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
      break;
    case 'session/new':
      assert.equal(params.cwd, process.cwd());
      assert.deepEqual(params.mcpServers, []);
      send({ id, result: { sessionId, configOptions } });
      break;
    case 'session/set_config_option': {
      const option = configOptions.find(({ id }) => id === params.configId);
      assert.equal(params.sessionId, sessionId);
      assert.ok(option.options.flatMap((choice) => choice.options ?? [choice])
        .some(({ value }) => value === params.value));
      option.currentValue = params.value;
      send({ id, result: { configOptions } });
      break;
    }
    case 'session/prompt':
      assert.equal(params.sessionId, sessionId);
      assert.equal(params.prompt[0].type, 'text');
      assert.equal(configOptions[0].currentValue, scenario === 'combined-model' ? `${model}-${effort}` : model);
      assert.equal(configOptions[1].currentValue, scenario === 'combined-model' ? 'low' : effort);
      if (scenario === 'short-limit') {
        send({ id, error: { code: -32603, message: 'Provider request failed', data: { status: 429 } } });
      } else if (scenario === 'close') {
        process.exit(0);
      } else if (scenario === 'refusal') {
        send({
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'HTTP 429 is a rate limit status code.\n' },
            },
          },
        });
        send({ id, result: { stopReason: 'refusal' } });
      } else if (scenario === 'descendant') {
        startBackgroundWorker(() => send({ id, result: { stopReason: 'end_turn' } }));
      } else if (scenario !== 'hang') {
        prompt = { id, text: params.prompt[0].text };
        send({
          id: 'permission',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: { toolCallId: 'tool-1', title: 'Edit workspace' },
            options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow once' }],
          },
        });
      }
      break;
    case undefined:
      assert.equal(id, 'permission');
      assert.deepEqual(result, { outcome: { outcome: 'cancelled' } });
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: JSON.stringify({
              task: prompt.text,
              model: process.env.BATONFLOW_MODEL,
              effort: process.env.BATONFLOW_EFFORT,
              role: process.env.BATONFLOW_ROLE,
            }) + '\n' },
          },
        },
      });
      send({ id: prompt.id, result: { stopReason: 'end_turn' } });
      break;
    default:
      assert.fail(`Unexpected ACP method: ${method}`);
  }
});
