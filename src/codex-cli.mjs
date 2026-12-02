import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';

export const CODEX_BINARY_CACHE_TTL_MS = 120_000;
export const CODEX_CATALOG_CACHE_TTL_MS = 60_000;

const PROBE_TIMEOUT_MS = 2_000;
const APP_SERVER_TIMEOUT_MS = 5_000;
const SHUTDOWN_GRACE_MS = 300;
const MAX_PROBE_BYTES = 256 * 1024;
const MAX_STDERR_CHARS = 8 * 1024;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const SAFE_EFFORT_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,127}$/;
const SEMVER_RE = /\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\b/;

const binaryCache = new Map();
const catalogCache = new Map();

export function clearCodexCaches() {
  binaryCache.clear();
  catalogCache.clear();
}

export function isValidCodexModel(model) {
  if (typeof model !== 'string') return false;
  const trimmed = model.trim();
  return Boolean(trimmed)
    && trimmed.length <= 200
    && !trimmed.startsWith('-')
    && !CONTROL_CHARS_RE.test(trimmed);
}

export function isValidReasoningEffort(effort) {
  if (typeof effort !== 'string') return false;
  return SAFE_EFFORT_RE.test(effort.trim());
}

export function isValidSessionId(sessionId) {
  if (typeof sessionId !== 'string') return false;
  return SAFE_SESSION_ID_RE.test(sessionId.trim());
}

/**
 * Normalize permission tier to Codex CLI sandbox modes.
 * Never permits danger-full-access or approval bypasses.
 */
export function normalizePermission(permission = 'read-only') {
  if (permission === undefined || permission === null || permission === '') {
    return 'read-only';
  }
  const value = String(permission).trim();
  if (value === 'read-only') return 'read-only';
  if (value === 'workspace-write' || value === 'workspace-exec') return 'workspace-write';
  throw new Error(`Unsupported permission "${value}". Allowed values: read-only, workspace-write.`);
}

export function buildChildEnv(baseEnv = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(baseEnv || {})) {
    if (value === undefined || value === null) continue;
    const upper = key.toUpperCase();
    if (upper === 'CODEX_THREAD_ID' || upper === 'CODEX_SESSION_ID') continue;
    out[key] = String(value);
  }
  out.NO_COLOR = '1';
  return out;
}

function resolveCodexHome({ home = homedir(), env = process.env } = {}) {
  const fromEnv = typeof env?.CODEX_HOME === 'string' ? env.CODEX_HOME.trim() : '';
  return fromEnv || join(home, '.codex');
}

function stripTomlInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && !inDouble && ch === '#') {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function parseTomlStringValue(raw) {
  const clean = stripTomlInlineComment(raw);
  if (clean.length < 2) return '';
  if ((clean.startsWith('"') && clean.endsWith('"')) || (clean.startsWith("'") && clean.endsWith("'"))) {
    return clean.slice(1, -1).trim();
  }
  return '';
}

/**
 * Read only non-sensitive top-level defaults (`model`, `model_reasoning_effort`)
 * from `$CODEX_HOME/config.toml` or `~/.codex/config.toml`.
 */
export function readCodexConfigDefaults({ home = homedir(), env = process.env, existsFn = existsSync, readFileFn = readFileSync } = {}) {
  const codexHome = resolveCodexHome({ home, env });
  const configPath = join(codexHome, 'config.toml');
  const defaults = { model: '', reasoningEffort: '', hasCodexHome: Boolean(existsFn(codexHome)) };
  if (!existsFn(configPath)) return defaults;

  let text = '';
  try {
    text = readFileFn(configPath, 'utf8');
  } catch {
    return defaults;
  }

  let inTopLevel = true;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      inTopLevel = false;
      continue;
    }
    if (!inTopLevel) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = parseTomlStringValue(line.slice(eq + 1));
    if (key === 'model' && isValidCodexModel(val)) {
      defaults.model = val;
    } else if (key === 'model_reasoning_effort' && isValidReasoningEffort(val)) {
      defaults.reasoningEffort = val;
    }
  }
  return defaults;
}

function parseVersionString(stdout, stderr) {
  const combined = `${stdout || ''}\n${stderr || ''}`;
  const firstLine = combined.split(/\r?\n/).map(line => line.trim()).find(Boolean) || '';
  if (!firstLine) return '';
  const match = SEMVER_RE.exec(firstLine);
  return match ? match[0] : firstLine.slice(0, 120);
}

function execProbe(cmd, args, { env = process.env, timeoutMs = PROBE_TIMEOUT_MS, spawnFn = spawn } = {}) {
  return new Promise(resolvePromise => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timer = null;
    let killTimer = null;

    const finish = result => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolvePromise(result);
    };

    let child;
    try {
      child = spawnFn(cmd, args, {
        env: buildChildEnv(env),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false
      });
    } catch (err) {
      finish({ ok: false, exitCode: -1, stdout: '', stderr: '', error: err?.message || String(err) });
      return;
    }

    timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try { child.kill('SIGKILL'); } catch {}
        }
      }, SHUTDOWN_GRACE_MS);
      killTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      if (stdout.length < MAX_PROBE_BYTES) stdout += chunk;
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', chunk => {
      if (stderr.length < MAX_PROBE_BYTES) stderr += chunk;
    });

    child.once('error', err => {
      finish({ ok: false, exitCode: -1, stdout, stderr, error: err?.message || String(err) });
    });
    child.once('close', code => {
      finish({ ok: code === 0, exitCode: code ?? -1, stdout, stderr });
    });
  });
}

function collectCandidatePaths({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  const candidates = [];
  const seen = new Set();
  const push = (p, fromPath = false) => {
    if (!p || typeof p !== 'string') return;
    const trimmed = p.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    candidates.push({ path: trimmed, fromPath });
  };

  if (env.CODEX_PATH) push(env.CODEX_PATH, false);

  const pathEnv = env.PATH || env.Path || '';
  const pathNames = platform === 'win32' ? ['codex.exe', 'codex.cmd', 'codex'] : ['codex'];
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    for (const name of pathNames) {
      push(join(dir, name), true);
    }
  }

  if (platform === 'win32') {
    if (env.APPDATA) {
      push(join(env.APPDATA, 'npm', 'codex.cmd'), false);
      push(join(env.APPDATA, 'npm', 'codex.exe'), false);
    }
    if (env.LOCALAPPDATA) {
      push(join(env.LOCALAPPDATA, 'Programs', 'Codex', 'resources', 'codex.exe'), false);
    }
  } else {
    push('/opt/homebrew/bin/codex', false);
    push('/usr/local/bin/codex', false);
    push(join(home, '.local', 'bin', 'codex'), false);
    push(join(home, '.npm-global', 'bin', 'codex'), false);
    if (platform === 'darwin') {
      push('/Applications/Codex.app/Contents/Resources/codex', false);
    }
  }

  return candidates;
}

export async function detectCodexBinary({
  force = false,
  env = process.env,
  platform = process.platform,
  home = homedir(),
  existsFn = existsSync,
  spawnFn = spawn,
  now = () => Date.now()
} = {}) {
  const cacheKey = `${platform}\0${home}\0${env.CODEX_PATH || ''}\0${env.PATH || env.Path || ''}`;
  if (!force) {
    const cached = binaryCache.get(cacheKey);
    if (cached && now() - cached.at < CODEX_BINARY_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const candidates = collectCandidatePaths({ env, platform, home });
  for (const candidate of candidates) {
    let exists = false;
    try {
      exists = Boolean(existsFn(candidate.path));
    } catch {
      exists = false;
    }
    if (!exists) continue;

    const probe = await execProbe(candidate.path, ['--version'], { env, spawnFn });
    if (probe.ok) {
      const value = {
        available: true,
        path: candidate.path,
        fromPath: candidate.fromPath,
        version: parseVersionString(probe.stdout, probe.stderr) || 'unknown'
      };
      binaryCache.set(cacheKey, { at: now(), value });
      return value;
    }
  }

  const fallback = { available: false, path: '', fromPath: false, version: '' };
  binaryCache.set(cacheKey, { at: now(), value: fallback });
  return fallback;
}

function normalizeModelEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const model = typeof raw.model === 'string' ? raw.model.trim() : (typeof raw.id === 'string' ? raw.id.trim() : '');
  if (!isValidCodexModel(model)) return null;
  const efforts = Array.isArray(raw.supportedReasoningEfforts)
    ? raw.supportedReasoningEfforts
        .map(item => {
          if (typeof item === 'string') return { reasoningEffort: item.trim(), description: '' };
          if (item && typeof item === 'object' && typeof item.reasoningEffort === 'string') {
            return {
              reasoningEffort: item.reasoningEffort.trim(),
              description: typeof item.description === 'string' ? item.description : ''
            };
          }
          return null;
        })
        .filter(item => item && isValidReasoningEffort(item.reasoningEffort))
    : [];

  return {
    model,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : model,
    description: typeof raw.description === 'string' ? raw.description : '',
    isDefault: Boolean(raw.isDefault),
    defaultReasoningEffort: typeof raw.defaultReasoningEffort === 'string' ? raw.defaultReasoningEffort.trim() : '',
    supportedReasoningEfforts: efforts
  };
}

export function queryAppServerCatalog({
  binPath,
  env = process.env,
  spawnFn = spawn,
  timeoutMs = APP_SERVER_TIMEOUT_MS
} = {}) {
  return new Promise(resolvePromise => {
    let settled = false;
    let shuttingDown = false;
    let buf = '';
    let modelsReceived = false;
    let configReceived = false;
    let rawModels = null;
    let rawConfig = null;
    let timeoutTimer = null;
    let graceTimer = null;
    let shutdownTimer = null;
    let killTimer = null;
    let child = null;

    const clearAllTimers = () => {
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
      if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
      if (shutdownTimer) { clearTimeout(shutdownTimer); shutdownTimer = null; }
      if (killTimer && (!child || child.exitCode !== null)) { clearTimeout(killTimer); killTimer = null; }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      const seen = new Set();
      const models = (rawModels || [])
        .map(normalizeModelEntry)
        .filter(entry => {
          if (!entry || seen.has(entry.model)) return false;
          seen.add(entry.model);
          return true;
        });
      resolvePromise({
        ok: Array.isArray(rawModels),
        models,
        config: rawConfig && typeof rawConfig === 'object' ? rawConfig : null
      });
    };

    const forceKill = () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try { child.kill('SIGTERM'); } catch {}
      killTimer = setTimeout(() => {
        killTimer = null;
        if (child && child.exitCode === null && child.signalCode === null) {
          try { child.kill('SIGKILL'); } catch {}
        }
      }, 250);
      killTimer.unref?.();
    };

    const beginShutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
      try { child?.stdin?.end(); } catch {}
      shutdownTimer = setTimeout(() => {
        forceKill();
        finish();
      }, SHUTDOWN_GRACE_MS);
      shutdownTimer.unref?.();
    };

    try {
      child = spawnFn(binPath, ['app-server', '--listen', 'stdio://'], {
        env: buildChildEnv(env),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false
      });
    } catch {
      finish();
      return;
    }

    const safeWrite = obj => {
      try {
        if (child?.stdin && !child.stdin.destroyed && child.stdin.writable) {
          child.stdin.write(JSON.stringify(obj) + '\n');
        }
      } catch {}
    };

    child.stdin?.on('error', () => {});

    timeoutTimer = setTimeout(() => {
      forceKill();
      finish();
    }, timeoutMs);
    timeoutTimer.unref?.();

    const handleLine = line => {
      if (!line || shuttingDown) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.id === 1) {
        if (msg.error) {
          beginShutdown();
          return;
        }
        safeWrite({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
        safeWrite({ jsonrpc: '2.0', id: 2, method: 'model/list', params: { limit: 100, includeHidden: false } });
        safeWrite({ jsonrpc: '2.0', id: 3, method: 'config/read', params: {} });
        return;
      }

      if (msg.id === 2) {
        modelsReceived = true;
        if (!msg.error && msg.result) {
          const list = Array.isArray(msg.result.data)
            ? msg.result.data
            : (Array.isArray(msg.result.models) ? msg.result.models : (Array.isArray(msg.result) ? msg.result : null));
          if (list) rawModels = list;
        }
        if (configReceived) {
          beginShutdown();
        } else {
          graceTimer = setTimeout(() => beginShutdown(), 400);
          graceTimer.unref?.();
        }
        return;
      }

      if (msg.id === 3) {
        configReceived = true;
        if (!msg.error && msg.result && typeof msg.result === 'object') {
          rawConfig = msg.result.config && typeof msg.result.config === 'object' ? msg.result.config : msg.result;
        }
        if (modelsReceived) beginShutdown();
      }
    };

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) handleLine(line.trim());
    });
    child.stderr?.on('data', () => {});
    child.once('error', () => finish());
    child.once('close', () => {
      const trailing = buf.trim();
      if (trailing && !shuttingDown) handleLine(trailing);
      finish();
    });

    safeWrite({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'agy-duo', version: '0.1.0' },
        capabilities: { experimentalApi: true }
      }
    });
  });
}

export async function listCodexStatus({
  force = false,
  env = process.env,
  platform = process.platform,
  home = homedir(),
  existsFn = existsSync,
  readFileFn = readFileSync,
  spawnFn = spawn,
  now = () => Date.now()
} = {}) {
  const binary = await detectCodexBinary({ force, env, platform, home, existsFn, spawnFn, now });
  const configDefaults = readCodexConfigDefaults({ home, env, existsFn, readFileFn });

  if (!binary.available) {
    return {
      available: false,
      path: '',
      version: '',
      hasCodexHome: configDefaults.hasCodexHome,
      catalogSource: 'unavailable',
      defaultModel: configDefaults.model,
      defaultEffort: configDefaults.reasoningEffort,
      models: []
    };
  }

  const cacheKey = `${binary.path}\0${home}\0${env.CODEX_HOME || ''}`;
  if (!force) {
    const cached = catalogCache.get(cacheKey);
    if (cached && now() - cached.at < CODEX_CATALOG_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const rpc = await queryAppServerCatalog({ binPath: binary.path, env, spawnFn });
  const rpcModel = typeof rpc.config?.model === 'string' && isValidCodexModel(rpc.config.model) ? rpc.config.model.trim() : '';
  const rpcEffort = typeof rpc.config?.model_reasoning_effort === 'string' && isValidReasoningEffort(rpc.config.model_reasoning_effort)
    ? rpc.config.model_reasoning_effort.trim()
    : '';
  const defaultEntry = rpc.models.find(m => m.isDefault);

  const result = {
    available: true,
    path: binary.path,
    version: binary.version,
    hasCodexHome: configDefaults.hasCodexHome,
    catalogSource: rpc.ok ? 'app-server' : 'config-fallback',
    defaultModel: rpcModel || configDefaults.model || defaultEntry?.model || '',
    defaultEffort: rpcEffort || configDefaults.reasoningEffort || defaultEntry?.defaultReasoningEffort || '',
    models: rpc.models
  };

  if (rpc.ok) {
    catalogCache.set(cacheKey, { at: now(), value: result });
  }
  return result;
}

export function buildExecArgs({
  cwd,
  permission = 'read-only',
  model = '',
  reasoningEffort = '',
  sessionId = '',
  ephemeral = false,
  platform = process.platform
}) {
  const sandboxMode = normalizePermission(permission);
  const cleanModel = typeof model === 'string' ? model.trim() : '';
  const cleanEffort = typeof reasoningEffort === 'string' ? reasoningEffort.trim() : '';
  const cleanSession = typeof sessionId === 'string' ? sessionId.trim() : '';

  if (cleanModel && !isValidCodexModel(cleanModel)) {
    throw new Error(`Invalid Codex model slug: "${cleanModel}"`);
  }
  if (cleanEffort && !isValidReasoningEffort(cleanEffort)) {
    throw new Error(`Invalid reasoningEffort: "${cleanEffort}"`);
  }
  if (cleanSession && !isValidSessionId(cleanSession)) {
    throw new Error(`Invalid Codex sessionId: "${cleanSession}"`);
  }

  const winArgs = platform === 'win32' ? ['-c', 'windows.sandbox="unelevated"'] : [];
  const modelArgs = cleanModel ? ['-m', cleanModel] : [];
  const effortArgs = cleanEffort ? ['-c', `model_reasoning_effort="${cleanEffort}"`] : [];
  const ephArgs = ephemeral ? ['--ephemeral'] : [];

  if (cleanSession) {
    return [
      'exec', 'resume', '--json', '--skip-git-repo-check',
      '-c', `sandbox_mode="${sandboxMode}"`,
      ...ephArgs,
      ...winArgs,
      ...modelArgs,
      ...effortArgs,
      cleanSession,
      '-'
    ];
  }

  return [
    'exec', '--json', '--skip-git-repo-check',
    '-C', cwd,
    '-s', sandboxMode,
    ...ephArgs,
    ...winArgs,
    ...modelArgs,
    ...effortArgs,
    '-'
  ];
}

function normalizeRelativePath(cwd, rawPath) {
  const p = String(rawPath || '').trim();
  if (!p) return '';
  if (!isAbsolute(p)) return p.replaceAll('\\', '/');
  const absCwd = resolve(cwd);
  const absTarget = resolve(p);
  if (absTarget.startsWith(absCwd)) {
    const rel = absTarget.slice(absCwd.length).replace(/^[/\\]+/, '');
    return (rel || '.').replaceAll('\\', '/');
  }
  return p.replaceAll('\\', '/');
}

function extractItemText(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.text === 'string' && item.text) return item.text;
  if (typeof item.message === 'string' && item.message) return item.message;
  if (Array.isArray(item.content)) {
    return item.content
      .map(part => (part && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

export function parseJsonlEvent(line, state, cwd = process.cwd()) {
  if (!line) return;
  let ev;
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  if (!ev || typeof ev !== 'object') return;
  const evType = ev.type || '';

  if (evType === 'thread.started' && typeof ev.thread_id === 'string' && isValidSessionId(ev.thread_id)) {
    state.sessionId = ev.thread_id.trim();
    return;
  }

  if (evType === 'item.completed' && ev.item && typeof ev.item === 'object') {
    const item = ev.item;
    const itemType = item.type || '';

    if (itemType === 'agent_message') {
      const text = extractItemText(item);
      if (text) state.text = text;
      return;
    }

    if (itemType === 'file_change') {
      const changes = Array.isArray(item.changes) && item.changes.length > 0 ? item.changes : (item.path ? [item] : []);
      for (const ch of changes) {
        const rel = normalizeRelativePath(cwd, ch?.path);
        if (rel && !state.touchedFiles.includes(rel)) {
          state.touchedFiles.push(rel);
        }
      }
      return;
    }

    if (itemType === 'command_execution') {
      const cmd = Array.isArray(item.command) ? item.command.join(' ') : String(item.command || item.cmd || '');
      const exitCode = Number.isInteger(item.exit_code) ? item.exit_code : (Number.isInteger(item.exitCode) ? item.exitCode : 0);
      if (cmd) state.commandsRun.push({ command: cmd.slice(0, 500), exitCode });
      return;
    }

    if (itemType === 'error') {
      const msg = item.message || item.error?.message || (typeof item.error === 'string' ? item.error : '');
      if (msg) state.warnings.push(String(msg));
      return;
    }
  }

  if (evType === 'turn.completed') {
    const rawUsage = ev.usage || ev.token_usage || {};
    state.usage.inputTokens += Math.max(0, Number(rawUsage.input_tokens ?? rawUsage.inputTokens ?? 0) || 0);
    state.usage.cachedInputTokens += Math.max(0, Number(rawUsage.cached_input_tokens ?? rawUsage.cachedInputTokens ?? 0) || 0);
    state.usage.outputTokens += Math.max(0, Number(rawUsage.output_tokens ?? rawUsage.outputTokens ?? 0) || 0);
    const total = Number(rawUsage.total_tokens ?? rawUsage.totalTokens ?? 0)
      || (state.usage.inputTokens + state.usage.outputTokens);
    state.usage.totalTokens = total;
    state.turnCompleted = true;
    return;
  }

  if (evType === 'turn.failed' || evType === 'error') {
    const msg = ev.error?.message || ev.message || (typeof ev.error === 'string' ? ev.error : '');
    if (msg) state.turnError = String(msg);
  }
}

export async function runCodexExec({
  binPath,
  prompt,
  cwd = process.cwd(),
  permission = 'read-only',
  model = '',
  reasoningEffort = '',
  sessionId = '',
  ephemeral = false,
  timeoutMs = 1_800_000,
  idleTimeoutMs = 900_000,
  signal,
  platform = process.platform,
  env = process.env,
  spawnFn = spawn,
  now = () => Date.now()
} = {}) {
  if (!binPath || CONTROL_CHARS_RE.test(binPath)) {
    throw new Error('Codex CLI binary path is required.');
  }
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw new Error('prompt must be a non-empty string.');
  }

  const normalizedPermission = normalizePermission(permission);
  const args = buildExecArgs({
    cwd,
    permission: normalizedPermission,
    model,
    reasoningEffort,
    sessionId,
    ephemeral,
    platform
  });

  const startedAt = now();
  const state = {
    sessionId: sessionId ? sessionId.trim() : '',
    text: '',
    touchedFiles: [],
    commandsRun: [],
    warnings: [],
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 },
    turnCompleted: false,
    turnError: ''
  };

  return await new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(new Error('Operation aborted'));
      return;
    }

    let settled = false;
    let timedOut = false;
    let stalledOut = false;
    let aborted = false;
    let stdoutBuf = '';
    let stderrText = '';
    let totalTimer = null;
    let idleTimer = null;
    let killTimer = null;
    let child = null;

    const cleanup = () => {
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (killTimer) { clearTimeout(killTimer); killTimer = null; }
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };

    const terminate = () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try { child.kill('SIGTERM'); } catch {}
      killTimer = setTimeout(() => {
        killTimer = null;
        if (child && child.exitCode === null && child.signalCode === null) {
          try { child.kill('SIGKILL'); } catch {}
        }
      }, SHUTDOWN_GRACE_MS);
      killTimer.unref?.();
    };

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0) {
        idleTimer = setTimeout(() => {
          stalledOut = true;
          terminate();
        }, idleTimeoutMs);
        idleTimer.unref?.();
      }
    };

    const onAbort = () => {
      aborted = true;
      terminate();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      child = spawnFn(binPath, args, {
        cwd,
        env: buildChildEnv(env),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false
      });
    } catch (err) {
      cleanup();
      rejectPromise(err);
      return;
    }

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      totalTimer = setTimeout(() => {
        timedOut = true;
        terminate();
      }, timeoutMs);
      totalTimer.unref?.();
    }
    resetIdleTimer();

    child.stdin?.on('error', () => {});
    try {
      child.stdin?.write(prompt);
      child.stdin?.end();
    } catch {}

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      resetIdleTimer();
      stdoutBuf += chunk;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) parseJsonlEvent(line.trim(), state, cwd);
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', chunk => {
      resetIdleTimer();
      if (stderrText.length < MAX_STDERR_CHARS) {
        stderrText += chunk.slice(0, MAX_STDERR_CHARS - stderrText.length);
      }
    });

    child.once('error', err => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise({
        ok: false,
        status: 'failed',
        text: state.text,
        sessionId: state.sessionId,
        model: model || '',
        reasoningEffort: reasoningEffort || '',
        permission: normalizedPermission,
        cwd,
        durationMs: Math.max(0, now() - startedAt),
        usage: state.usage,
        touchedFiles: state.touchedFiles,
        commandsRun: state.commandsRun,
        warnings: state.warnings,
        error: err?.message || String(err)
      });
    });

    child.once('close', code => {
      if (settled) return;
      settled = true;
      cleanup();
      if (stdoutBuf.trim()) parseJsonlEvent(stdoutBuf.trim(), state, cwd);

      const durationMs = Math.max(0, now() - startedAt);
      const exitOk = code === 0 && !timedOut && !stalledOut && !aborted;
      const ok = exitOk && !state.turnError;
      let error = '';
      if (aborted) error = 'Codex run aborted.';
      else if (timedOut) error = `Codex run timed out after ${timeoutMs}ms.`;
      else if (stalledOut) error = `Codex run stalled (no output for ${idleTimeoutMs}ms).`;
      else if (state.turnError) error = state.turnError;
      else if (code !== 0) error = stderrText.trim() || `Codex exited with code ${code}.`;

      resolvePromise({
        ok,
        status: ok ? 'completed' : 'failed',
        text: state.text,
        sessionId: state.sessionId,
        model: model || '',
        reasoningEffort: reasoningEffort || '',
        permission: normalizedPermission,
        cwd,
        durationMs,
        usage: state.usage,
        touchedFiles: state.touchedFiles,
        commandsRun: state.commandsRun,
        warnings: state.warnings,
        error
      });
    });
  });
}
