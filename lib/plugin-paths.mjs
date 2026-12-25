import { homedir } from 'node:os';
import { join } from 'node:path';

export const PLUGIN_ID = 'agy-powertools-mods-mobile-web';
export const POWERTOOLS_PLUGIN_ID = 'agy-powertools';

export function resolveHome(home) {
  return typeof home === 'string' && home.trim() ? home : (process.env.HOME || homedir());
}

export function pluginPaths(home) {
  const baseHome = resolveHome(home);
  const configRoot = join(baseHome, '.gemini', 'config');
  const appDataDir = join(baseHome, '.gemini', 'antigravity');
  const dataDir = join(appDataDir, 'plugin_data', PLUGIN_ID);
  const powertoolsDataDir = join(appDataDir, 'plugin_data', POWERTOOLS_PLUGIN_ID);
  return {
    home: baseHome,
    configRoot,
    configPath: join(configRoot, 'config.json'),
    pluginsDir: join(configRoot, 'plugins'),
    installedDir: join(configRoot, 'plugins', PLUGIN_ID),
    powertoolsDir: join(configRoot, 'plugins', POWERTOOLS_PLUGIN_ID),
    appDataDir,
    dataDir,
    webAssetDir: join(dataDir, 'web'),
    webHostConfigPath: join(dataDir, 'web-host.json'),
    webSettingsPath: join(dataDir, 'web-settings.json'),
    pluginSettingsPath: join(dataDir, 'settings.json'),
    powertoolsDataDir,
    powertoolsSettingsPath: join(powertoolsDataDir, 'settings.json'),
  };
}
