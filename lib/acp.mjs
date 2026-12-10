/**
 * Headless Agent Client Protocol v1 client over newline-delimited JSON-RPC.
 */

import { createInterface } from 'node:readline';
import { VERSION } from './cli.mjs';

const PROTOCOL_VERSION = 1;

export async function runAcpSession({ input, output, cwd, task, model, effort, onText }) {
  const lines = createInterface({ input: output, crlfDelay: Infinity });
  let nextId = 1;
  let pending;
  let connectionError;
  let sessionId;

  const send = (message) => input.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const disconnect = (error) => {
    connectionError ??= error;
    pending?.reject(connectionError);
    pending = undefined;
  };
  const request = (method, params) => new Promise((resolve, reject) => {
    if (connectionError) {
      reject(connectionError);
      return;
    }
    const id = nextId++;
    pending = { id, method, resolve, reject };
    send({ id, method, params });
  });

  input.on('error', disconnect);
  lines.on('error', disconnect);
  lines.on('close', () => disconnect(new Error('Agent closed stdout before the ACP session completed.')));
  lines.on('line', (line) => {
    if (connectionError) return;
    let message;
    try {
      message = JSON.parse(line);
      if (message?.jsonrpc !== '2.0') throw new Error('Unexpected JSON-RPC version.');
    } catch {
      disconnect(new Error('Agent returned an invalid ACP JSON-RPC message on stdout.'));
      return;
    }

    if (typeof message.method === 'string') {
      if (Object.hasOwn(message, 'id')) {
        if (message.method === 'session/request_permission') {
          send({ id: message.id, result: { outcome: { outcome: 'cancelled' } } });
        } else {
          send({ id: message.id, error: { code: -32601, message: 'Method not supported by batonflow' } });
        }
      } else if (message.method === 'session/update' && message.params?.sessionId === sessionId) {
        const update = message.params?.update;
        if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' &&
            typeof update.content.text === 'string') {
          onText(update.content.text);
        }
      }
      return;
    }

    if (!pending || pending.id !== message.id) return;
    const { method, resolve, reject } = pending;
    pending = undefined;
    if (message.error) {
      const { code, message: detail, data } = message.error;
      const extra = data === undefined ? '' : ` ${JSON.stringify(data)}`;
      reject(new Error(`${method} failed (${code}): ${detail}${extra}`));
    } else {
      resolve(message.result);
    }
  });

  try {
    const init = await request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'batonflow', version: VERSION },
    });
    if (init?.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(`Unsupported ACP protocol version: ${init?.protocolVersion ?? 'missing'}.`);
    }
    const session = await request('session/new', { cwd, mcpServers: [] });
    sessionId = session?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new Error('Agent did not return an ACP session ID.');
    }

    let options = session.configOptions ?? [];
    const selectOption = async (category, values) => {
      const option = options.find((entry) => entry.category === category && entry.type === 'select');
      if (!option) return undefined;
      const choices = option.options.flatMap((choice) => choice.options ?? [choice]);
      const value = values.find((desired) => choices.some((choice) => choice.value === desired));
      if (value && option.currentValue !== value) {
        const result = await request('session/set_config_option', { sessionId, configId: option.id, value });
        options = result.configOptions ?? options;
      }
      return value;
    };
    const combinedModel = `${model}-${effort}`;
    const selectedModel = await selectOption('model', [model, combinedModel]);
    if (selectedModel !== combinedModel) {
      await selectOption('thought_level', [effort]);
    }

    const result = await request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: task }],
    });
    if (result?.stopReason !== 'end_turn') {
      throw new Error(`ACP prompt stopped: ${result?.stopReason ?? 'missing stop reason'}.`);
    }
  } finally {
    lines.close();
  }
}
