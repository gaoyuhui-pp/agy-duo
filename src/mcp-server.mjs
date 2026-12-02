import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  isValidCodexModel,
  isValidReasoningEffort,
  isValidSessionId,
  listCodexStatus,
  normalizePermission,
  runCodexExec
} from './codex-cli.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'agy-duo-codex', version: '0.1.0' };
const DEFAULT_WAIT_MS = 120_000;
const MAX_WAIT_MS = 150_000;
const DEFAULT_TIMEOUT_MS = 1_800_000;
const MAX_TIMEOUT_MS = 3_600_000;
const DEFAULT_IDLE_TIMEOUT_MS = 900_000;
const MAX_RECENT_JOBS = 20;

const TOOL_DEFINITIONS = [
  {
    name: 'codex_status',
    description: 'Inspect local OpenAI Codex CLI availability, default model and reasoning effort, dynamic model catalog with supportedReasoningEfforts, and active/recent background jobs.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        forceRefresh: {
          type: 'boolean',
          description: 'Bypass the 60s catalog cache and re-probe Codex binary and models.'
        }
      }
    }
  },
  {
    name: 'codex_ask',
    description: 'Send a fast, ephemeral read-only question, architecture critique, or review request to the local OpenAI Codex CLI.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: 'Prompt or question for Codex.' },
        systemPrompt: { type: 'string', description: 'Optional system instruction prepended to the prompt.' },
        model: { type: 'string', description: 'Exact case-sensitive Codex model slug from codex_status. Omit for user default.' },
        reasoningEffort: { type: 'string', description: 'Reasoning effort supported by the selected model (e.g. low, medium, high, xhigh, max, ultra).' },
        cwd: { type: 'string', description: 'Optional workspace directory for read-only inspection. Defaults to system temp dir.' },
        timeoutMs: { type: 'integer', minimum: 1000, description: 'Optional timeout in ms (default 150000).' }
      }
    }
  },
  {
    name: 'codex_run',
    description: 'Run an autonomous OpenAI Codex worker in a local workspace with background execution surviving Antigravity 180s MCP deadlines. Pass async: true or waitMs: 0 for parallel launches, waitOnly: true with jobId to await a running job, or sessionId with prompt to resume a finished Codex thread.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        prompt: { type: 'string', description: 'Task or follow-up prompt. Required unless waitOnly is true.' },
        cwd: { type: 'string', description: 'Absolute workspace directory for the worker. Required for new runs and sessionId follow-ups.' },
        jobId: { type: 'string', description: 'Job ID returned when a background run yielded stillRunning: true.' },
        sessionId: { type: 'string', description: 'Codex thread/session ID to resume via codex exec resume.' },
        permission: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'workspace-exec'],
          description: 'Sandbox permission mode. Defaults to read-only.'
        },
        model: { type: 'string', description: 'Exact case-sensitive Codex model slug from codex_status.' },
        reasoningEffort: { type: 'string', description: 'Reasoning effort supported by the selected model.' },
        role: { type: 'string', description: 'Short role label for tracking this worker.' },
        waitMs: { type: 'integer', minimum: 0, description: 'Per-call wait in ms (default 120000, max 150000). Set 0 to return immediately.' },
        async: { type: 'boolean', description: 'When true, uses waitMs: 0 unless waitMs is explicitly provided.' },
        waitOnly: { type: 'boolean', description: 'Attach to an existing background jobId without starting a new turn.' },
        timeoutMs: { type: 'integer', minimum: 1000, description: 'Total background timeout in ms (default 1800000, max 3600000).' },
        idleTimeoutMs: { type: 'integer', minimum: 30000, description: 'Inactivity watchdog timeout in ms (default 900000).' }
      }
    }
  }
];

function clampWaitMs(waitMs, isAsync) {
  if (waitMs === undefined || waitMs === null) {
    return isAsync ? 0 : DEFAULT_WAIT_MS;
  }
  const num = Number(waitMs);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_WAIT_MS, Math.floor(num));
}

function clampTimeoutMs(timeoutMs, fallback = DEFAULT_TIMEOUT_MS) {
  if (timeoutMs === undefined || timeoutMs === null) return fallback;
  const num = Number(timeoutMs);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1000, Math.floor(num)));
}

function assertValidDirectory(dirPath, fieldName = 'cwd') {
  if (typeof dirPath !== 'string' || !dirPath.trim()) {
    throw new Error(`${fieldName} is required and must be an existing directory path.`);
  }
  const abs = resolve(dirPath.trim());
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new Error(`${fieldName} does not exist or is not a directory: ${abs}`);
  }
  return abs;
}

function validateEffortAgainstCatalog(status, model, reasoningEffort) {
  if (!reasoningEffort) return;
  if (!isValidReasoningEffort(reasoningEffort)) {
    throw new Error(`Invalid reasoningEffort "${reasoningEffort}".`);
  }
  const targetModel = model || status.defaultModel;
  if (!targetModel || !Array.isArray(status.models) || status.models.length === 0) return;
  const entry = status.models.find(m => m.model === targetModel);
  if (!entry || !Array.isArray(entry.supportedReasoningEfforts) || entry.supportedReasoningEfforts.length === 0) return;
  const supported = entry.supportedReasoningEfforts.map(e => e.reasoningEffort);
  if (!supported.includes(reasoningEffort)) {
    throw new Error(
      `reasoningEffort "${reasoningEffort}" is not supported by model "${targetModel}". Supported values: ${supported.join(', ')}.`
    );
  }
}

function makeToolResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {})
  };
}

export function createDuoCodexMcpServer({
  listStatusFn = listCodexStatus,
  runExecFn = runCodexExec,
  writeMessage: writeMessageFn,
  now = () => Date.now()
} = {}) {
  const jobs = new Map();
  const activeControllers = new Set();

  const writeMessage = typeof writeMessageFn === 'function'
    ? writeMessageFn
    : msg => {
        try {
          process.stdout.write(JSON.stringify(msg) + '\n');
        } catch {}
      };

  function pruneJobs() {
    let doneCount = 0;
    for (const job of jobs.values()) {
      if (job.done) doneCount += 1;
    }
    if (doneCount <= MAX_RECENT_JOBS) return;
    for (const [id, job] of jobs.entries()) {
      if (doneCount <= MAX_RECENT_JOBS) break;
      if (job.done) {
        jobs.delete(id);
        doneCount -= 1;
      }
    }
  }

  function summarizeJob(job) {
    return {
      jobId: job.jobId,
      role: job.role,
      model: job.model,
      reasoningEffort: job.reasoningEffort,
      permission: job.permission,
      cwd: job.cwd,
      status: job.done ? (job.result?.ok ? 'completed' : 'failed') : 'running',
      stillRunning: !job.done,
      sessionId: job.result?.sessionId || job.sessionId || '',
      durationMs: job.done ? job.result?.durationMs ?? (now() - job.startedAt) : (now() - job.startedAt)
    };
  }

  async function handleStatus(args = {}) {
    const status = await listStatusFn({ force: Boolean(args.forceRefresh) });
    const activeJobs = [];
    const recentJobs = [];
    for (const job of jobs.values()) {
      const summary = summarizeJob(job);
      if (summary.stillRunning) activeJobs.push(summary);
      else recentJobs.push(summary);
    }
    return {
      ok: true,
      codex: status,
      activeJobs,
      recentJobs
    };
  }

  async function handleAsk(args = {}) {
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    if (!prompt) throw new Error('prompt is required.');

    const status = await listStatusFn();
    if (!status.available) {
      return {
        ok: false,
        code: 'codex-unavailable',
        error: 'OpenAI Codex CLI was not found on this machine. Install @openai/codex and sign in, or ensure `codex` is on PATH.'
      };
    }

    const model = typeof args.model === 'string' ? args.model.trim() : '';
    if (model && !isValidCodexModel(model)) throw new Error(`Invalid model slug "${model}".`);
    const reasoningEffort = typeof args.reasoningEffort === 'string' ? args.reasoningEffort.trim() : '';
    validateEffortAgainstCatalog(status, model, reasoningEffort);

    const cwd = args.cwd ? assertValidDirectory(args.cwd, 'cwd') : tmpdir();
    const systemPrompt = typeof args.systemPrompt === 'string' ? args.systemPrompt.trim() : '';
    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
    const timeoutMs = clampTimeoutMs(args.timeoutMs, 150_000);

    const result = await runExecFn({
      binPath: status.path,
      prompt: fullPrompt,
      cwd,
      permission: 'read-only',
      model,
      reasoningEffort,
      ephemeral: true,
      timeoutMs
    });

    return {
      ...result,
      model: result.model || status.defaultModel,
      reasoningEffort: result.reasoningEffort || status.defaultEffort
    };
  }

  async function waitForJob(job, waitMs) {
    if (job.done) return job.result;
    if (waitMs === 0) {
      await Promise.resolve();
      if (job.done) return job.result;
      return {
        ok: true,
        status: 'running',
        stillRunning: true,
        jobId: job.jobId,
        role: job.role,
        model: job.model,
        reasoningEffort: job.reasoningEffort,
        permission: job.permission,
        cwd: job.cwd,
        durationMs: Math.max(0, now() - job.startedAt),
        message: 'Codex worker is running in background. Call codex_run({ jobId, waitOnly: true }) to await completion.'
      };
    }

    let timer;
    try {
      const outcome = await Promise.race([
        job.promise.then(res => ({ settled: true, res })),
        new Promise(resolveWait => {
          timer = setTimeout(() => resolveWait({ settled: false }), waitMs);
          timer.unref?.();
        })
      ]);
      if (outcome.settled) return outcome.res;
      return {
        ok: true,
        status: 'running',
        stillRunning: true,
        jobId: job.jobId,
        role: job.role,
        model: job.model,
        reasoningEffort: job.reasoningEffort,
        permission: job.permission,
        cwd: job.cwd,
        durationMs: Math.max(0, now() - job.startedAt),
        message: 'Codex worker is still running in background. Call codex_run({ jobId, waitOnly: true }) to continue waiting.'
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function handleRun(args = {}) {
    const waitMs = clampWaitMs(args.waitMs, Boolean(args.async));

    if (args.waitOnly) {
      const jobId = typeof args.jobId === 'string' ? args.jobId.trim() : '';
      if (!jobId) throw new Error('jobId is required when waitOnly is true.');
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown jobId "${jobId}".`);
      return await waitForJob(job, waitMs);
    }

    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    if (!prompt) throw new Error('prompt is required unless waitOnly is true.');

    const cwd = assertValidDirectory(args.cwd, 'cwd');
    const permission = normalizePermission(args.permission || 'read-only');
    const sessionId = typeof args.sessionId === 'string' ? args.sessionId.trim() : '';
    if (sessionId && !isValidSessionId(sessionId)) throw new Error(`Invalid sessionId "${sessionId}".`);

    const status = await listStatusFn();
    if (!status.available) {
      return {
        ok: false,
        code: 'codex-unavailable',
        error: 'OpenAI Codex CLI was not found on this machine. Install @openai/codex and sign in, or ensure `codex` is on PATH.'
      };
    }

    const model = typeof args.model === 'string' ? args.model.trim() : '';
    if (model && !isValidCodexModel(model)) throw new Error(`Invalid model slug "${model}".`);
    const reasoningEffort = typeof args.reasoningEffort === 'string' ? args.reasoningEffort.trim() : '';
    validateEffortAgainstCatalog(status, model, reasoningEffort);

    const jobId = `duo_${randomUUID().slice(0, 12)}`;
    const controller = new AbortController();
    activeControllers.add(controller);

    const timeoutMs = clampTimeoutMs(args.timeoutMs, DEFAULT_TIMEOUT_MS);
    const idleTimeoutMs = args.idleTimeoutMs ? Math.max(30_000, Math.min(timeoutMs, Number(args.idleTimeoutMs))) : DEFAULT_IDLE_TIMEOUT_MS;

    const job = {
      jobId,
      role: typeof args.role === 'string' ? args.role.trim() : '',
      model: model || status.defaultModel,
      reasoningEffort: reasoningEffort || status.defaultEffort,
      permission,
      cwd,
      sessionId,
      startedAt: now(),
      done: false,
      result: null,
      promise: null
    };

    job.promise = runExecFn({
      binPath: status.path,
      prompt,
      cwd,
      permission,
      model,
      reasoningEffort,
      sessionId,
      ephemeral: false,
      timeoutMs,
      idleTimeoutMs,
      signal: controller.signal
    })
      .then(res => {
        const enriched = {
          ...res,
          jobId,
          role: job.role,
          model: res.model || job.model,
          reasoningEffort: res.reasoningEffort || job.reasoningEffort
        };
        job.done = true;
        job.result = enriched;
        pruneJobs();
        return enriched;
      })
      .catch(err => {
        const failed = {
          ok: false,
          status: 'failed',
          jobId,
          role: job.role,
          text: '',
          sessionId: job.sessionId,
          model: job.model,
          reasoningEffort: job.reasoningEffort,
          permission,
          cwd,
          durationMs: Math.max(0, now() - job.startedAt),
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 },
          touchedFiles: [],
          commandsRun: [],
          warnings: [],
          error: err?.message || String(err)
        };
        job.done = true;
        job.result = failed;
        pruneJobs();
        return failed;
      })
      .finally(() => {
        activeControllers.delete(controller);
      });

    jobs.set(jobId, job);
    return await waitForJob(job, waitMs);
  }

  async function dispatchMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const hasId = Object.hasOwn(msg, 'id');
    const id = msg.id;
    const method = msg.method;

    if (typeof method !== 'string') {
      if (hasId) writeMessage({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } });
      return;
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return;
    }

    try {
      if (method === 'initialize') {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO
          }
        });
        return;
      }

      if (method === 'ping') {
        writeMessage({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      if (method === 'tools/list') {
        writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } });
        return;
      }

      if (method === 'tools/call') {
        const params = msg.params || {};
        const name = params.name;
        const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        let payload;
        if (name === 'codex_status') payload = await handleStatus(args);
        else if (name === 'codex_ask') payload = await handleAsk(args);
        else if (name === 'codex_run') payload = await handleRun(args);
        else {
          writeMessage({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } });
          return;
        }
        writeMessage({ jsonrpc: '2.0', id, result: makeToolResult(payload, payload?.ok === false) });
        return;
      }

      if (hasId) {
        writeMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
    } catch (err) {
      if (hasId) {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: makeToolResult({ ok: false, error: err?.message || String(err) }, true)
        });
      }
    }
  }

  function shutdown() {
    for (const controller of activeControllers) {
      try { controller.abort(); } catch {}
    }
    activeControllers.clear();
  }

  return { dispatchMessage, shutdown };
}

function startStdioServer() {
  const server = createDuoCodexMcpServer();
  const inFlight = new Set();
  let shuttingDown = false;
  let buffer = '';

  const track = parsed => {
    if (shuttingDown) return;
    const p = server.dispatchMessage(parsed).catch(() => {});
    inFlight.add(p);
    p.finally(() => inFlight.delete(p));
  };

  const finish = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.shutdown();
    await Promise.race([
      Promise.allSettled([...inFlight]),
      new Promise(r => setTimeout(r, 1500))
    ]);
    process.exit(0);
  };

  process.stdout.on('error', () => {});
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      try {
        track(JSON.parse(line));
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      }
    }
  });

  process.stdin.on('end', () => {
    const tail = buffer.trim();
    if (tail) {
      try { track(JSON.parse(tail)); } catch {}
    }
    finish();
  });

  process.once('SIGTERM', finish);
  process.once('SIGINT', finish);
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntry) {
  startStdioServer();
}
