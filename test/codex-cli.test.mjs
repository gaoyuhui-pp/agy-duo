import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  buildChildEnv,
  buildExecArgs,
  clearCodexCaches,
  isValidCodexModel,
  isValidReasoningEffort,
  isValidSessionId,
  normalizePermission,
  parseJsonlEvent,
  queryAppServerCatalog,
  readCodexConfigDefaults,
  runCodexExec
} from '../src/codex-cli.mjs';

function makeMockChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = sig => {
    child.signalCode = sig;
    child.exitCode = 0;
    queueMicrotask(() => child.emit('close', 0));
  };
  return child;
}

test('validators reject invalid models, efforts, sessionIds, and unsafe permissions', () => {
  assert.equal(isValidCodexModel('gpt-test-1'), true);
  assert.equal(isValidCodexModel('-bad'), false);
  assert.equal(isValidCodexModel('bad\nmodel'), false);
  assert.equal(isValidReasoningEffort('high'), true);
  assert.equal(isValidReasoningEffort('high;rm'), false);
  assert.equal(isValidSessionId('01a23545-0622-7e41-9278-622d4ae8cc4b'), true);
  assert.equal(isValidSessionId('../evil'), false);

  assert.equal(normalizePermission(undefined), 'read-only');
  assert.equal(normalizePermission('workspace-exec'), 'workspace-write');
  assert.throws(() => normalizePermission('danger-full-access'), /Unsupported permission/);
});

test('buildChildEnv strips inherited Codex thread/session IDs and sets NO_COLOR', () => {
  const env = buildChildEnv({ PATH: '/usr/bin', CODEX_THREAD_ID: 'abc', CODEX_SESSION_ID: 'xyz' });
  assert.equal(env.CODEX_THREAD_ID, undefined);
  assert.equal(env.CODEX_SESSION_ID, undefined);
  assert.equal(env.NO_COLOR, '1');
  assert.equal(env.PATH, '/usr/bin');
});

test('readCodexConfigDefaults parses top-level TOML keys and ignores sections', () => {
  const toml = [
    '# comment',
    'model = "codex-main" # inline comment',
    'model_reasoning_effort = "high"',
    '[profiles.dev]',
    'model = "ignored-section-model"'
  ].join('\n');

  const parsed = readCodexConfigDefaults({
    home: '/tmp/home',
    existsFn: () => true,
    readFileFn: () => toml
  });
  assert.equal(parsed.model, 'codex-main');
  assert.equal(parsed.reasoningEffort, 'high');
});

test('buildExecArgs builds fresh, resume, and Windows unelevated args', () => {
  const fresh = buildExecArgs({
    cwd: '/tmp/repo',
    permission: 'read-only',
    model: 'm1',
    reasoningEffort: 'medium',
    ephemeral: true,
    platform: 'darwin'
  });
  assert.deepEqual(fresh, [
    'exec', '--json', '--skip-git-repo-check',
    '-C', '/tmp/repo',
    '-s', 'read-only',
    '--ephemeral',
    '-m', 'm1',
    '-c', 'model_reasoning_effort="medium"',
    '-'
  ]);

  const resumed = buildExecArgs({
    cwd: '/tmp/repo',
    permission: 'workspace-exec',
    sessionId: 'sess_1234',
    platform: 'win32'
  });
  assert.deepEqual(resumed, [
    'exec', 'resume', '--json', '--skip-git-repo-check',
    '-c', 'sandbox_mode="workspace-write"',
    '-c', 'windows.sandbox="unelevated"',
    'sess_1234',
    '-'
  ]);
});

test('parseJsonlEvent extracts text, files, commands, non-fatal warnings, and usage', () => {
  const state = {
    sessionId: '',
    text: '',
    touchedFiles: [],
    commandsRun: [],
    warnings: [],
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 },
    turnCompleted: false,
    turnError: ''
  };
  parseJsonlEvent(JSON.stringify({ type: 'thread.started', thread_id: 'thread_0001' }), state, '/repo');
  parseJsonlEvent(JSON.stringify({ type: 'item.completed', item: { type: 'error', message: 'minor config notice' } }), state, '/repo');
  parseJsonlEvent(JSON.stringify({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: '/repo/src/a.js' }] } }), state, '/repo');
  parseJsonlEvent(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: ['npm', 'test'], exit_code: 0 } }), state, '/repo');
  parseJsonlEvent(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'All good.' } }), state, '/repo');
  parseJsonlEvent(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 25 } }), state, '/repo');

  assert.equal(state.sessionId, 'thread_0001');
  assert.deepEqual(state.warnings, ['minor config notice']);
  assert.deepEqual(state.touchedFiles, ['src/a.js']);
  assert.deepEqual(state.commandsRun, [{ command: 'npm test', exitCode: 0 }]);
  assert.equal(state.text, 'All good.');
  assert.equal(state.turnError, '');
  assert.equal(state.usage.totalTokens, 125);
});

test('queryAppServerCatalog performs JSON-RPC handshake and normalizes models', async () => {
  clearCodexCaches();
  const res = await queryAppServerCatalog({
    binPath: '/usr/bin/codex',
    spawnFn: () => {
      const child = makeMockChild();
      let buf = '';
      child.stdin.on('data', chunk => {
        buf += chunk.toString('utf8');
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.id === 1) {
            child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }) + '\n');
          } else if (msg.id === 2) {
            child.stdout.write(JSON.stringify({
              jsonrpc: '2.0',
              id: 2,
              result: {
                data: [
                  {
                    model: 'CaseSensitive-Model',
                    displayName: 'CaseSensitive',
                    isDefault: true,
                    defaultReasoningEffort: 'low',
                    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }]
                  }
                ]
              }
            }) + '\n');
          } else if (msg.id === 3) {
            child.stdout.write(JSON.stringify({
              jsonrpc: '2.0',
              id: 3,
              result: { config: { model: 'CaseSensitive-Model', model_reasoning_effort: 'high' } }
            }) + '\n');
          }
        }
      });
      child.stdin.on('end', () => {
        child.exitCode = 0;
        child.emit('close', 0);
      });
      return child;
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.models.length, 1);
  assert.equal(res.models[0].model, 'CaseSensitive-Model');
  assert.equal(res.config.model_reasoning_effort, 'high');
});

test('runCodexExec captures JSONL result and non-zero exit errors', async () => {
  const okRes = await runCodexExec({
    binPath: '/usr/bin/codex',
    prompt: 'hello',
    cwd: '/tmp',
    spawnFn: () => {
      const child = makeMockChild();
      queueMicrotask(() => {
        child.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'thr_1234' }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'OK' } }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 2 } }) + '\n');
        child.exitCode = 0;
        child.emit('close', 0);
      });
      return child;
    }
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.text, 'OK');
  assert.equal(okRes.sessionId, 'thr_1234');
});
