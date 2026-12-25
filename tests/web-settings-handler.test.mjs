import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { DEFAULT_WEB_SETTINGS, normalizeWebSettings, publicWebSettings, WEB_UI_SETTING_KEYS } from '../lib/web-ui-settings.mjs';
import { createWebSettingsHandler, validateWebSettingsPatch } from '../lib/web-settings-handler.mjs';
import { createWebHostTransport } from '../lib/web-host-transport.mjs';
import { buildBridgedMobileBundle } from '../lib/powertools-bridge.mjs';
import { validateWebHostRequest } from '../lib/web-host-handler.mjs';

const privateSettings = {
  proxyUrl: 'http://secret:password@private-proxy:8080',
  syncDir: '/private/sync',
  externalWorkerTarget: 'private-worker',
  credentials: { token: 'private-token' },
  gatewayToken: 'private-gateway',
  certificatePath: '/private/cert',
};

function memoryStore() {
  let value = { ...DEFAULT_WEB_SETTINGS, ...privateSettings, stageUpdates: false, contextLimit: 500000, compact: false, autoAllow: true };
  const patches = [];
  return {
    patches,
    get: () => value,
    set(patch) {
      patches.push(patch);
      value = { ...value, ...patch };
      return value;
    },
  };
}

test('原前端设置请求经校验后放行白名单键，窗口时间戳不进入保存', () => {
  const request = validateWebHostRequest({ id: 1, method: 'settings.set', settings: { tokenUnit: 'zh' }, windowStartedAtMs: 123 });
  assert.deepEqual(request, { id: 1, method: 'settings.set', settings: { tokenUnit: 'zh' } });
  assert.throws(() => validateWebHostRequest({ ...request, host: 'other' }), /参数无效/);
  assert.throws(() => validateWebHostRequest({ ...request, settings: { proxyEnabled: true } }), /不允许/);
});

test('网页公开设置继承桌面请求值与真实展示键，不泄漏私有设置并锁定 messageEdit=false', () => {
  const store = memoryStore();
  const value = publicWebSettings({ ...store.get(), efficientIO: true });
  assert.equal(value.efficientIO, true);
  assert.equal(value.stageUpdates, false);
  assert.equal(value.contextLimit, 500000);
  assert.equal(value.compact, false);
  assert.equal(value.messageEdit, false);
  for (const key of WEB_UI_SETTING_KEYS) assert.ok(Object.hasOwn(DEFAULT_WEB_SETTINGS, key), key);
  for (const key of Object.keys(privateSettings)) assert.equal(Object.hasOwn(value, key), false, key);
  for (const key of ['autoAllow', 'externalSubagents', 'macAutoRelaunch', 'messageEdit']) assert.equal(value[key], false, key);
});

test('纯UI保存返回原始公开设置，规范化有效值并保持私有项不变', async () => {
  const store = memoryStore();
  const handler = createWebSettingsHandler(store);
  const patch = {
    compact: true,
    composerQuotaHalo: true,
    composerQuotaHaloTone: 'monochrome',
    userBubbleColor: ' #abcdef ',
    customFont: ' Test Font ',
    customFontWeight: 500,
    sidebarProjectLimit: -1,
    composerWorkingBeamSpeed: 200,
  };
  const result = await handler({ id: 1, method: 'settings.set', settings: patch });
  assert.equal(result.compact, true);
  assert.equal(result.userBubbleColor, '#ABCDEF');
  assert.equal(result.customFont, 'Test Font');
  assert.equal(result.stageUpdates, false);
  assert.equal(result.contextLimit, 500000);
  assert.equal(result.composerQuotaHalo, true);
  assert.deepEqual(store.patches[0], Object.fromEntries(Object.keys(patch).map(key => [key, normalizeWebSettings(patch)[key]])));
  for (const [key, val] of Object.entries(privateSettings)) assert.deepEqual(store.get()[key], val);
});

test('所有允许保存的默认值均严格验证', () => {
  const patch = Object.fromEntries(WEB_UI_SETTING_KEYS.map(key => [key, DEFAULT_WEB_SETTINGS[key]]));
  assert.deepEqual(validateWebSettingsPatch(patch), patch);
  for (const key of WEB_UI_SETTING_KEYS) {
    for (const val of [null, undefined, {}, [], () => true]) assert.throws(() => validateWebSettingsPatch({ [key]: val }), /设置/);
  }
});

test('未知项、messageEdit 与危险设置拒绝整个 patch', async () => {
  const store = memoryStore();
  const handler = createWebSettingsHandler(store);
  for (const key of [
    'unknown', 'messageEdit', 'stageUpdates', 'contextLimit', 'efficientIO',
    'proxyEnabled', 'proxyUrl', 'syncDir', 'certificatePath', 'gatewayToken',
    'macAutoRelaunch', 'externalSubagents', 'autoAllow', 'multiAccount', 'customCssEnabled',
  ]) {
    await assert.rejects(handler({ id: 1, method: 'settings.set', settings: { compact: true, [key]: true } }), /不允许/);
  }
  assert.equal(store.patches.length, 0);
});

test('值类型、范围和注入均严格拒绝', () => {
  for (const patch of [
    { compact: 'false' }, { compact: 0 }, { customFontWeight: 350 },
    { userBubbleColor: '#abc' }, { customFont: '</style>' }, { customFont: 'x; color:red' },
    { language: 'unknown' }, { composerQuotaHaloTone: 'unknown' },
    { composerWorkingBeamSpeed: 24 }, { composerWorkingBeamSpeed: 201 },
    { userBubbleStrength: 9 }, { userBubbleStrength: 101 },
    { sidebarProjectLimit: 6 },
    JSON.parse('{"__proto__":{"polluted":true}}'), { constructor: {} },
    Object.create({ compact: true }), [], null,
  ]) assert.throws(() => validateWebSettingsPatch(patch), /设置/);
  assert.equal({}.polluted, undefined);
});

test('网页传输允许 settings.set 但拒绝宿主危险操作', async () => {
  const received = [];
  let calls = 0;
  const send = createWebHostTransport({ endpoint: '/__agy/powertools/rpc' }, {
    location: { origin: 'https://localhost:18898', protocol: 'https:' },
    receive: (id, result) => received.push({ id, result }),
    fetch: async (_url, init) => {
      calls++;
      const request = JSON.parse(init.body);
      assert.equal(request.method, 'settings.set');
      return new Response(JSON.stringify({ id: request.id, result: publicWebSettings({ compact: false }) }), { headers: { 'Content-Type': 'application/json' } });
    },
  });
  await send(JSON.stringify({ id: 1, method: 'settings.set', settings: { compact: false } }));
  assert.equal(received[0].result.compact, false);
  for (const method of ['settings.save', 'settings.reset', 'proxy.set', 'gateway.start', 'accounts.switch']) {
    await assert.rejects(send(JSON.stringify({ id: 2, method })), /不支持/);
  }
  assert.equal(calls, 1);
});

test('桥接 bundle 不泄漏私有设置且语法合法', () => {
  const value = memoryStore().get();
  const fakeBridge = {
    available: true,
    version: '2.20.22',
    declaredNativeNames: () => ['MobileReact', 'MobilePanel'],
    nativeBundleHash: () => 'hash123',
    nativeSource: (_origin, _names, opts) => `globalThis.__agyInitialSettings=${JSON.stringify(opts.settingsObj)};`,
    betaAiSource: '',
    nativeI18nSource: '',
  };
  const bundle = buildBridgedMobileBundle({
    bridge: fakeBridge,
    origin: 'https://localhost:18898',
    targetBundleSource: 'const MobileReact={};let MobilePanel=()=>{};',
    settings: value,
    dataDir: '/tmp/pt',
  });
  assert.equal(bundle.settings.stageUpdates, false);
  assert.equal(bundle.settings.contextLimit, 500000);
  for (const secret of ['private-proxy', 'private-token', 'private-worker', 'private-gateway', '/private/cert']) {
    assert.ok(!bundle.source.includes(secret), secret);
  }
  new Script(bundle.source);
});
