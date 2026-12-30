// 只读 Powertools 网页增强桥接层：
//
// 设计原则：
//   1. 严格只读访问平级目录 `~/.gemini/config/plugins/agy-powertools/`，绝不修改其任何文件。
//   2. 拒绝符号链接与目录越界，校验 plugin.json 身份与大小上限（32 KiB）。
//   3. 未安装 Powertools 或上游内部结构变化时自动降级，不影响局域网网关独立运行。
//   4. 遵守伴生插件安全红线：绝不读取 Powertools 的系统钥匙串凭据（AI 思考翻译仅支持免费引擎）。

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pluginPaths, POWERTOOLS_PLUGIN_ID } from './plugin-paths.mjs';
import { declaredNativeNames as fallbackDeclaredNativeNames } from './web-scope-export.mjs';
import { publicWebSettings, WEB_UI_SETTING_KEYS } from './web-ui-settings.mjs';

export const WEB_HOST_ENDPOINT = '/__agy/powertools/rpc';
export const WEB_HOST_STARTUP_METHODS = Object.freeze(['settings.get', 'state']);
const MAX_MANIFEST_BYTES = 32 * 1024;

const WEB_TRANSPORT_SOURCE = readFileSync(new URL('./web-host-transport.mjs', import.meta.url), 'utf8')
  .replaceAll('export function', 'function');

function isContainedPath(realRoot, realTarget) {
  const rel = relative(realRoot, realTarget);
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}

function resolveSafeFile(realRoot, relPath) {
  const parts = relPath.split('/').filter(Boolean);
  let cursor = realRoot;
  for (let i = 0; i < parts.length; i++) {
    cursor = join(cursor, parts[i]);
    const st = lstatSync(cursor);
    if (st.isSymbolicLink()) return null;
    if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return null;
  }
  const realFile = realpathSync(cursor);
  if (!isContainedPath(realRoot, realFile)) return null;
  return realFile;
}

/**
 * 只读探测本机是否安装了标准 Agy Powertools 插件。
 */
export function discoverPowertools({ home, powertoolsDir } = {}) {
  const targetDir = powertoolsDir || pluginPaths(home).powertoolsDir;
  try {
    if (!existsSync(targetDir)) return { installed: false, reason: 'not-installed' };
    const dirStat = lstatSync(targetDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      return { installed: false, reason: 'invalid-plugin-dir' };
    }
    const realRoot = realpathSync(targetDir);
    const manifestPath = resolveSafeFile(realRoot, 'plugin.json');
    if (!manifestPath) return { installed: false, reason: 'missing-manifest' };
    const manifestStat = lstatSync(manifestPath);
    if (manifestStat.size === 0 || manifestStat.size > MAX_MANIFEST_BYTES) {
      return { installed: false, reason: 'invalid-manifest-size' };
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (manifest?.name !== POWERTOOLS_PLUGIN_ID) {
      return { installed: false, reason: 'unexpected-plugin-id' };
    }
    const version = typeof manifest.version === 'string' && manifest.version ? manifest.version : 'unknown';
    let hostMtime = 0;
    try {
      const hostPath = resolveSafeFile(realRoot, 'lib/native-host.mjs');
      if (hostPath) hostMtime = lstatSync(hostPath).mtimeMs;
    } catch {}
    const cacheBust = `${version}-${manifestStat.mtimeMs}-${hostMtime}`;
    return { installed: true, root: realRoot, version, cacheBust };
  } catch (error) {
    return { installed: false, reason: error?.message || 'probe-failed' };
  }
}

async function importOptionalModule(realRoot, relPath, cacheBust) {
  const filePath = resolveSafeFile(realRoot, relPath);
  if (!filePath) return null;
  const url = pathToFileURL(filePath).href + (cacheBust ? `?v=${encodeURIComponent(cacheBust)}` : '');
  return import(url);
}

function readOptionalSource(realRoot, relPath) {
  try {
    const filePath = resolveSafeFile(realRoot, relPath);
    if (!filePath) return '';
    return readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

/**
 * 加载只读 Powertools 桥接句柄。
 * - 若未安装，返回 { available: false, mode: 'standalone' }
 * - 若版本结构不兼容，返回 { available: false, mode: 'degraded', version, reason }
 */
export async function loadPowertoolsBridge({ home, powertoolsDir } = {}) {
  const found = discoverPowertools({ home, powertoolsDir });
  if (!found.installed) {
    return { available: false, mode: 'standalone', version: '', reason: found.reason };
  }
  const cacheBust = found.cacheBust || `${found.version}-${lstatSync(join(found.root, 'plugin.json')).mtimeMs}`;
  try {
    const [
      nativeHost,
      nativeCache,
      sessionParser,
      analytics,
      dashboardMod,
      pricing,
      quotaMod,
      locales,
      sshRemote,
      subagents,
      translatorMod,
      customCssMod,
      companionModsMod,
      acpDiscoveryMod,
    ] = await Promise.all([
      importOptionalModule(found.root, 'lib/native-host.mjs', cacheBust),
      importOptionalModule(found.root, 'lib/native-cache.mjs', cacheBust),
      importOptionalModule(found.root, 'lib/session-parser.mjs', cacheBust),
      importOptionalModule(found.root, 'lib/analytics.mjs', cacheBust),
      importOptionalModule(found.root, 'lib/dashboard.mjs', cacheBust).catch(() => null),
      importOptionalModule(found.root, 'lib/pricing.mjs', cacheBust),
      importOptionalModule(found.root, 'lib/quota.mjs', cacheBust).catch(() => null),
      importOptionalModule(found.root, 'lib/locales/index.mjs', cacheBust),
      importOptionalModule(found.root, 'lib/ssh-remote.mjs', cacheBust),
      importOptionalModule(found.root, 'lib/subagents.mjs', cacheBust),
      importOptionalModule(found.root, 'lib/translator.mjs', cacheBust).catch(() => null),
      importOptionalModule(found.root, 'lib/custom-css-themes.mjs', cacheBust).catch(() => null),
      importOptionalModule(found.root, 'lib/companion-mods.mjs', cacheBust).catch(() => null),
      importOptionalModule(found.root, 'lib/acp-discovery.mjs', cacheBust).catch(() => null),
    ]);

    if (
      typeof nativeHost?.nativeSource !== 'function' ||
      typeof nativeHost?.nativeBundleHash !== 'function' ||
      typeof nativeHost?.pricedSession !== 'function' ||
      typeof sessionParser?.parseSessionData !== 'function' ||
      typeof analytics?.usageDashboard !== 'function' ||
      typeof pricing?.createPricingStore !== 'function' ||
      typeof pricing?.createExchangeRateStore !== 'function' ||
      typeof pricing?.estimateCost !== 'function'
    ) {
      return {
        available: false,
        mode: 'degraded',
        version: found.version,
        reason: 'incompatible-powertools-exports',
      };
    }

    const betaAiSource = readOptionalSource(found.root, 'lib/native-beta-ai.js');
    const nativeI18nSource = readOptionalSource(found.root, 'lib/native-i18n.js');

    return {
      available: true,
      mode: 'bridged',
      root: found.root,
      version: found.version,
      cacheBust,
      nativeSource: nativeHost.nativeSource,
      nativeBundleHash: nativeHost.nativeBundleHash,
      pricedSession: nativeHost.pricedSession,
      compactStateForRenderer: typeof nativeHost?.compactStateForRenderer === 'function'
        ? nativeHost.compactStateForRenderer
        : null,
      loadCustomI18n: typeof nativeHost?.loadCustomI18n === 'function'
        ? nativeHost.loadCustomI18n
        : null,
      declaredNativeNames: typeof nativeCache?.declaredNativeNames === 'function'
        ? nativeCache.declaredNativeNames
        : fallbackDeclaredNativeNames,
      parseSessionData: sessionParser.parseSessionData,
      parseTurnToolDetails: typeof sessionParser?.parseTurnToolDetails === 'function'
        ? sessionParser.parseTurnToolDetails
        : null,
      usageDashboard: analytics.usageDashboard,
      encodeCompactRows: typeof dashboardMod?.encodeCompactRows === 'function'
        ? dashboardMod.encodeCompactRows
        : null,
      extractAccountSwitchTimestamps: typeof dashboardMod?.extractAccountSwitchTimestamps === 'function'
        ? dashboardMod.extractAccountSwitchTimestamps
        : null,
      createPricingStore: pricing.createPricingStore,
      createExchangeRateStore: pricing.createExchangeRateStore,
      estimateCost: pricing.estimateCost,
      createQuotaTracker: typeof quotaMod?.createQuotaTracker === 'function'
        ? quotaMod.createQuotaTracker
        : null,
      builtinCssThemes: customCssMod?.BUILTIN_CSS_THEMES && typeof customCssMod.BUILTIN_CSS_THEMES === 'object'
        ? customCssMod.BUILTIN_CSS_THEMES
        : null,
      resolveCustomCssTheme: typeof customCssMod?.resolveCustomCssTheme === 'function'
        ? customCssMod.resolveCustomCssTheme
        : null,
      listCompanionMods: typeof companionModsMod?.listCompanionMods === 'function'
        ? companionModsMod.listCompanionMods
        : null,
      discoverExternalAcpSources: typeof acpDiscoveryMod?.discoverExternalAcpSources === 'function'
        ? acpDiscoveryMod.discoverExternalAcpSources
        : null,
      getLocalePack: typeof locales?.getLocalePack === 'function' ? locales.getLocalePack : null,
      supportedLanguages: Array.isArray(locales?.SUPPORTED_LANGUAGES) ? locales.SUPPORTED_LANGUAGES : [],
      createRemoteTelemetryBridge: typeof sshRemote?.createRemoteTelemetryBridge === 'function'
        ? sshRemote.createRemoteTelemetryBridge
        : null,
      validateSshDestination: typeof sshRemote?.validateSshDestination === 'function'
        ? sshRemote.validateSshDestination
        : null,
      summarizeSubagentSession: typeof subagents?.summarizeSubagentSession === 'function'
        ? subagents.summarizeSubagentSession
        : null,
      shortSubagentModel: typeof subagents?.shortSubagentModel === 'function'
        ? subagents.shortSubagentModel
        : null,
      createThinkingTranslator: typeof translatorMod?.createThinkingTranslator === 'function'
        ? translatorMod.createThinkingTranslator
        : null,
      betaAiSource,
      nativeI18nSource,
    };
  } catch (error) {
    return {
      available: false,
      mode: 'degraded',
      version: found.version,
      reason: error?.message || 'bridge-load-failed',
    };
  }
}

function buildWebBootstrapCode({ origin, scope, betaAiSource, nativeI18nSource }) {
  const betaStamp = betaAiSource
    ? createHash('sha256').update(betaAiSource).digest('hex').slice(0, 12)
    : '';
  // 零修改原版 Powertools 前端的秘诀：
  // 在原版 native-ui.js 执行之前，先把 globalThis.__agyPowertoolsHost 挂为基于 HTTPS fetch 的传输函数。
  // 原版 native-ui.js 直接调用 host(rawJson) 后，请求走 /__agy/powertools/rpc，
  // 响应再回调 globalThis.__agyPowertoolsReceive(id, reply)；网络异常也转成 { error } 回调避免未捕获异常。
  const webHostBootstrap = `
${WEB_TRANSPORT_SOURCE}
globalThis.createWebHostTransport=createWebHostTransport;
globalThis.__agyWebHostTransport=${JSON.stringify({ endpoint: WEB_HOST_ENDPOINT, scope })};
globalThis.__agyWebWritableSettings=${JSON.stringify(WEB_UI_SETTING_KEYS)};
(function(){
  const rawSend=createWebHostTransport(globalThis.__agyWebHostTransport);
  const safeHost=function(raw){
    let reqId=0;
    try{const parsed=JSON.parse(raw);if(Number.isSafeInteger(parsed?.id))reqId=parsed.id;}catch{}
    Promise.resolve(rawSend(raw)).catch(function(err){
      if(reqId>0&&typeof globalThis.__agyPowertoolsReceive==='function'){
        globalThis.__agyPowertoolsReceive(reqId,{error:err?.message||'连接中断'});
      }
    });
  };
  safeHost.__agyWebTransport=true;
  globalThis.__agyPowertoolsHost=safeHost;
  globalThis.__agyPowertoolsPasteHost=safeHost;
})();
(function(){
  if(document.getElementById('agy-mobile-web-readonly-style'))return;
  const style=document.createElement('style');
  style.id='agy-mobile-web-readonly-style';
  style.textContent='[data-testid="agy-price-refresh"]{display:none!important}';
  (document.head||document.documentElement)?.appendChild(style);
})();
`;

  const betaSetup = betaAiSource
    ? `if(!globalThis.__agyBetaAi||globalThis.__agyBetaAi.__stamp!==${JSON.stringify(betaStamp)}){delete globalThis.__agyBetaAi;\n${betaAiSource}\nif(globalThis.__agyBetaAi)globalThis.__agyBetaAi.__stamp=${JSON.stringify(betaStamp)};}\n`
    : '';

  const fallbackCode = nativeI18nSource
    ? `
globalThis.__agyDisposeWebTranslationFallback=function(){
  const fb=globalThis.__agyWebTranslationFallback;
  if(!fb)return;
  delete globalThis.__agyWebTranslationFallback;
  try{fb.betaAi?.dispose?.();}catch{}
  try{fb.localizer?.dispose?.();}catch{}
};
globalThis.__agyStartWebTranslationFallback=function(){
  if(globalThis.__agyPowertools||globalThis.__agyWebTranslationFallback)return;
  if(!document.head||!document.body)return;
  const webConfig=globalThis.__agyWebHostTransport;
  if(!webConfig)return;
  try{if(!globalThis.__agyI18n){${nativeI18nSource}}}catch{}
  const state={localizer:globalThis.__agyLocalization||null,betaAi:null};
  globalThis.__agyWebTranslationFallback=state;
  const opts={...(globalThis.__agyInitialSettings||{})};
  const applyLocalizer=()=>{
    const active=opts.enabled!==false&&opts.localizeHostUi!==false;
    try{state.localizer?.apply?.(active?(opts.language||'zh-CN'):'en',false,true);}catch{}
  };
  applyLocalizer();
};
`
    : '';

  return `if(location.origin===${JSON.stringify(origin)}&&window===window.top){\n${webHostBootstrap}\n${betaSetup}\n${fallbackCode}\n}\n`;
}

const MAX_CUSTOM_CSS_BYTES = 256 * 1024;
const CUSTOM_CSS_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

/**
 * 纯只读加载桌面端 Powertools 的自定义 CSS 主题（绝不调用可能写盘的 materialize/迁移逻辑）。
 */
export function readCustomCssReadOnly({ dataDir, themeId = 'default', builtinThemes = null } = {}) {
  const activeId = typeof themeId === 'string' && CUSTOM_CSS_ID_RE.test(themeId.trim()) ? themeId.trim() : 'default';
  const readBounded = filePath => {
    try {
      if (!filePath || !existsSync(filePath)) return null;
      const st = lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_CUSTOM_CSS_BYTES) return null;
      return readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }
  };
  let css = '';
  if (dataDir && existsSync(dataDir)) {
    try {
      const rootStat = lstatSync(dataDir);
      if (rootStat.isDirectory() && !rootStat.isSymbolicLink()) {
        const realRoot = realpathSync(dataDir);
        if (activeId === 'default') {
          let defaultFile = null;
          try { defaultFile = resolveSafeFile(realRoot, 'custom.css'); } catch {}
          css = readBounded(defaultFile) ?? '';
        } else {
          const themeRel = `themes/${activeId}.css`;
          const rawThemePath = join(realRoot, themeRel);
          let isSymlink = false;
          try { isSymlink = lstatSync(rawThemePath).isSymbolicLink(); } catch {}
          if (!isSymlink) {
            let themeFile = null;
            try { themeFile = resolveSafeFile(realRoot, themeRel); } catch {}
            const fromDisk = readBounded(themeFile);
            if (fromDisk !== null) css = fromDisk;
            else if (builtinThemes && typeof builtinThemes[activeId]?.css === 'string') {
              css = builtinThemes[activeId].css;
            }
          }
        }
      }
    } catch {}
  } else if (activeId !== 'default' && builtinThemes && typeof builtinThemes[activeId]?.css === 'string') {
    css = builtinThemes[activeId].css;
  }
  return { themeId: activeId, css };
}

/**
 * 基于只读桥接的官方 Powertools 生成手机端增强 bundle（零修改官方 Powertools 源码）。
 */
export function buildBridgedMobileBundle({ bridge, origin, targetBundleSource, settings, dataDir, fxRates, customCss = '', scope = 'web' }) {
  if (!bridge?.available) throw new Error('Powertools 桥接未就绪');
  if (!['web', 'ssh_web'].includes(scope)) throw new Error('移动 bundle 范围无效');
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password) {
    throw new Error('移动 bundle 必须使用固定的同源 HTTPS 来源');
  }
  if (typeof targetBundleSource !== 'string' || !targetBundleSource || Buffer.byteLength(targetBundleSource) > 32 * 1024 * 1024) {
    throw new Error('必须提供目标页面 bundle 源码（不超过 32 MiB）');
  }
  const declaredNames = bridge.declaredNativeNames(targetBundleSource);
  if (!declaredNames.length) throw new Error('目标页面 bundle 未声明原生组件');

  const uiSettings = publicWebSettings(settings);
  const resolvedCss = typeof customCss === 'string' && customCss
    ? customCss
    : (uiSettings.customCssEnabled === true
        ? readCustomCssReadOnly({
            dataDir,
            themeId: uiSettings.customCssTheme,
            builtinThemes: bridge.builtinCssThemes,
          }).css
        : '');
  const source = bridge.nativeSource(origin, declaredNames, {
    dataDir,
    settingsObj: uiSettings,
    customCss: resolvedCss,
    fxRates,
  });
  const bootstrap = buildWebBootstrapCode({
    origin,
    scope,
    betaAiSource: bridge.betaAiSource,
    nativeI18nSource: bridge.nativeI18nSource,
  });
  return {
    source: bootstrap + source,
    declaredNames,
    targetBundleHash: createHash('sha256').update(targetBundleSource).digest('hex'),
    bundleHash: `${bridge.version}:${bridge.nativeBundleHash()}`,
    settings: uiSettings,
    endpoint: WEB_HOST_ENDPOINT,
    startupMethods: [...WEB_HOST_STARTUP_METHODS],
  };
}
