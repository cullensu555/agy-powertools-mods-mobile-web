import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN_ID, pluginPaths } from '../lib/plugin-paths.mjs';
import { createPluginSettingsStore, createWebSettingsStore } from '../lib/plugin-settings.mjs';
import { discoverPowertools, loadPowertoolsBridge, buildBridgedMobileBundle } from '../lib/powertools-bridge.mjs';
import { renderAuxPaneHtml, startSidecarWebUi } from '../lib/sidecar-ui.mjs';
import { buildSidebarEntryScript } from '../lib/sidebar-entry.mjs';
import { installPlugin } from '../scripts/install.mjs';
import { uninstallPlugin } from '../scripts/uninstall.mjs';

function makeTempHome() {
  return mkdtempSync(join(tmpdir(), 'agy-mw-test-'));
}

test('installPlugin 与 uninstallPlugin：并排安装且不破坏 agy-powertools', () => {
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
    assert.equal(existsSync(join(paths.installedDir, 'plugin.json')), true);
    assert.equal(existsSync(join(paths.installedDir, 'sidecars', 'gateway', 'sidecar.json')), true);

    const cfgAfterInstall = JSON.parse(readFileSync(paths.configPath, 'utf8'));
    assert.equal(cfgAfterInstall.plugins['agy-powertools'].enabled, true);
    assert.equal(cfgAfterInstall.plugins[PLUGIN_ID].enabled, true);

    const removed = uninstallPlugin({ home, purgeData: true });
    assert.equal(removed.ok, true);
    assert.equal(existsSync(paths.installedDir), false);
    // 官方 agy-powertools 目录与注册项完好无损
    assert.equal(existsSync(join(paths.powertoolsDir, 'plugin.json')), true);
    const cfgAfterUninstall = JSON.parse(readFileSync(paths.configPath, 'utf8'));
    assert.equal(cfgAfterUninstall.plugins['agy-powertools'].enabled, true);
    assert.equal(Object.hasOwn(cfgAfterUninstall.plugins, PLUGIN_ID), false);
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
    webSettings.set({ compact: true });
    assert.equal(webSettings.get().compact, true);

    // 验证官方 Powertools settings.json 字节级未改动
    assert.equal(readFileSync(paths.powertoolsSettingsPath, 'utf8'), ptOriginal);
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
  const close = await startSidecarWebUi({
    port: 0,
    token: 'secret-token-1234',
    version: '1.0.0',
    getStatus: async () => ({
      language: 'zh-CN',
      settings: savedSettings,
      gateway: { ok: true, available: true, web: { running: false }, ssh_web: { running: false } },
      hosts: ['devbox'],
      webRuntime: { bridge: { mode: 'standalone', available: false } },
    }),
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
    assert.equal(body.version, '1.0.0');
    assert.deepEqual(body.hosts, ['devbox']);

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
