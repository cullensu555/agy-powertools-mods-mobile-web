import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteFile } from '../lib/atomic-fs.mjs';
import { PLUGIN_ID, pluginPaths } from '../lib/plugin-paths.mjs';

export function uninstallPlugin({ home, purgeData = false } = {}) {
  const paths = pluginPaths(home);

  // 先尝试使用已安装的网关 CLI 安全停止仅由本插件登记的网关进程
  const cliPath = join(paths.installedDir, 'lib', 'gateway-cli.mjs');
  if (existsSync(cliPath)) {
    try {
      execFileSync(process.execPath, [cliPath, 'stop'], {
        timeout: 15000,
        stdio: 'ignore',
        env: { ...process.env, HOME: paths.home },
      });
    } catch {}
  }

  // 从 config.json 移除本插件注册，不动其他插件
  if (existsSync(paths.configPath)) {
    try {
      const config = JSON.parse(readFileSync(paths.configPath, 'utf8'));
      if (config?.plugins && Object.hasOwn(config.plugins, PLUGIN_ID)) {
        delete config.plugins[PLUGIN_ID];
        atomicWriteFile(paths.configPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
      }
    } catch {}
  }

  if (existsSync(paths.installedDir)) {
    const st = lstatSync(paths.installedDir);
    if (st.isSymbolicLink()) throw new Error('拒绝删除符号链接目录');
    rmSync(paths.installedDir, { recursive: true, force: true });
  }

  if (purgeData && existsSync(paths.dataDir)) {
    const st = lstatSync(paths.dataDir);
    if (!st.isSymbolicLink()) rmSync(paths.dataDir, { recursive: true, force: true });
  }

  return { ok: true, id: PLUGIN_ID, removedDir: paths.installedDir, purgedData: Boolean(purgeData) };
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  try {
    const args = process.argv.slice(2);
    const homeIdx = args.indexOf('--home');
    const home = homeIdx >= 0 ? args[homeIdx + 1] : undefined;
    const purgeData = args.includes('--purge-data');
    const result = uninstallPlugin({ home, purgeData });
    if (args.includes('--json')) {
      console.log(JSON.stringify(result));
    } else {
      console.log(`已卸载 ${result.id}`);
      if (!purgeData) {
        console.log('说明：插件私有设置与 ~/.agyhub 证书/口令已保留；如需一并清除私有数据可加 --purge-data。');
      }
    }
  } catch (err) {
    console.error('卸载失败：' + (err?.message || err));
    process.exitCode = 1;
  }
}
