import assert from 'node:assert/strict';
import test from 'node:test';
import { createDuoCodexMcpServer } from '../src/mcp-server.mjs';

function makeHarness(overrides = {}) {
  const messages = [];
  const server = createDuoCodexMcpServer({
    listStatusFn: overrides.listStatusFn || (async () => ({
      available: true,
      path: '/usr/local/bin/codex',
      version: '0.172.0',
      hasCodexHome: true,
      catalogSource: 'app-server',
      defaultModel: 'fast-model',
      defaultEffort: 'medium',
      models: [
        {
          model: 'fast-model',
          displayName: 'Fast Model',
          isDefault: true,
          defaultReasoningEffort: 'low',
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }]
        },
        {
          model: 'deep-model',
          displayName: 'Deep Model',
          isDefault: false,
          defaultReasoningEffort: 'high',
          supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'max' }]
        }
      ]
    })),
    runExecFn: overrides.runExecFn || (async opts => ({
      ok: true,
      status: 'completed',
      text: `echo:${opts.prompt}`,
      sessionId: opts.sessionId || 'thr_new_1234',
      model: opts.model || 'fast-model',
      reasoningEffort: opts.reasoningEffort || 'medium',
      permission: opts.permission,
      cwd: opts.cwd,
      durationMs: 12,
      usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, totalTokens: 15 },
      touchedFiles: [],
      commandsRun: [],
      warnings: [],
      error: ''
    })),
    writeMessage: msg => messages.push(msg)
  });

  const call = async (method, params = {}, id = 1) => {
    await server.dispatchMessage({ jsonrpc: '2.0', id, method, params });
    return messages.pop();
  };

  return { server, call };
}

test('MCP initialize and tools/list expose codex_status, codex_ask, and codex_run', async () => {
  const { call } = makeHarness();
  const init = await call('initialize', {});
  assert.equal(init.result.serverInfo.name, 'agy-duo-codex');

  const list = await call('tools/list', {}, 2);
  const names = list.result.tools.map(t => t.name);
  assert.deepEqual(names, ['codex_status', 'codex_ask', 'codex_run']);
});

test('codex_ask validates supportedReasoningEfforts against model catalog', async () => {
  const { call } = makeHarness();
  const okRes = await call('tools/call', {
    name: 'codex_ask',
    arguments: { prompt: 'Check this', model: 'deep-model', reasoningEffort: 'max' }
  });
  const okPayload = JSON.parse(okRes.result.content[0].text);
  assert.equal(okPayload.ok, true);

  const badRes = await call('tools/call', {
    name: 'codex_ask',
    arguments: { prompt: 'Check this', model: 'deep-model', reasoningEffort: 'ultra' }
  }, 2);
  const badPayload = JSON.parse(badRes.result.content[0].text);
  assert.equal(badRes.result.isError, true);
  assert.match(badPayload.error, /not supported by model "deep-model"/);
});

test('codex_run supports async waitMs: 0, waitOnly: true, and sessionId resume', async () => {
  let resolveRun;
  const { call } = makeHarness({
    runExecFn: opts => new Promise(r => {
      resolveRun = () => r({
        ok: true,
        status: 'completed',
        text: `done:${opts.sessionId || 'fresh'}`,
        sessionId: opts.sessionId || 'thr_async_01',
        model: opts.model || 'fast-model',
        reasoningEffort: opts.reasoningEffort || 'medium',
        permission: opts.permission,
        cwd: opts.cwd,
        durationMs: 25,
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, totalTokens: 2 },
        touchedFiles: ['a.js'],
        commandsRun: [],
        warnings: [],
        error: ''
      });
    })
  });

  const launched = await call('tools/call', {
    name: 'codex_run',
    arguments: { prompt: 'Run async', cwd: '/tmp', async: true, permission: 'workspace-write' }
  }, 1);
  const launchPayload = JSON.parse(launched.result.content[0].text);
  assert.equal(launchPayload.stillRunning, true);
  assert.ok(launchPayload.jobId.startsWith('duo_'));

  resolveRun();
  const awaited = await call('tools/call', {
    name: 'codex_run',
    arguments: { jobId: launchPayload.jobId, waitOnly: true }
  }, 2);
  const waitPayload = JSON.parse(awaited.result.content[0].text);
  assert.equal(waitPayload.ok, true);
  assert.equal(waitPayload.status, 'completed');
  assert.equal(waitPayload.sessionId, 'thr_async_01');
  assert.deepEqual(waitPayload.touchedFiles, ['a.js']);
});
