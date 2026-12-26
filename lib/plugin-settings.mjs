import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWriteFile } from './atomic-fs.mjs';
import { pluginPaths } from './plugin-paths.mjs';
import { DEFAULT_WEB_SETTINGS, normalizeWebSettings, publicWebSettings } from './web-ui-settings.mjs';

export const DEFAULT_PLUGIN_SETTINGS = Object.freeze({
  powertoolsBridgeEnabled: true,
  sidebarEntryEnabled: true,
  language: 'auto', // 'auto' | 'zh-CN' | 'en'
});

function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * 只读读取官方 Powertools 的非敏感设置（语言、展示偏好等）。
 * 绝不写入或修改 Powertools 的任何文件。
 */
export function readPowertoolsSettingsReadOnly(home) {
  const paths = pluginPaths(home);
  return readJsonSafe(paths.powertoolsSettingsPath) || {};
}

export function normalizePluginSettings(raw = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    powertoolsBridgeEnabled: typeof source.powertoolsBridgeEnabled === 'boolean'
      ? source.powertoolsBridgeEnabled
      : DEFAULT_PLUGIN_SETTINGS.powertoolsBridgeEnabled,
    sidebarEntryEnabled: typeof source.sidebarEntryEnabled === 'boolean'
      ? source.sidebarEntryEnabled
      : DEFAULT_PLUGIN_SETTINGS.sidebarEntryEnabled,
    language: ['auto', 'zh-CN', 'en'].includes(source.language)
      ? source.language
      : DEFAULT_PLUGIN_SETTINGS.language,
  };
}

export function createPluginSettingsStore(home) {
  const paths = pluginPaths(home);
  const filePath = paths.pluginSettingsPath;
  let cached = normalizePluginSettings(readJsonSafe(filePath));

  const save = next => {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    atomicWriteFile(filePath, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  };

  return {
    get() {
      const disk = readJsonSafe(filePath);
      if (disk) cached = normalizePluginSettings(disk);
      return { ...cached };
    },
    set(patch = {}) {
      const next = normalizePluginSettings({ ...this.get(), ...patch });
      cached = next;
      save(next);
      return { ...next };
    },
    resolveLanguage() {
      const current = this.get();
      if (current.language === 'zh-CN' || current.language === 'en') return current.language;
      const pt = readPowertoolsSettingsReadOnly(home);
      if (typeof pt.language === 'string' && pt.language.startsWith('en')) return 'en';
      return 'zh-CN';
    },
  };
}

/**
 * 手机网页端的独立设置存储：
 * - 首次/未覆写字段只读继承本机 Powertools 的公开偏好（语言、紧凑布局、思考块展开等）
 * - 网页端修改的显示设置写入本插件自己的 plugin_data/web-settings.json，绝不写回 Powertools
 */
export function createWebSettingsStore({ home, readPowertoolsSettings = readPowertoolsSettingsReadOnly } = {}) {
  const paths = pluginPaths(home);
  const filePath = paths.webSettingsPath;

  const readOverrides = () => readJsonSafe(filePath) || {};

  const get = () => {
    const inherited = readPowertoolsSettings(home) || {};
    const overrides = readOverrides();
    return normalizeWebSettings({ ...DEFAULT_WEB_SETTINGS, ...inherited, ...overrides });
  };

  const set = patch => {
    const nextOverrides = { ...readOverrides(), ...(patch && typeof patch === 'object' ? patch : {}) };
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    atomicWriteFile(filePath, JSON.stringify(nextOverrides, null, 2) + '\n', { mode: 0o600 });
    return publicWebSettings(get());
  };

  // 仅清除本插件私有 web-settings.json 覆写，使网页端重新完整继承桌面端 Powertools 设置，绝不修改 Powertools 文件。
  const reset = () => {
    try {
      if (existsSync(filePath)) unlinkSync(filePath);
    } catch {}
    return publicWebSettings(get());
  };

  return { get, set, reset };
}
