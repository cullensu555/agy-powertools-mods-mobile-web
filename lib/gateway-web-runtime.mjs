import { mkdir, mkdtemp, readFile, writeFile, rename, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import http2 from 'node:http2';
import { Script } from 'node:vm';
import { createWebInternalHost } from './web-internal-host.mjs';
import { publicWebSettings } from './web-ui-settings.mjs';
import { createWebSettingsHandler } from './web-settings-handler.mjs';
import { readWebSearchOptions } from './web-host-handler.mjs';
import { WEB_REQUEST_FIELDS as REQUEST_FIELDS, webSessionView } from './web-session-view.mjs';
import { readWebSubagentIds, webSubagentSummary } from './web-subagent-stats.mjs';
import { searchTranscriptsAsync } from './transcript-search.mjs';
import { loadPowertoolsBridge, buildBridgedMobileBundle } from './powertools-bridge.mjs';
import { pluginPaths } from './plugin-paths.mjs';

const VALID_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value || {}, key)).map(key => [key, value[key]]));

// 只从已登记的网关读目标 main.js，不接受网页指定路径。
export function readGatewayBundle({ port, token, timeoutMs = 20000 }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !token || /[\r\n;]/.test(token)) throw new Error('网关配置无效');
  return new Promise((resolve, reject) => {
    const client = http2.connect(`https://127.0.0.1:${port}`, { rejectUnauthorized: false });
    let settled = false, ended = false, source;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { client.destroy(); } catch { error = new Error(); }
      error ? reject(new Error('无法读取目标网页组件')) : resolve(source);
    };
    const timer = setTimeout(() => finish(new Error()), timeoutMs);
    client.on('error', () => finish(new Error()));
    client.on('close', () => { if (!settled) finish(new Error()); });
    let request;
    try { request = client.request({ ':path': '/main.js', cookie: `agygate=${token}` }); }
    catch { finish(new Error()); return; }
    let status = 0, size = 0, contentLength;
    const chunks = [];
    request.on('response', headers => {
      status = headers[':status'];
      if (headers['content-length'] !== undefined) {
        const value = String(headers['content-length']);
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) { finish(new Error()); return; }
        contentLength = Number(value);
      }
    });
    request.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > 32 * 1024 * 1024) { finish(new Error()); return; }
      chunks.push(chunk);
    });
    request.on('error', () => finish(new Error()));
    request.on('aborted', () => finish(new Error()));
    request.on('end', () => {
      if (settled) return;
      if (status !== 200 || request.rstCode || request.aborted || request.destroyed || client.destroyed || (contentLength !== undefined && size !== contentLength)) {
        finish(new Error()); return;
      }
      try {
        source = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        new Script(source, { filename: 'main.js' });
        ended = true;
      } catch { finish(new Error()); }
    });
    request.on('close', () => finish(!ended || request.rstCode || request.aborted ? new Error() : null));
    try { request.end(); } catch { finish(new Error()); }
  });
}

function createFreeThinkingTranslator(bridge, dataDir) {
  if (!bridge?.createThinkingTranslator) return null;
  const translator = bridge.createThinkingTranslator({ dataDir });
  const aborts = new Map();
  return {
    async translate(request, { signal } = {}) {
      const reqId = typeof request.reqId === 'string' && request.reqId.trim() ? request.reqId.trim() : `tr-${request.id}`;
      const prev = aborts.get(reqId);
      if (prev) { try { prev.abort(); } catch {} aborts.delete(reqId); }
      const ctrl = new AbortController();
      aborts.set(reqId, ctrl);
      const onOuterAbort = () => ctrl.abort();
      signal?.addEventListener('abort', onOuterAbort, { once: true });
      try {
        // 遵守伴生插件安全红线：不读 Powertools 系统钥匙串，仅使用免费翻译通道。
        const res = await translator.translate({
          text: request.text,
          targetLang: request.targetLang || 'zh-CN',
          engine: 'free',
          conversationId: request.conversationId || '',
          contextPrev: request.contextPrev || '',
          useCache: request.useCache !== false,
          signal: ctrl.signal,
        });
        return {
          ok: res?.ok !== false,
          text: typeof res?.text === 'string' ? res.text : '',
          cached: Boolean(res?.cached),
          engineUsed: typeof res?.engine === 'string' && res.engine ? res.engine : 'free',
          ...(res?.skipped ? { skipped: true } : {}),
        };
      } catch (err) {
        if (err?.name === 'AbortError' || ctrl.signal.aborted) {
          return { ok: false, aborted: true, text: '', cached: false, engineUsed: 'free', error: 'Request aborted' };
        }
        return { ok: false, text: '', cached: false, engineUsed: 'free', code: 'translate-failed', error: '翻译失败' };
      } finally {
        signal?.removeEventListener('abort', onOuterAbort);
        if (aborts.get(reqId) === ctrl) aborts.delete(reqId);
      }
    },
    abort(request) {
      const reqId = typeof request?.reqId === 'string' ? request.reqId.trim() : '';
      const ctrl = reqId ? aborts.get(reqId) : null;
      if (ctrl) {
        try { ctrl.abort(); } catch {}
        aborts.delete(reqId);
        return { ok: true, aborted: true };
      }
      return { ok: true, aborted: false };
    },
    flush() {
      try { translator.flushCache?.(); } catch {}
    },
  };
}

function createBridgedLocalHandlers({ bridge, appDataDir, powertoolsDataDir, dataDir, settings }) {
  // 价格与汇率优先只读官方 Powertools 已有缓存，缺失时在自有目录初始化默认存储。
  const pricing = bridge.createPricingStore(powertoolsDataDir || dataDir);
  const fx = bridge.createExchangeRateStore(powertoolsDataDir || dataDir);
  const freeTranslator = createFreeThinkingTranslator(bridge, dataDir);
  return {
    'settings.get'() { return publicWebSettings(settings.get()); },
    'settings.set'(request) { return createWebSettingsHandler(settings)(request); },
    'proxy.status'() { return { enabled: false, active: false, source: 'web-readonly' }; },
    state(request) {
      const parsed = bridge.parseSessionData(request.conversationId, { appDataDir, includeSessions: false, strict: true });
      if (parsed.conversationId !== request.conversationId) throw new Error('指定会话不存在');
      const value = bridge.pricedSession(parsed, pricing.get().rates, settings.get());
      const fxRates = fx.getRates();
      return {
        ...pick(value, ['conversationId', 'modelName', 'contextWindow', 'telemetry', 'costUsd', 'cacheSavingsUsd', 'modelBreakdown']),
        settings: publicWebSettings(settings.get()),
        fxRate: fxRates.CNY, fxRates,
        ...webSessionView(value, Date.now(), request),
        errors: [], sessions: [], privacyMode: true,
      };
    },
    'subagents.stats'(request) {
      const ids = readWebSubagentIds(request);
      const rates = pricing.get().rates;
      const pricingMode = settings.get().pricingMode || 'standard';
      const items = {};
      for (const id of ids) {
        try {
          const parsed = bridge.parseSessionData(id, { appDataDir, includeSessions: false, strict: true });
          const summary = webSubagentSummary(parsed, id, rates, {
            pricingMode,
            summarizeSubagentSession: bridge.summarizeSubagentSession,
            shortSubagentModel: bridge.shortSubagentModel,
          });
          if (summary) Object.defineProperty(items, id, { value: summary, enumerable: true });
        } catch {}
      }
      return { items };
    },
    dashboard() {
      const value = bridge.usageDashboard(appDataDir);
      const prices = pricing.get();
      const fxRates = fx.getRates();
      const mode = settings.get().pricingMode || 'standard';
      const requests = (value.requests || []).slice(0, 500).map(item => pick({ ...item, costUsd: bridge.estimateCost(item, prices.rates, { pricingMode: mode }) }, REQUEST_FIELDS));
      return {
        ...pick(value, ['totalRequests', 'totalErrors', 'days', 'updatedAtMs']),
        requests, errors: [], pricing: { ...prices, mode },
        fxRate: fxRates.CNY, fxRates,
        truncated: (value.requests || []).length > requests.length,
        isRemoteSsh: false, accountEmails: [], devices: [], privacyMode: true,
      };
    },
    async 'sessions.search'(request) {
      const { query, ...options } = readWebSearchOptions(request);
      const result = await searchTranscriptsAsync(query, { ...options, appDataDir, maxConversations: 100, maxFileBytes: 1024 * 1024, tailBytes: 512 * 1024 });
      const results = (result.results || []).slice(0, options.maxResults);
      return {
        ...pick(result, ['query', 'scope', 'scannedConversations', 'truncated']),
        truncated: result.truncated === true || (result.results || []).length > results.length,
        results: results.map(item => pick(item, ['conversationId', 'fallbackTitle', 'turnNumber', 'stepIndexStart', 'stepIndex', 'kind', 'snippet', 'matchIndex', 'matchLength', 'timestampMs'])),
      };
    },
    'i18n.pack'(request) {
      if (!bridge.getLocalePack || !bridge.supportedLanguages.includes(request.language)) throw new Error('不支持此语言');
      return { pack: bridge.getLocalePack(request.language), custom: {} };
    },
    async 'beta.translateThinking'(request, ctx) {
      if (settings.get().betaThinkingTranslate !== true) {
        return { ok: false, text: '', cached: false, engineUsed: '', code: 'disabled', error: '思维过程翻译未启用' };
      }
      if (!freeTranslator) {
        return { ok: false, text: '', cached: false, engineUsed: '', code: 'unavailable', error: '思维过程翻译暂不可用' };
      }
      return freeTranslator.translate(request, ctx);
    },
    async 'beta.abortTranslate'(request) {
      return freeTranslator ? freeTranslator.abort(request) : { ok: true, aborted: false };
    },
    _flush() { freeTranslator?.flush(); },
  };
}

function createBridgedRemoteHandlers({ bridge, target, remote, powertoolsDataDir, dataDir, settings }) {
  const host = bridge.validateSshDestination ? bridge.validateSshDestination(target) : target;
  const pricing = bridge.createPricingStore(powertoolsDataDir || dataDir);
  const fx = bridge.createExchangeRateStore(powertoolsDataDir || dataDir);
  const freeTranslator = createFreeThinkingTranslator(bridge, dataDir);
  const webSettings = () => publicWebSettings({ ...settings.get(), ...(typeof remote.subagents === 'function' ? {} : { subagentTelemetry: false }) });
  const call = async (method, params) => {
    try { return await remote[method](host, params); }
    catch { throw new Error('SSH 远端数据读取失败'); }
  };
  return {
    'settings.get'() { return webSettings(); },
    async 'settings.set'(request) {
      await createWebSettingsHandler(settings)(request);
      return webSettings();
    },
    'proxy.status'() { return { enabled: false, active: false, source: 'web-readonly' }; },
    async state(request) {
      const conversationId = request?.conversationId;
      if (typeof conversationId !== 'string' || !VALID_ID.test(conversationId)) throw new Error('无效的会话标识');
      const parsed = await call('state', { conversationId });
      if (parsed?.conversationId !== conversationId) throw new Error('指定会话不存在');
      const value = bridge.pricedSession(parsed, pricing.get().rates, settings.get());
      const fxRates = fx.getRates();
      return {
        ...pick(value, ['conversationId', 'modelName', 'contextWindow', 'telemetry', 'costUsd', 'cacheSavingsUsd', 'modelBreakdown']),
        settings: webSettings(),
        fxRate: fxRates.CNY, fxRates,
        ...webSessionView(value, Date.now(), request),
        errors: [], sessions: [], privacyMode: true,
      };
    },
    async 'subagents.stats'(request) {
      const ids = readWebSubagentIds(request);
      if (typeof remote.subagents !== 'function') throw new Error('SSH 远端不支持子代理统计');
      if (!ids.length) return { items: {} };
      const result = await call('subagents', { conversationIds: ids });
      const sessions = result?.sessions;
      if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) throw new Error('SSH 远端子代理数据无效');
      const rates = pricing.get().rates;
      const pricingMode = settings.get().pricingMode || 'standard';
      const items = {};
      for (const id of ids) {
        if (!Object.hasOwn(sessions, id)) continue;
        const summary = webSubagentSummary(sessions[id], id, rates, {
          pricingMode,
          summarizeSubagentSession: bridge.summarizeSubagentSession,
          shortSubagentModel: bridge.shortSubagentModel,
        });
        if (summary) Object.defineProperty(items, id, { value: summary, enumerable: true });
      }
      return { items };
    },
    async dashboard() {
      const value = await call('dashboard', {});
      const prices = pricing.get();
      const fxRates = fx.getRates();
      const mode = settings.get().pricingMode || 'standard';
      const requests = (value.requests || []).slice(0, 500).map(item => pick({ ...item, costUsd: bridge.estimateCost(item, prices.rates, { pricingMode: mode }) }, REQUEST_FIELDS));
      return {
        ...pick(value, ['totalRequests', 'totalErrors', 'days', 'updatedAtMs']),
        requests, errors: [], pricing: { ...prices, mode },
        fxRate: fxRates.CNY, fxRates,
        truncated: (value.requests || []).length > requests.length,
        isRemoteSsh: true, accountEmails: [], devices: [], privacyMode: true,
      };
    },
    async 'sessions.search'(request) {
      const options = readWebSearchOptions(request);
      if (typeof remote.search !== 'function') {
        return {
          query: options.query,
          scope: options.scope,
          scannedConversations: 0,
          truncated: false,
          results: [],
        };
      }
      const result = await call('search', options);
      const results = (result.results || []).slice(0, options.maxResults);
      return {
        ...pick(result, ['query', 'scope', 'scannedConversations', 'truncated']),
        truncated: result.truncated === true || (result.results || []).length > results.length,
        results: results.map(item => pick(item, ['conversationId', 'fallbackTitle', 'turnNumber', 'stepIndexStart', 'stepIndex', 'kind', 'snippet', 'matchIndex', 'matchLength', 'timestampMs'])),
      };
    },
    'i18n.pack'(request) {
      if (!bridge.getLocalePack || !bridge.supportedLanguages.includes(request?.language)) throw new Error('不支持此语言');
      return { pack: bridge.getLocalePack(request.language), custom: {} };
    },
    async 'beta.translateThinking'(request, ctx) {
      if (settings.get().betaThinkingTranslate !== true) {
        return { ok: false, text: '', cached: false, engineUsed: '', code: 'disabled', error: '思维过程翻译未启用' };
      }
      if (!freeTranslator) {
        return { ok: false, text: '', cached: false, engineUsed: '', code: 'unavailable', error: '思维过程翻译暂不可用' };
      }
      return freeTranslator.translate(request, ctx);
    },
    async 'beta.abortTranslate'(request) {
      return freeTranslator ? freeTranslator.abort(request) : { ok: true, aborted: false };
    },
    _flush() { freeTranslator?.flush(); },
  };
}

export function createGatewayWebRuntime({
  home,
  dataDir,
  assetDir,
  appDataDir,
  powertoolsDataDir,
  settings,
  pluginSettings,
  controller,
  fetchBundle = readGatewayBundle,
  loadBridge = () => loadPowertoolsBridge({ home }),
  createInternalHost = createWebInternalHost,
}) {
  const paths = pluginPaths(home);
  const resolvedDataDir = dataDir || paths.dataDir;
  const resolvedAssetDir = assetDir || paths.webAssetDir;
  const resolvedAppDataDir = appDataDir || paths.appDataDir;
  const resolvedPowertoolsDataDir = powertoolsDataDir || paths.powertoolsDataDir;

  let stopped = false, host = null, active = false, pending = null, stopping = null;
  let hostDirectory = null, hostConfig = null, localHandlers = null, webRemote = null;
  let bridge = { available: false, mode: 'standalone', version: '', reason: 'not-loaded' };
  const stamps = new Map();
  const remoteHandlers = new Map();
  const configPath = join(resolvedDataDir, 'web-host.json');
  const gatewayConfigPath = join(paths.home, '.agyhub', 'config.json');

  const cleanupAssets = async () => {
    stamps.clear();
    for (const scope of ['web', 'ssh_web']) {
      await unlink(join(resolvedAssetDir, `powertools-${scope}.js`)).catch(() => {});
    }
  };

  const publish = async (destination, source) => {
    if (stopped) return false;
    const temporary = destination + '.' + randomBytes(8).toString('hex') + '.tmp';
    try {
      await writeFile(temporary, source, { mode: 0o600, flag: 'wx' });
      if (stopped) return false;
      await rename(temporary, destination);
      return true;
    } finally { await unlink(temporary).catch(() => {}); }
  };

  const handlersForScope = async scope => {
    if (stopped || !active || !bridge?.available) throw new Error('网页宿主已停用');
    if (scope === 'web') {
      localHandlers ??= createBridgedLocalHandlers({
        bridge,
        appDataDir: resolvedAppDataDir,
        powertoolsDataDir: resolvedPowertoolsDataDir,
        dataDir: resolvedDataDir,
        settings,
      });
      return localHandlers;
    }
    if (scope !== 'ssh_web') throw new Error('网页范围无效');
    if (!bridge.createRemoteTelemetryBridge) throw new Error('当前 Powertools 版本不支持 SSH 远端桥接');
    const status = await controller({ method: 'gateway.status' });
    if (stopped || !active) throw new Error('网页宿主已停用');
    const target = status?.ssh_web?.target;
    if (!status?.ssh_web?.running || typeof target !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(target)) throw new Error('SSH 网页尚未连接');
    if (!remoteHandlers.has(target)) {
      remoteHandlers.clear();
      webRemote ??= bridge.createRemoteTelemetryBridge({ connectTimeoutMs: 10000, requestTimeoutMs: 25000 });
      remoteHandlers.set(target, createBridgedRemoteHandlers({
        bridge,
        target,
        remote: webRemote,
        powertoolsDataDir: resolvedPowertoolsDataDir,
        dataDir: resolvedDataDir,
        settings,
      }));
    }
    return remoteHandlers.get(target);
  };

  const ensureHost = async () => {
    if (host || stopped) return;
    const directory = await mkdtemp(join(tmpdir(), 'ptmw-'));
    let next;
    try {
      if (stopped) return;
      const socketPath = join(directory, 'host.sock');
      const internalKey = randomBytes(32).toString('hex');
      next = createInternalHost({ socketPath, internalKey, handlersForScope });
      await next.start();
      if (stopped) return;
      await mkdir(resolvedDataDir, { recursive: true, mode: 0o700 });
      const source = JSON.stringify({ socketPath, key: internalKey });
      if (!await publish(configPath, source)) return;
      host = next; hostDirectory = directory; hostConfig = source;
    } finally {
      if (host !== next || !next) {
        try { await next?.stop(); }
        finally { await rmdir(directory).catch(() => {}); }
      }
    }
  };

  const runTick = async () => {
    const enabled = pluginSettings ? pluginSettings.get().powertoolsBridgeEnabled !== false : true;
    if (!enabled) {
      bridge = { available: false, mode: 'disabled', version: bridge.version || '', reason: 'disabled-by-user' };
      await cleanupAssets();
      return;
    }

    const nextBridge = await loadBridge();
    if (stopped) return;
    if (nextBridge.cacheBust !== bridge.cacheBust || nextBridge.available !== bridge.available) {
      localHandlers?._flush?.();
      localHandlers = null;
      remoteHandlers.clear();
      stamps.clear();
    }
    bridge = nextBridge;
    if (!bridge.available) {
      await cleanupAssets();
      return;
    }

    const state = await controller({ method: 'gateway.status' });
    if (stopped || !state?.available || state.legacyActive) return;
    for (const scope of ['web', 'ssh_web']) if (!state[scope]?.running) stamps.delete(scope);
    if (!state.web?.running && !state.ssh_web?.running) return;

    await ensureHost();
    if (stopped) return;
    const config = JSON.parse(await readFile(gatewayConfigPath, 'utf8'));
    if (stopped) return;
    await mkdir(resolvedAssetDir, { recursive: true, mode: 0o700 });
    const codeHash = `${bridge.version}:${bridge.nativeBundleHash()}`;
    const upstreamPort = (await readFile(join(paths.home, '.agyhub', 'run', 'upstream'), 'utf8').catch(() => '')).trim();
    if (stopped) return;

    for (const scope of ['web', 'ssh_web']) {
      if (stopped) return;
      const item = state[scope];
      if (!item?.running) continue;
      const uiSettings = publicWebSettings(settings.get());
      const stamp = JSON.stringify([item.port, item.target, scope === 'web' ? upstreamPort : '', config.token, uiSettings, codeHash]);
      if (stamps.get(scope) === stamp) continue;
      try {
        const targetBundleSource = await fetchBundle({
          port: item.port,
          token: config.token,
          ...(scope === 'ssh_web' ? { timeoutMs: 60000 } : {}),
        });
        if (stopped) return;
        const built = buildBridgedMobileBundle({
          bridge,
          origin: 'https://powertools.invalid',
          scope,
          targetBundleSource,
          settings: uiSettings,
          dataDir: resolvedPowertoolsDataDir,
        });
        if (stopped) return;
        const source = built.source.replaceAll('location.origin==="https://powertools.invalid"', 'location.protocol==="https:"');
        if (await publish(join(resolvedAssetDir, `powertools-${scope}.js`), source)) stamps.set(scope, stamp);
      } catch {
        // 单次构建失败保持降级，不打断局域网主网关。
      }
    }
  };

  return {
    tick() {
      if (stopped || !active) return Promise.resolve();
      if (pending) return pending;
      pending = runTick().finally(() => { pending = null; });
      return pending;
    },
    enable() { if (!stopped) active = true; },
    stop() {
      if (stopping) return stopping;
      stopped = true; active = false;
      stopping = (async () => {
        await pending?.catch(() => {});
        try {
          localHandlers?._flush?.();
          try { await host?.stop(); }
          finally { await webRemote?.close?.().catch?.(() => {}); }
        } finally {
          webRemote = null;
          host = null;
          if (hostConfig && await readFile(configPath, 'utf8').catch(() => null) === hostConfig) {
            await unlink(configPath).catch(() => {});
          }
          if (hostDirectory) await rmdir(hostDirectory).catch(() => {});
          stamps.clear();
          remoteHandlers.clear();
          localHandlers = null;
        }
      })();
      return stopping;
    },
    status() {
      return {
        active,
        stopped,
        busy: !!pending,
        hostReady: !!host,
        scopes: [...stamps.keys()],
        bridge: {
          available: Boolean(bridge?.available),
          mode: bridge?.mode || 'standalone',
          version: bridge?.version || '',
          reason: bridge?.reason || '',
        },
      };
    },
  };
}
