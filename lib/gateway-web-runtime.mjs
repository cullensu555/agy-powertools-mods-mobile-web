import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile, rename, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import http2 from 'node:http2';
import { Script } from 'node:vm';
import { createWebInternalHost } from './web-internal-host.mjs';
import { publicWebSettings } from './web-ui-settings.mjs';
import { createWebSettingsHandler } from './web-settings-handler.mjs';
import { readWebSearchOptions } from './web-host-handler.mjs';
import { DASHBOARD_REQUEST_FIELDS, webSessionView } from './web-session-view.mjs';
import { readWebSubagentIds, webSubagentSummary } from './web-subagent-stats.mjs';
import { searchTranscriptsAsync } from './transcript-search.mjs';
import { discoverPowertools, loadPowertoolsBridge, buildBridgedMobileBundle, readCustomCssReadOnly } from './powertools-bridge.mjs';
import { pluginPaths } from './plugin-paths.mjs';

const VALID_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const COMPACT_DASHBOARD_MIN_ROWS = 250;
const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value || {}, key)).map(key => [key, value[key]]));

function readJsonReadOnly(filePath) {
  try {
    if (!filePath || !existsSync(filePath)) return null;
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
}

function readDesktopDataSourceOptions(powertoolsDataDir, currentSettings = {}) {
  const desktop = readJsonReadOnly(powertoolsDataDir ? join(powertoolsDataDir, 'settings.json') : '') || {};
  const includeCli = typeof currentSettings?.includeCliUsage === 'boolean'
    ? currentSettings.includeCliUsage
    : desktop.includeCliUsage !== false;
  const includeT3Acp = desktop.includeT3Acp === true;
  const includeOrcaAcp = desktop.includeOrcaAcp === true;
  const includeExternalAcp = desktop.includeExternalAcp === true;
  const extraAcpDirs = Array.isArray(desktop.extraAcpDirs) ? desktop.extraAcpDirs : [];
  const disabledAcpSourceIds = Array.isArray(desktop.disabledAcpSourceIds) ? desktop.disabledAcpSourceIds : [];
  return {
    includeCli,
    ...(includeT3Acp ? { includeT3Acp: true } : {}),
    ...(includeOrcaAcp ? { includeOrcaAcp: true } : {}),
    ...(includeExternalAcp ? { includeExternalAcp: true } : {}),
    ...(extraAcpDirs.length ? { extraAcpDirs } : {}),
    ...(disabledAcpSourceIds.length ? { disabledAcpSourceIds } : {}),
  };
}

/**
 * 纯只读读取官方 Powertools 的额度样本、快照与账号时间线（仅调用只读查询方法，绝不写盘）。
 */
function createReadOnlyQuotaReader(bridge, powertoolsDataDir) {
  const empty = {
    samples: () => [],
    allBurnHistory: () => ({}),
    snapshots: () => ({}),
    timeline: () => [],
    accounts: () => [],
    emailAt: () => '',
  };
  if (!bridge?.createQuotaTracker || !powertoolsDataDir) return empty;
  const watched = ['quota-samples.json', 'quota-snapshots.json', 'account-timeline.json'];
  let cachedStamp = '';
  let tracker = null;
  const fileStamp = () => watched.map(name => {
    try {
      const st = statSync(join(powertoolsDataDir, name));
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return '0:0';
    }
  }).join('|');
  const current = () => {
    const stamp = fileStamp();
    if (!tracker || stamp !== cachedStamp) {
      try {
        tracker = bridge.createQuotaTracker(powertoolsDataDir);
        cachedStamp = stamp;
      } catch {
        tracker = null;
      }
    }
    return tracker;
  };
  return {
    samples(email = '') { try { return current()?.samples?.(email) || []; } catch { return []; } },
    allBurnHistory() { try { return current()?.allBurnHistory?.() || {}; } catch { return {}; } },
    snapshots() { try { return current()?.snapshots?.() || {}; } catch { return {}; } },
    timeline() { try { return current()?.timeline?.() || []; } catch { return []; } },
    accounts() { try { return current()?.accounts?.() || []; } catch { return []; } },
    emailAt(ts) { try { return current()?.emailAt?.(ts) || ''; } catch { return ''; } },
  };
}

function buildStateReply({ bridge, value, fxRates, uiSettings, request }) {
  const hasExplicitRange = Boolean(
    request && (Object.hasOwn(request, 'turnRange') || Object.hasOwn(request, 'requestRange') || Object.hasOwn(request, 'turnStepIndex'))
  );
  if (!hasExplicitRange && typeof bridge.compactStateForRenderer === 'function') {
    const compacted = bridge.compactStateForRenderer({ ...value, fxRate: fxRates.CNY, fxRates });
    if (compacted?.progress?.status === 'running' && Number.isFinite(compacted.progress.phaseElapsedMs)) {
      compacted.progress = { ...compacted.progress, phaseStartedAtMs: Date.now() - compacted.progress.phaseElapsedMs };
    }
    return {
      ...compacted,
      settings: uiSettings,
      fxRate: fxRates.CNY,
      fxRates,
      sessions: [],
    };
  }
  return {
    ...pick(value, ['conversationId', 'modelName', 'contextWindow', 'telemetry', 'costUsd', 'cacheSavingsUsd', 'modelBreakdown']),
    settings: uiSettings,
    fxRate: fxRates.CNY,
    fxRates,
    ...webSessionView(value, Date.now(), request),
    errors: Array.isArray(value.errors) ? value.errors : [],
    sessions: [],
  };
}

function buildCustomCssReply({ bridge, powertoolsDataDir, settings, request }) {
  const cur = settings.get();
  const activeTheme = typeof cur.customCssTheme === 'string' && cur.customCssTheme ? cur.customCssTheme : 'default';
  const targetId = typeof request?.themeId === 'string' && request.themeId ? request.themeId : activeTheme;
  const loaded = readCustomCssReadOnly({
    dataDir: powertoolsDataDir,
    themeId: targetId,
    builtinThemes: bridge.builtinCssThemes,
  });
  let themes = [];
  if (typeof bridge.resolveCustomCssTheme === 'function' && powertoolsDataDir) {
    try {
      const resolved = bridge.resolveCustomCssTheme(powertoolsDataDir, targetId);
      if (Array.isArray(resolved?.themes)) {
        themes = resolved.themes.map(item => pick(item, ['id', 'name', 'builtin', 'description']));
      }
    } catch {}
  }
  const enabled = cur.customCssEnabled === true;
  return {
    themeId: loaded.themeId,
    css: loaded.css,
    modified: false,
    themes,
    activeTheme,
    isActiveTheme: loaded.themeId === activeTheme,
    enabled,
    active: enabled && Boolean(loaded.css.trim()),
    revision: 1,
  };
}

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

function createDashboardResponder({ bridge, pricing, fx, settings, quotaReader, isRemoteSsh }) {
  let dataVersion = 0;
  let cached = null;

  return function respond({ value, request = {}, sourceFingerprint = '' }) {
    const force = request?.force === true;
    const prices = pricing.get();
    const fxRates = fx.getRates();
    const mode = settings.get().pricingMode || 'standard';
    const activeEmail = typeof request?.accountKey === 'string' ? request.accountKey.trim().toLowerCase() : '';
    const timeline = isRemoteSsh
      ? (Array.isArray(value?.remoteAccountTimeline) ? value.remoteAccountTimeline : [])
      : quotaReader.timeline();
    const dateKey = new Date().toISOString().slice(0, 10);
    const ratesSame = cached && (cached.rates === prices.rates || cached.ratesFingerprint === JSON.stringify(prices.rates));
    const fingerprint = JSON.stringify([mode, dateKey, sourceFingerprint, timeline]);

    if (
      force ||
      !cached ||
      cached.requestSource !== value?.requests ||
      cached.errorSource !== value?.errors ||
      !ratesSame ||
      cached.fingerprint !== fingerprint
    ) {
      const annotate = item => {
        if (!item || typeof item !== 'object') return item;
        if (isRemoteSsh || item.isRemotePeer) return item;
        if (item.accountEmail || item.unattributedExternal || item.source === 't3' || item.source === 'orca' || item.source === 'acp') {
          return item;
        }
        const resolved = quotaReader.emailAt(item.timestampMs);
        return resolved ? { ...item, accountEmail: resolved } : item;
      };
      const rawRequests = Array.isArray(value?.requests) ? value.requests : [];
      const rawErrors = Array.isArray(value?.errors) ? value.errors : [];
      const requests = rawRequests.map(item => {
        const annotated = annotate(item);
        const costUsd = annotated?.costUsd !== undefined
          ? annotated.costUsd
          : bridge.estimateCost(annotated, prices.rates, { pricingMode: mode });
        return pick({ ...annotated, costUsd }, DASHBOARD_REQUEST_FIELDS);
      });
      const errors = rawErrors.map(item => pick(annotate(item), DASHBOARD_REQUEST_FIELDS));
      const accountEmails = [
        ...new Set([
          ...(isRemoteSsh ? [] : quotaReader.accounts()),
          ...requests.map(r => r.accountEmail).filter(Boolean),
        ]),
      ];
      cached = {
        version: ++dataVersion,
        requestSource: value?.requests,
        errorSource: value?.errors,
        rates: prices.rates,
        ratesFingerprint: JSON.stringify(prices.rates),
        fingerprint,
        requests,
        errors,
        accountEmails,
        days: Array.isArray(value?.days) ? value.days : [],
        compactRequests: null,
        compactErrors: null,
      };
    }

    const reuseClientRows = !force && Number.isInteger(request?.knownDataVersion) && request.knownDataVersion === cached.version;
    const canCompact = typeof bridge.encodeCompactRows === 'function';
    const useCompactRequests = !reuseClientRows && request?.compactRows === true && canCompact && cached.requests.length >= COMPACT_DASHBOARD_MIN_ROWS;
    const useCompactErrors = !reuseClientRows && request?.compactRows === true && canCompact && cached.errors.length >= COMPACT_DASHBOARD_MIN_ROWS;
    if (useCompactRequests && !cached.compactRequests) cached.compactRequests = bridge.encodeCompactRows(cached.requests);
    if (useCompactErrors && !cached.compactErrors) cached.compactErrors = bridge.encodeCompactRows(cached.errors);

    const accountSwitchTimestamps = typeof bridge.extractAccountSwitchTimestamps === 'function'
      ? bridge.extractAccountSwitchTimestamps(timeline)
      : [];

    return {
      ...pick(value, ['totalRequests', 'totalErrors', 'updatedAtMs']),
      totalRequests: value?.totalRequests ?? cached.requests.length,
      totalErrors: value?.totalErrors ?? cached.errors.length,
      pricing: { ...prices, mode },
      fxRate: fxRates.CNY,
      fxRates,
      dataVersion: cached.version,
      quotaSamples: isRemoteSsh ? [] : quotaReader.samples(activeEmail),
      quotaHistory: isRemoteSsh ? {} : quotaReader.allBurnHistory(),
      quotaSnapshots: isRemoteSsh ? {} : quotaReader.snapshots(),
      accountSwitchTimestamps,
      activeAccountEmail: activeEmail,
      devices: Array.isArray(value?.devices) ? value.devices : [],
      localDevice: value?.localDevice || null,
      syncStatus: value?.syncStatus || null,
      truncated: false,
      isRemoteSsh: Boolean(isRemoteSsh),
      ...(reuseClientRows
        ? { unchanged: true }
        : {
            accountEmails: cached.accountEmails,
            ...(useCompactRequests ? { compactRequests: cached.compactRequests } : { requests: cached.requests }),
            ...(useCompactErrors ? { compactErrors: cached.compactErrors } : { errors: cached.errors }),
            days: cached.days,
          }),
    };
  };
}

function readAiProvidersMetadataReadOnly(powertoolsDataDir) {
  // 遵守 COMPANION_PLUGINS.md 凭据红线：仅只读 ai-providers.json 非敏感元数据，严禁读系统钥匙串或透传 apiKey。
  const raw = readJsonReadOnly(powertoolsDataDir ? join(powertoolsDataDir, 'ai-providers.json') : '');
  const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.providers) ? raw.providers : []);
  const SAFE_PROVIDER_FIELDS = ['id', 'name', 'protocol', 'baseUrl', 'models', 'modelMeta', 'createdAt', 'updatedAt'];
  return list
    .filter(item => item && typeof item === 'object' && !Array.isArray(item))
    .map(item => ({
      ...pick(item, SAFE_PROVIDER_FIELDS),
      hasApiKey: Boolean(item.hasApiKey || (typeof item.apiKey === 'string' && item.apiKey.trim().length > 0)),
    }));
}

function buildModsListReply({ bridge, home }) {
  if (typeof bridge.listCompanionMods === 'function') {
    try {
      return bridge.listCompanionMods({ home, pluginDir: bridge.root });
    } catch {}
  }
  return { ok: true, mods: [], skipped: [], counts: { total: 0, installed: 0, curated: 0 } };
}

function buildAcpSourcesReply({ bridge, appDataDir, powertoolsDataDir, request }) {
  if (typeof bridge.discoverExternalAcpSources !== 'function' || !appDataDir) {
    return { sources: [] };
  }
  const desktop = readJsonReadOnly(powertoolsDataDir ? join(powertoolsDataDir, 'settings.json') : '') || {};
  const force = request?.force === true;
  const includeExt = desktop.includeExternalAcp === true;
  const shouldScan = includeExt || force;
  try {
    const sources = bridge.discoverExternalAcpSources(appDataDir, {
      includeExternalAcp: includeExt || force,
      includeT3Acp: desktop.includeT3Acp === true || includeExt || force,
      includeOrcaAcp: desktop.includeOrcaAcp === true || includeExt || force,
      extraAcpDirs: Array.isArray(desktop.extraAcpDirs) ? desktop.extraAcpDirs : [],
      disabledAcpSourceIds: Array.isArray(desktop.disabledAcpSourceIds) ? desktop.disabledAcpSourceIds : [],
      scanProcesses: shouldScan,
      forceProcessScan: force,
      force,
    });
    return { sources: Array.isArray(sources) ? sources : [] };
  } catch {
    return { sources: [] };
  }
}

function createBridgedLocalHandlers({ bridge, home, appDataDir, powertoolsDataDir, dataDir, settings }) {
  // 价格、汇率与额度样本均只读官方 Powertools 已有缓存，绝不写回 Powertools 目录。
  const pricing = bridge.createPricingStore(powertoolsDataDir || dataDir);
  const fx = bridge.createExchangeRateStore(powertoolsDataDir || dataDir);
  const quotaReader = createReadOnlyQuotaReader(bridge, powertoolsDataDir);
  const freeTranslator = createFreeThinkingTranslator(bridge, dataDir);
  const respondDashboard = createDashboardResponder({ bridge, pricing, fx, settings, quotaReader, isRemoteSsh: false });
  return {
    'settings.get'() { return publicWebSettings(settings.get()); },
    'settings.set'(request) { return createWebSettingsHandler(settings)(request); },
    'settings.reset'() {
      return typeof settings.reset === 'function'
        ? publicWebSettings(settings.reset())
        : publicWebSettings(settings.get());
    },
    'proxy.status'() { return { enabled: false, active: false, source: 'web-readonly' }; },
    state(request) {
      const parsed = bridge.parseSessionData(request.conversationId, { appDataDir, includeSessions: false, strict: true });
      if (parsed.conversationId !== request.conversationId) throw new Error('指定会话不存在');
      const curSettings = settings.get();
      const value = bridge.pricedSession(parsed, pricing.get().rates, curSettings);
      const fxRates = fx.getRates();
      return buildStateReply({
        bridge,
        value,
        fxRates,
        uiSettings: publicWebSettings(curSettings),
        request,
      });
    },
    'turn.toolDetails'(request) {
      if (typeof bridge.parseTurnToolDetails !== 'function') {
        return { conversationId: request.conversationId, stepIndexStart: request.stepIndexStart, toolCalls: [], toolGroups: [], toolCount: 0 };
      }
      return bridge.parseTurnToolDetails(request.conversationId, request.stepIndexStart, { appDataDir });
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
    dashboard(request = {}) {
      const force = request?.force === true;
      const sourceOpts = readDesktopDataSourceOptions(powertoolsDataDir, settings.get());
      const value = bridge.usageDashboard(appDataDir, {
        ...sourceOpts,
        force,
        refreshActive: force,
      });
      return respondDashboard({
        value,
        request,
        sourceFingerprint: JSON.stringify(sourceOpts),
      });
    },
    'quota.history'() {
      return {
        history: quotaReader.allBurnHistory(),
        snapshots: quotaReader.snapshots(),
      };
    },
    'customCss.get'(request = {}) {
      return buildCustomCssReply({ bridge, powertoolsDataDir, settings, request });
    },
    'mods.list'() {
      return buildModsListReply({ bridge, home });
    },
    'acpSources.list'(request = {}) {
      return buildAcpSourcesReply({ bridge, appDataDir, powertoolsDataDir, request });
    },
    'beta.providersList'() {
      return { ok: true, providers: readAiProvidersMetadataReadOnly(powertoolsDataDir) };
    },
    'update.status'() {
      return { status: 'idle', currentVersion: bridge.version || '' };
    },
    async 'sessions.search'(request) {
      const { query, ...options } = readWebSearchOptions(request);
      const result = await searchTranscriptsAsync(query, {
        ...options,
        appDataDir,
        maxConversations: 500,
        maxFileBytes: 4 * 1024 * 1024,
        tailBytes: 1024 * 1024,
      });
      const results = (result.results || []).slice(0, options.maxResults);
      return {
        ...pick(result, ['query', 'scope', 'scannedConversations', 'truncated']),
        truncated: result.truncated === true || (result.results || []).length > results.length,
        results: results.map(item => pick(item, ['conversationId', 'fallbackTitle', 'turnNumber', 'stepIndexStart', 'stepIndex', 'kind', 'snippet', 'matchIndex', 'matchLength', 'timestampMs'])),
      };
    },
    'i18n.pack'(request) {
      if (!bridge.getLocalePack || !bridge.supportedLanguages.includes(request.language)) throw new Error('不支持此语言');
      let custom = [];
      if (typeof bridge.loadCustomI18n === 'function' && powertoolsDataDir) {
        try { custom = bridge.loadCustomI18n(powertoolsDataDir, request.language, { onWarn: () => {} }); } catch {}
      }
      return { pack: bridge.getLocalePack(request.language), custom };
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

function createBridgedRemoteHandlers({ bridge, home, target, remote, powertoolsDataDir, dataDir, settings }) {
  const host = bridge.validateSshDestination ? bridge.validateSshDestination(target) : target;
  const pricing = bridge.createPricingStore(powertoolsDataDir || dataDir);
  const fx = bridge.createExchangeRateStore(powertoolsDataDir || dataDir);
  const quotaReader = createReadOnlyQuotaReader(bridge, powertoolsDataDir);
  const freeTranslator = createFreeThinkingTranslator(bridge, dataDir);
  const respondDashboard = createDashboardResponder({ bridge, pricing, fx, settings, quotaReader, isRemoteSsh: true });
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
    'settings.reset'() {
      if (typeof settings.reset === 'function') settings.reset();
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
      return buildStateReply({
        bridge,
        value,
        fxRates,
        uiSettings: webSettings(),
        request,
      });
    },
    async 'turn.toolDetails'(request) {
      if (typeof remote.turnToolDetails !== 'function') {
        return { conversationId: request.conversationId, stepIndexStart: request.stepIndexStart, toolCalls: [], toolGroups: [], toolCount: 0 };
      }
      return call('turnToolDetails', { conversationId: request.conversationId, stepIndexStart: request.stepIndexStart });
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
    async dashboard(request = {}) {
      const force = request?.force === true;
      const sourceOpts = readDesktopDataSourceOptions(powertoolsDataDir, settings.get());
      const value = await call('dashboard', { force, ...sourceOpts });
      return respondDashboard({
        value,
        request,
        sourceFingerprint: JSON.stringify(sourceOpts),
      });
    },
    'quota.history'() {
      return { history: {}, snapshots: {} };
    },
    'customCss.get'(request = {}) {
      return buildCustomCssReply({ bridge, powertoolsDataDir, settings, request });
    },
    'mods.list'() {
      return buildModsListReply({ bridge, home });
    },
    'acpSources.list'() {
      return { sources: [] };
    },
    'beta.providersList'() {
      return { ok: true, providers: readAiProvidersMetadataReadOnly(powertoolsDataDir) };
    },
    'update.status'() {
      return { status: 'idle', currentVersion: bridge.version || '' };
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
      let custom = [];
      if (typeof bridge.loadCustomI18n === 'function' && powertoolsDataDir) {
        try { custom = bridge.loadCustomI18n(powertoolsDataDir, request.language, { onWarn: () => {} }); } catch {}
      }
      return { pack: bridge.getLocalePack(request.language), custom };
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
  loadBridge,
  discoverBridge,
  onBridgeUpgradeNeeded = null,
  upgradeDebounceMs = 2500,
  createInternalHost = createWebInternalHost,
}) {
  const paths = pluginPaths(home);
  const resolvedDataDir = dataDir || paths.dataDir;
  const resolvedAssetDir = assetDir || paths.webAssetDir;
  const resolvedAppDataDir = appDataDir || paths.appDataDir;
  const resolvedPowertoolsDataDir = powertoolsDataDir || paths.powertoolsDataDir;
  const useDiscovery = typeof discoverBridge === 'function' || typeof loadBridge !== 'function';
  const runDiscover = typeof discoverBridge === 'function' ? discoverBridge : () => discoverPowertools({ home });
  const runLoadBridge = typeof loadBridge === 'function' ? loadBridge : () => loadPowertoolsBridge({ home });

  let stopped = false, host = null, active = false, pending = null, stopping = null;
  let hostDirectory = null, hostConfig = null, localHandlers = null, webRemote = null;
  let bridge = { available: false, mode: 'standalone', version: '', reason: 'not-loaded' };
  // 记录当前 Node 进程已通过 ESM 导入的 Powertools 版本指纹：
  // Node.js ESM 对模块内部相对导入不透传 ?v= 查询参数，热更新后同进程重载会命中旧版子模块缓存，
  // 从而抛出 SyntaxError 导致永久降级；必须交由 Sidecar 优雅退出并由宿主拉起干净新进程。
  let loadedCacheBust = '';
  let pendingUpgradeStamp = '';
  let pendingUpgradeSeenAt = 0;
  let upgradeTimer = null;
  let upgradeNotified = false;
  let missingStreak = 0;
  const stamps = new Map();
  const remoteHandlers = new Map();
  const configPath = join(resolvedDataDir, 'web-host.json');
  const gatewayConfigPath = join(paths.home, '.agyhub', 'config.json');

  const clearUpgradeTimer = () => {
    if (upgradeTimer) {
      clearTimeout(upgradeTimer);
      upgradeTimer = null;
    }
  };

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
        home: paths.home,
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
        home: paths.home,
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
    const isWin = process.platform === 'win32';
    const directory = isWin ? null : await mkdtemp(join(tmpdir(), 'ptmw-'));
    let next;
    try {
      if (stopped) return;
      const socketPath = isWin
        ? `\\\\.\\pipe\\ptmw-${process.pid}-${randomBytes(8).toString('hex')}`
        : join(directory, 'host.sock');
      const internalKey = randomBytes(32).toString('hex');
      next = createInternalHost({ socketPath, internalKey, handlersForScope, timeoutMs: 30000 });
      await next.start();
      if (stopped) return;
      await mkdir(resolvedDataDir, { recursive: true, mode: 0o700 });
      const source = JSON.stringify({ socketPath, key: internalKey });
      if (!await publish(configPath, source)) return;
      host = next; hostDirectory = directory; hostConfig = source;
    } finally {
      if (host !== next || !next) {
        try { await next?.stop(); }
        finally { if (directory) await rmdir(directory).catch(() => {}); }
      }
    }
  };

  const scheduleUpgradeRecheck = delayOverrideMs => {
    clearUpgradeTimer();
    const baseDelay = Number.isFinite(upgradeDebounceMs) && upgradeDebounceMs >= 0 ? upgradeDebounceMs : 2500;
    const delayMs = Number.isFinite(delayOverrideMs) && delayOverrideMs >= 0 ? delayOverrideMs : baseDelay;
    upgradeTimer = setTimeout(() => {
      upgradeTimer = null;
      if (!stopped && active) void tick().catch(() => {});
    }, delayMs);
    upgradeTimer.unref?.();
  };

  const runTick = async () => {
    const enabled = pluginSettings ? pluginSettings.get().powertoolsBridgeEnabled !== false : true;
    if (!enabled) {
      clearUpgradeTimer();
      pendingUpgradeStamp = '';
      pendingUpgradeSeenAt = 0;
      missingStreak = 0;
      bridge = { available: false, mode: 'disabled', version: bridge.version || '', reason: 'disabled-by-user' };
      await cleanupAssets();
      return;
    }

    let nextBridge = null;
    if (useDiscovery) {
      const found = await runDiscover();
      if (stopped) return;
      if (!found?.installed) {
        clearUpgradeTimer();
        pendingUpgradeStamp = '';
        pendingUpgradeSeenAt = 0;
        // 已桥接状态下若目录短暂不可见（例如 Powertools 原子替换更新瞬间），宽容 1 个周期避免误删手机增强脚本。
        if (bridge.available && missingStreak === 0) {
          missingStreak = 1;
          return;
        }
        missingStreak++;
        nextBridge = { available: false, mode: 'standalone', version: '', reason: found?.reason || 'not-installed' };
      } else {
        missingStreak = 0;
        if (loadedCacheBust && found.cacheBust && found.cacheBust !== loadedCacheBust) {
          if (typeof onBridgeUpgradeNeeded === 'function') {
            if (upgradeNotified) return;
            const minStableMs = Number.isFinite(upgradeDebounceMs) && upgradeDebounceMs >= 0 ? upgradeDebounceMs : 2500;
            const now = Date.now();
            if (pendingUpgradeStamp !== found.cacheBust) {
              // 首次发现新版指纹，先防抖等待写盘稳定，期间保留旧桥接与已发布资源不断流。
              pendingUpgradeStamp = found.cacheBust;
              pendingUpgradeSeenAt = now;
              scheduleUpgradeRecheck(minStableMs);
              return;
            }
            const remainingMs = minStableMs - (now - pendingUpgradeSeenAt);
            if (remainingMs > 0) {
              if (!upgradeTimer) scheduleUpgradeRecheck(remainingMs);
              return;
            }
            // 防抖窗口已满且指纹保持稳定，通知 Sidecar 优雅退出以获取干净的 ESM 模块缓存。
            clearUpgradeTimer();
            upgradeNotified = true;
            onBridgeUpgradeNeeded({
              from: loadedCacheBust,
              to: found.cacheBust,
              version: found.version || '',
            });
            return;
          }
        } else if (bridge.available && found.cacheBust && found.cacheBust === bridge.cacheBust) {
          clearUpgradeTimer();
          pendingUpgradeStamp = '';
          pendingUpgradeSeenAt = 0;
          nextBridge = bridge;
        }
      }
    }

    if (!nextBridge) {
      nextBridge = await runLoadBridge();
      if (stopped) return;
      if (nextBridge.available && nextBridge.cacheBust && !loadedCacheBust) {
        loadedCacheBust = nextBridge.cacheBust;
      }
    }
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
      const customCss = uiSettings.customCssEnabled === true
        ? readCustomCssReadOnly({
            dataDir: resolvedPowertoolsDataDir,
            themeId: uiSettings.customCssTheme,
            builtinThemes: bridge.builtinCssThemes,
          }).css
        : '';
      const customCssHash = customCss ? createHash('sha256').update(customCss).digest('hex').slice(0, 12) : '';
      const stamp = JSON.stringify([item.port, item.target, scope === 'web' ? upstreamPort : '', config.token, uiSettings, customCssHash, codeHash]);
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
          customCss,
        });
        if (stopped) return;
        const source = built.source.replaceAll('location.origin==="https://powertools.invalid"', 'location.protocol==="https:"');
        if (await publish(join(resolvedAssetDir, `powertools-${scope}.js`), source)) stamps.set(scope, stamp);
      } catch {
        // 单次构建失败保持降级，不打断局域网主网关。
      }
    }
  };

  const tick = () => {
    if (stopped || !active) return Promise.resolve();
    if (pending) return pending;
    pending = runTick().finally(() => { pending = null; });
    return pending;
  };

  return {
    tick,
    enable() { if (!stopped) active = true; },
    stop() {
      if (stopping) return stopping;
      stopped = true; active = false;
      clearUpgradeTimer();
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
