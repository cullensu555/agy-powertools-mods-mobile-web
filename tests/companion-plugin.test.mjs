import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN_ID, pluginPaths } from '../lib/plugin-paths.mjs';
import { createPluginSettingsStore, createWebSettingsStore } from '../lib/plugin-settings.mjs';
import { discoverPowertools, loadPowertoolsBridge, buildBridgedMobileBundle, readCustomCssReadOnly } from '../lib/powertools-bridge.mjs';
import { createGatewayWebRuntime } from '../lib/gateway-web-runtime.mjs';
import { renderAuxPaneHtml, startSidecarWebUi } from '../lib/sidecar-ui.mjs';
import { buildSidebarEntryScript } from '../lib/sidebar-entry.mjs';
import { installPlugin } from '../scripts/install.mjs';
import { uninstallPlugin } from '../scripts/uninstall.mjs';

function makeTempHome() {
  return mkdtempSync(join(tmpdir(), 'agy-mw-test-'));
}

test('installPlugin 与 uninstallPlugin：并排安装且不破坏 agy-powertools，卸载时尝试清理本地根证书', async () => {
  const home = makeTempHome();
  try {
    const paths = pluginPaths(home);
    // 模拟已存在的官方 agy-powertools 插件与配置
    mkdirSync(paths.powertoolsDir, { recursive: true });
    writeFileSync(join(paths.powertoolsDir, 'plugin.json'), JSON.stringify({ name: 'agy-powertools', version: '2.20.22' }));
    mkdirSync(paths.configRoot, { recursive: true });
    writeFileSync(paths.configPath, JSON.stringify({ plugins: { 'agy-powertools': { enabled: true } } }));

    const installed = installPlugin({ home });
    assert.equal(installed.ok, true);
    assert.equal(installed.id, PLUGIN_ID);
    assert.equal(installed.legacyCaDetected, false);
    assert.equal(existsSync(join(paths.installedDir, 'plugin.json')), true);
    assert.equal(existsSync(join(paths.installedDir, 'sidecars', 'gateway', 'sidecar.json')), true);

    // 若 ~/.agyhub/certs/agy-ca.crt 存在非合规旧 CA（无 Name Constraints），升级安装应标出 legacyCaDetected: true
    mkdirSync(join(home, '.agyhub', 'certs'), { recursive: true });
    writeFileSync(join(home, '.agyhub', 'certs', 'agy-ca.crt'), 'not-a-valid-nc-cert');
    const upgraded = installPlugin({ home });
    assert.equal(upgraded.ok, true);
    assert.equal(upgraded.legacyCaDetected, true);
    rmSync(join(home, '.agyhub', 'certs', 'agy-ca.crt'));

    const cfgAfterInstall = JSON.parse(readFileSync(paths.configPath, 'utf8'));
    assert.equal(cfgAfterInstall.plugins['agy-powertools'].enabled, true);
    assert.equal(cfgAfterInstall.plugins[PLUGIN_ID].enabled, true);

    const removeCalls = [];
    // 模拟卸载前 ~/.agyhub/config.json 处于开启状态，验证卸载顺序严格为：先删插件注册+关开关，再停网关
    mkdirSync(join(home, '.agyhub'), { recursive: true });
    writeFileSync(
      join(home, '.agyhub', 'config.json'),
      JSON.stringify({ token: '0123456789abcdef', web_enabled: true, ssh_web_enabled: true, schema: 2 }),
    );
    const stopOrderSnapshots = [];
    const removed = await uninstallPlugin({
      home,
      purgeData: true,
      stopGatewayFn: async () => {
        const cfgDuringStop = JSON.parse(readFileSync(paths.configPath, 'utf8'));
        const gwDuringStop = JSON.parse(readFileSync(join(home, '.agyhub', 'config.json'), 'utf8'));
        stopOrderSnapshots.push({
          pluginStillRegistered: Object.hasOwn(cfgDuringStop.plugins || {}, PLUGIN_ID),
          webEnabledDuringStop: gwDuringStop.web_enabled,
          sshWebEnabledDuringStop: gwDuringStop.ssh_web_enabled,
        });
      },
      removeTrustFn: async dir => {
        removeCalls.push(dir);
        return { ok: true, removed: true, needsManual: false, reason: 'removed', sha1: '', guide: [] };
      },
    });
    assert.equal(removed.ok, true);
    assert.equal(removed.certCleanup.removed, true);
    assert.equal(removeCalls.length, 1);
    assert.deepEqual(stopOrderSnapshots, [{
      pluginStillRegistered: false,
      webEnabledDuringStop: false,
      sshWebEnabledDuringStop: false,
    }]);
    assert.equal(existsSync(paths.installedDir), false);
    // 官方 agy-powertools 目录与注册项完好无损
    assert.equal(existsSync(join(paths.powertoolsDir, 'plugin.json')), true);
    const cfgAfterUninstall = JSON.parse(readFileSync(paths.configPath, 'utf8'));
    assert.equal(cfgAfterUninstall.plugins['agy-powertools'].enabled, true);
    assert.equal(Object.hasOwn(cfgAfterUninstall.plugins, PLUGIN_ID), false);

    // 传入 keepCert: true 时跳过根证书移除
    const keepCalls = [];
    installPlugin({ home });
    const removedKeep = await uninstallPlugin({
      home,
      keepCert: true,
      removeTrustFn: async () => {
        keepCalls.push(1);
        return { ok: true, removed: true, needsManual: false, reason: 'removed', sha1: '', guide: [] };
      },
    });
    assert.equal(removedKeep.ok, true);
    assert.equal(keepCalls.length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('discoverPowertools 与 loadPowertoolsBridge：未安装时独立运行，符号链接被拒绝，缺导出自动降级', async () => {
  const home = makeTempHome();
  try {
    const res1 = await loadPowertoolsBridge({ home });
    assert.equal(res1.available, false);
    assert.equal(res1.mode, 'standalone');

    // 符号链接目录必须拒绝
    const paths = pluginPaths(home);
    mkdirSync(paths.pluginsDir, { recursive: true });
    const outside = join(home, 'outside-pt');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'plugin.json'), JSON.stringify({ name: 'agy-powertools', version: '2.20.0' }));
    symlinkSync(outside, paths.powertoolsDir);
    const resSym = discoverPowertools({ home });
    assert.equal(resSym.installed, false);
    assert.equal(resSym.reason, 'invalid-plugin-dir');
    rmSync(paths.powertoolsDir);

    // 真实目录但缺少内部模块 -> 降级为 degraded，不抛错
    mkdirSync(paths.powertoolsDir, { recursive: true });
    writeFileSync(join(paths.powertoolsDir, 'plugin.json'), JSON.stringify({ name: 'agy-powertools', version: '9.9.9' }));
    const resDeg = await loadPowertoolsBridge({ home });
    assert.equal(resDeg.available, false);
    assert.equal(resDeg.mode, 'degraded');
    assert.equal(resDeg.version, '9.9.9');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('buildBridgedMobileBundle：预挂载 __agyPowertoolsHost 供未修改原版前端直接通信', () => {
  const fakeBridge = {
    available: true,
    version: '2.20.22',
    declaredNativeNames: () => ['FooComp', 'BarComp'],
    nativeBundleHash: () => 'abc123',
    nativeSource: (_origin, _names, opts) => `/* native */ globalThis.__testSettings=${JSON.stringify(opts.settingsObj)};`,
    betaAiSource: '',
    nativeI18nSource: '',
  };
  const built = buildBridgedMobileBundle({
    bridge: fakeBridge,
    origin: 'https://powertools.invalid',
    targetBundleSource: 'var FooComp=function(){};',
    settings: { language: 'zh-CN', messageEdit: true, compact: true },
    dataDir: '/tmp/pt-data',
    scope: 'web',
  });
  assert.match(built.source, /globalThis\.__agyPowertoolsHost=safeHost/);
  assert.match(built.source, /globalThis\.__agyWebHostTransport=/);
  // 网页端安全锁定 messageEdit 为 false
  assert.equal(built.settings.messageEdit, false);
  assert.equal(built.bundleHash, '2.20.22:abc123');
});

test('plugin-settings：设置读写严格隔离在本插件目录，绝不写 Powertools settings.json', () => {
  const home = makeTempHome();
  try {
    const paths = pluginPaths(home);
    mkdirSync(paths.powertoolsDataDir, { recursive: true });
    const ptOriginal = JSON.stringify({ language: 'en', compact: false, autoExpandThinking: true });
    writeFileSync(paths.powertoolsSettingsPath, ptOriginal);

    const pluginSettings = createPluginSettingsStore(home);
    assert.equal(pluginSettings.resolveLanguage(), 'en');
    pluginSettings.set({ powertoolsBridgeEnabled: false, language: 'zh-CN' });
    assert.equal(pluginSettings.resolveLanguage(), 'zh-CN');

    const webSettings = createWebSettingsStore({ home });
    assert.equal(webSettings.get().autoExpandThinking, true);
    webSettings.set({ compact: true, language: 'zh-CN' });
    assert.equal(webSettings.get().compact, true);
    assert.equal(webSettings.get().language, 'zh-CN');

    // reset 只清本插件覆写，重新完整继承桌面端 Powertools 设置
    const afterReset = webSettings.reset();
    assert.equal(afterReset.compact, false);
    assert.equal(afterReset.language, 'en');
    assert.equal(afterReset.autoExpandThinking, true);

    // 验证官方 Powertools settings.json 字节级未改动
    assert.equal(readFileSync(paths.powertoolsSettingsPath, 'utf8'), ptOriginal);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('readCustomCssReadOnly：只读加载主题、拒绝符号链接逃逸且零写盘', () => {
  const home = makeTempHome();
  try {
    const ptData = join(home, 'pt-data');
    mkdirSync(join(ptData, 'themes'), { recursive: true });
    writeFileSync(join(ptData, 'custom.css'), 'body { --test-a: 1; }');
    writeFileSync(join(ptData, 'themes', 'ocean.css'), 'body { --test-b: 2; }');

    assert.equal(readCustomCssReadOnly({ dataDir: ptData, themeId: 'default' }).css, 'body { --test-a: 1; }');
    assert.equal(readCustomCssReadOnly({ dataDir: ptData, themeId: 'ocean' }).css, 'body { --test-b: 2; }');
    assert.equal(
      readCustomCssReadOnly({ dataDir: ptData, themeId: 'builtin-x', builtinThemes: { 'builtin-x': { css: 'body{}' } } }).css,
      'body{}',
    );

    const outside = join(home, 'secret.css');
    writeFileSync(outside, 'secret');
    symlinkSync(outside, join(ptData, 'themes', 'evil.css'));
    assert.equal(readCustomCssReadOnly({ dataDir: ptData, themeId: 'evil' }).css, '');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('gateway-web-runtime：dashboard 不做 500 条截断、保留 errors、支持 compactRows 与增量复用', async () => {
  const home = makeTempHome();
  try {
    const paths = pluginPaths(home);
    mkdirSync(paths.powertoolsDataDir, { recursive: true });
    mkdirSync(join(home, '.agyhub'), { recursive: true });
    writeFileSync(join(home, '.agyhub', 'config.json'), JSON.stringify({ token: '0123456789abcdef' }));
    writeFileSync(paths.powertoolsSettingsPath, JSON.stringify({ includeCliUsage: true, includeT3Acp: true }));
    writeFileSync(join(paths.powertoolsDataDir, 'ai-providers.json'), JSON.stringify({
      version: 1,
      providers: [{ id: 'p1', name: 'Demo', protocol: 'openai', baseUrl: 'https://api.example.test', apiKey: 'should-not-leak', models: ['m1'] }],
    }));

    const allReqs = Array.from({ length: 1200 }, (_, i) => ({
      id: `req-${i}`,
      conversationId: 'conv-1',
      timestampMs: 1_700_000_000_000 + i * 1000,
      model: 'Gemini Neon',
      inputTokens: 1000,
      cacheReadTokens: 800,
      outputTokens: 200,
      status: i < 15 ? 'error' : 'success',
      error: i < 15 ? 'rate-limited' : undefined,
      source: i % 10 === 0 ? 'cli' : 'app',
      projectName: 'demo-proj',
    }));
    const allErrors = allReqs.slice(0, 15);
    let lastDashOpts = null;
    let capturedHandlersForScope = null;

    const fakeBridge = {
      available: true,
      mode: 'bridged',
      version: '2.20.22',
      cacheBust: 'v1',
      nativeBundleHash: () => 'h1',
      declaredNativeNames: () => ['A'],
      nativeSource: () => '/* ok */',
      pricedSession: s => s,
      parseSessionData: () => ({ conversationId: 'conv-1', turns: [], requests: [] }),
      parseTurnToolDetails: (cid, step) => ({ conversationId: cid, stepIndexStart: step, toolCount: 2, toolCalls: [{ name: 'read_file' }] }),
      usageDashboard: (_dir, opts) => {
        lastDashOpts = opts;
        return { requests: allReqs, errors: allErrors, totalRequests: allReqs.length, totalErrors: allErrors.length, days: [{ date: '2026-12-26', requests: 1200, tokens: 2400000 }], updatedAtMs: 12345 };
      },
      encodeCompactRows: rows => ({ v: 1, n: rows.length, d: [], c: [] }),
      createPricingStore: () => ({ get: () => ({ rates: [] }) }),
      createExchangeRateStore: () => ({ getRates: () => ({ CNY: 7.2 }) }),
      estimateCost: () => 0.05,
      createQuotaTracker: () => ({
        samples: () => [{ bucketId: 'weekly', resetTimeMs: 9999999999999 }],
        allBurnHistory: () => ({ weekly: [1, 2] }),
        snapshots: () => ({ 'a@example.test': { observedAt: 100 } }),
        timeline: () => [],
        accounts: () => [],
        emailAt: () => '',
      }),
      listCompanionMods: () => ({ ok: true, mods: [{ id: 'agy-powertools-mods-mobile-web', installed: true }], counts: { total: 1, installed: 1, curated: 0 } }),
      discoverExternalAcpSources: () => [{ id: 'acp-1', name: 'Demo ACP' }],
    };

    const webSettings = createWebSettingsStore({ home });
    const runtime = createGatewayWebRuntime({
      home,
      settings: webSettings,
      controller: async () => ({ available: true, legacyActive: false, web: { running: true, port: 18898 }, ssh_web: { running: false } }),
      fetchBundle: async () => 'var A=1;',
      loadBridge: async () => fakeBridge,
      createInternalHost: ({ handlersForScope }) => {
        capturedHandlersForScope = handlersForScope;
        return { start: async () => {}, stop: async () => {} };
      },
    });
    runtime.enable();
    await runtime.tick();

    const handlers = await capturedHandlersForScope('web');
    // 1. 全量非压缩模式：返回全部 1200 条与 15 条错误
    const full = handlers.dashboard({ force: false, compactRows: false });
    assert.equal(full.requests.length, 1200);
    assert.equal(full.errors.length, 15);
    assert.equal(full.truncated, false);
    assert.equal(full.requests[0].source, 'cli');
    assert.equal(full.requests[0].projectName, 'demo-proj');
    assert.equal(full.quotaSamples.length, 1);
    assert.equal(lastDashOpts.includeCli, true);
    assert.equal(lastDashOpts.includeT3Acp, true);

    // 2. compactRows 模式：返回列式压缩且总数为 1200
    const compact = handlers.dashboard({ force: false, compactRows: true });
    assert.equal(compact.compactRequests.n, 1200);
    assert.equal(compact.errors.length, 15);

    // 3. knownDataVersion 命中返回 unchanged
    const incremental = handlers.dashboard({ force: false, compactRows: true, knownDataVersion: full.dataVersion });
    assert.equal(incremental.unchanged, true);
    assert.equal(incremental.requests, undefined);
    assert.equal(incremental.compactRequests, undefined);

    // 4. turn.toolDetails / quota.history / mods.list / acpSources.list / beta.providersList / update.status 正常响应且绝不泄漏 apiKey
    const details = handlers['turn.toolDetails']({ conversationId: 'conv-1', stepIndexStart: 4 });
    assert.equal(details.toolCount, 2);
    const qh = handlers['quota.history']();
    assert.deepEqual(qh.history, { weekly: [1, 2] });
    const mods = handlers['mods.list']();
    assert.equal(mods.ok, true);
    assert.equal(mods.mods.length, 1);
    const acp = handlers['acpSources.list']({ force: false });
    assert.equal(acp.sources.length, 1);
    const providers = handlers['beta.providersList']();
    assert.equal(providers.ok, true);
    assert.equal(providers.providers[0].name, 'Demo');
    assert.equal(providers.providers[0].hasApiKey, true);
    assert.equal(Object.hasOwn(providers.providers[0], 'apiKey'), false);
    assert.equal(JSON.stringify(providers).includes('should-not-leak'), false);
    const upd = handlers['update.status']();
    assert.equal(upd.status, 'idle');

    await runtime.stop();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('startSidecarWebUi 与 sidebar-entry：鉴权严格、零 innerHTML、标记 data-agy-ext-root', async () => {
  const html = renderAuxPaneHtml({ version: '1.0.0', language: 'zh-CN' });
  assert.equal(html.includes('innerHTML'), false);
  assert.equal(html.includes('insertAdjacentHTML'), false);

  const sidebarJs = buildSidebarEntryScript({
    enabled: true,
    panelUrl: 'http://127.0.0.1:4321/?token=abc',
    running: true,
    language: 'zh-CN',
  });
  assert.equal(sidebarJs.includes('data-agy-ext-root'), true);
  assert.equal(sidebarJs.includes('innerHTML'), false);

  let savedSettings = { powertoolsBridgeEnabled: true, sidebarEntryEnabled: true, language: 'auto' };
  let removedOldCert = false;
  let dismissedNotice = false;
  const close = await startSidecarWebUi({
    port: 0,
    token: 'secret-token-1234',
    version: '1.0.5',
    getStatus: async () => ({
      language: 'zh-CN',
      settings: savedSettings,
      gateway: {
        ok: true,
        available: true,
        web: { running: false },
        ssh_web: { running: false },
        caTrusted: false,
        caHasNameConstraints: true,
        caRotation: { oldSha1: 'A'.repeat(40), newSha1: 'B'.repeat(40), reason: 'missing_name_constraints' },
      },
      hosts: ['devbox'],
      webRuntime: { bridge: { mode: 'standalone', available: false } },
    }),
    onRemoveOldCert: async () => {
      removedOldCert = true;
      return { ok: true, removed: true, reason: 'removed' };
    },
    onDismissCertNotice: async () => {
      dismissedNotice = true;
      return { ok: true, cleared: true };
    },
    onUpdateSettings: async patch => {
      savedSettings = { ...savedSettings, ...patch };
      return savedSettings;
    },
  });
  try {
    const unauth = await fetch(`${close.origin}/api/status`);
    assert.equal(unauth.status, 401);

    const auth = await fetch(`${close.origin}/api/status`, {
      headers: { 'X-Sidecar-Token': 'secret-token-1234' },
    });
    assert.equal(auth.status, 200);
    const body = await auth.json();
    assert.equal(body.version, '1.0.5');
    assert.deepEqual(body.hosts, ['devbox']);
    assert.equal(body.gateway.caRotation.oldSha1, 'A'.repeat(40));

    const remRes = await fetch(`${close.origin}/api/gateway/remove-old-cert`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'secret-token-1234' },
    });
    assert.equal(remRes.status, 200);
    assert.equal(removedOldCert, true);

    const disRes = await fetch(`${close.origin}/api/gateway/dismiss-cert-notice`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'secret-token-1234' },
    });
    assert.equal(disRes.status, 200);
    assert.equal(dismissedNotice, true);

    const upd = await fetch(`${close.origin}/api/settings`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'secret-token-1234', 'Content-Type': 'application/json' },
      body: JSON.stringify({ powertoolsBridgeEnabled: false }),
    });
    assert.equal(upd.status, 200);
    assert.equal(savedSettings.powertoolsBridgeEnabled, false);
  } finally {
    await close();
  }
});

test('gateway-web-runtime：Powertools 热更新时防抖触发优雅重启，避免同进程旧 ESM 子模块缓存污染', async () => {
  const home = makeTempHome();
  try {
    const paths = pluginPaths(home);
    mkdirSync(join(home, '.agyhub'), { recursive: true });
    writeFileSync(join(home, '.agyhub', 'config.json'), JSON.stringify({ token: '0123456789abcdef' }));

    let discovered = { installed: true, version: '2.21.0-beta.33', cacheBust: '2.21.0-beta.33-100-100' };
    let loadCalls = 0;
    const upgradeEvents = [];
    const makeFakeBridge = (version, cacheBust) => ({
      available: true,
      mode: 'bridged',
      version,
      cacheBust,
      nativeBundleHash: () => 'h1',
      declaredNativeNames: () => ['A'],
      nativeSource: () => '/* ok */',
      pricedSession: s => s,
      parseSessionData: () => ({ conversationId: 'c1', turns: [], requests: [] }),
      usageDashboard: () => ({ requests: [], errors: [], totalRequests: 0, totalErrors: 0, days: [] }),
      createPricingStore: () => ({ get: () => ({ rates: [] }) }),
      createExchangeRateStore: () => ({ getRates: () => ({ CNY: 7.2 }) }),
      estimateCost: () => 0,
    });

    const runtime = createGatewayWebRuntime({
      home,
      settings: createWebSettingsStore({ home }),
      controller: async () => ({ available: true, legacyActive: false, web: { running: true, port: 18898 }, ssh_web: { running: false } }),
      fetchBundle: async () => 'var A=1;',
      discoverBridge: () => discovered,
      loadBridge: async () => {
        loadCalls++;
        return makeFakeBridge(discovered.version, discovered.cacheBust);
      },
      onBridgeUpgradeNeeded: info => { upgradeEvents.push(info); },
      upgradeDebounceMs: 40,
      createInternalHost: () => ({ start: async () => {}, stop: async () => {} }),
    });
    runtime.enable();

    // 1. 首次加载成功并生成 powertools-web.js；指纹不变时直接复用内存 bridge，不重复 import
    await runtime.tick();
    await runtime.tick();
    assert.equal(loadCalls, 1);
    const webJsPath = join(paths.webAssetDir, 'powertools-web.js');
    assert.equal(existsSync(webJsPath), true);

    // 2. 原子替换瞬间短暂不可见 1 次：保留已有 powertools-web.js 不误删
    discovered = { installed: false, reason: 'not-installed' };
    await runtime.tick();
    assert.equal(existsSync(webJsPath), true);
    assert.equal(upgradeEvents.length, 0);

    // 3. Powertools 更新完成出现新指纹：绝不在旧进程再次调用 loadBridge()，且保留旧脚本等待防抖稳定
    discovered = { installed: true, version: '2.21.0-beta.34', cacheBust: '2.21.0-beta.34-200-200' };
    await runtime.tick();
    assert.equal(loadCalls, 1);
    assert.equal(existsSync(webJsPath), true);
    assert.equal(upgradeEvents.length, 0);

    // 4. 等待防抖窗口到期后，自动复检并触发优雅重启回调（且仅触发一次）
    await new Promise(resolve => setTimeout(resolve, 90));
    await runtime.tick();
    assert.equal(loadCalls, 1);
    assert.equal(upgradeEvents.length, 1);
    assert.equal(upgradeEvents[0].version, '2.21.0-beta.34');
    assert.equal(upgradeEvents[0].from, '2.21.0-beta.33-100-100');
    assert.equal(upgradeEvents[0].to, '2.21.0-beta.34-200-200');
    assert.equal(existsSync(webJsPath), true);

    await runtime.stop();

    // 5. 首次启动即不兼容（从未成功加载过）：降级为 degraded，绝不触发自重启死循环
    const degradedUpgrades = [];
    const runtimeDeg = createGatewayWebRuntime({
      home,
      settings: createWebSettingsStore({ home }),
      controller: async () => ({ available: true, legacyActive: false, web: { running: false }, ssh_web: { running: false } }),
      discoverBridge: () => ({ installed: true, version: '9.9.9', cacheBust: '9.9.9-1-1' }),
      loadBridge: async () => ({ available: false, mode: 'degraded', version: '9.9.9', reason: 'incompatible' }),
      onBridgeUpgradeNeeded: info => { degradedUpgrades.push(info); },
      upgradeDebounceMs: 10,
      createInternalHost: () => ({ start: async () => {}, stop: async () => {} }),
    });
    runtimeDeg.enable();
    await runtimeDeg.tick();
    await new Promise(resolve => setTimeout(resolve, 30));
    await runtimeDeg.tick();
    assert.equal(runtimeDeg.status().bridge.mode, 'degraded');
    assert.equal(degradedUpgrades.length, 0);
    await runtimeDeg.stop();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
