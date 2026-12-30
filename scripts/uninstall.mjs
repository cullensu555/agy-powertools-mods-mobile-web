import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteFile } from '../lib/atomic-fs.mjs';
import { defaultCertDir } from '../lib/gateway-cert.mjs';
import { GatewayConfig, gatewayConfigPath } from '../lib/gateway-config.mjs';
import { manualCertRemovalGuide, removeTrust } from '../lib/gateway-trust.mjs';
import { PLUGIN_ID, pluginPaths } from '../lib/plugin-paths.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const FALLBACK_CLI_PATH = resolve(SCRIPT_DIR, '..', 'lib', 'gateway-cli.mjs');

export async function uninstallPlugin({
  home,
  purgeData = false,
  keepCert = false,
  removeTrustFn = removeTrust,
  stopGatewayFn,
  log,
} = {}) {
  const paths = pluginPaths(home);

  // 1. 先关闭所有自动拉起路径，避免运行中的 Sidecar / supervisor 在停网关瞬间把进程重新拉起：
  //    (a) 立即从 ~/.gemini/config/config.json 移除本插件注册项（不动其他插件）；
  //    (b) 若 ~/.agyhub/config.json 存在，将 web_enabled 与 ssh_web_enabled 置为 false。
  if (existsSync(paths.configPath)) {
    try {
      const config = JSON.parse(readFileSync(paths.configPath, 'utf8'));
      if (config?.plugins && Object.hasOwn(config.plugins, PLUGIN_ID)) {
        delete config.plugins[PLUGIN_ID];
        atomicWriteFile(paths.configPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
      }
    } catch {}
  }

  const gwConfigPath = gatewayConfigPath({ home: paths.home });
  if (existsSync(gwConfigPath)) {
    try {
      const gwCfg = GatewayConfig.load({ home: paths.home });
      if (gwCfg.web_enabled || gwCfg.ssh_web_enabled) {
        gwCfg.web_enabled = false;
        gwCfg.ssh_web_enabled = false;
        gwCfg.save();
      }
    } catch {}
  }

  // 2. 再安全停止仅由本插件登记的后台网关进程（优先已安装 CLI，缺失时回退本脚本附带 CLI）
  const installedCliPath = join(paths.installedDir, 'lib', 'gateway-cli.mjs');
  const cliPath = existsSync(installedCliPath) ? installedCliPath : FALLBACK_CLI_PATH;
  if (typeof stopGatewayFn === 'function') {
    try {
      await stopGatewayFn({ cliPath, home: paths.home });
    } catch {}
  } else if (existsSync(cliPath)) {
    try {
      execFileSync(process.execPath, [cliPath, 'stop'], {
        timeout: 15000,
        stdio: 'ignore',
        env: { ...process.env, HOME: paths.home },
      });
    } catch {}
  }

  // 3. 默认尝试自动移除本机系统信任列表中的当前与历史轮换旧根证书（未安装时静默跳过，失败不阻塞卸载）
  const certDir = defaultCertDir({ home: paths.home });
  let certCleanup = {
    ok: true,
    removed: false,
    needsManual: false,
    reason: 'skipped',
    sha1: '',
    oldSha1: '',
    oldCertCleanup: null,
    guide: manualCertRemovalGuide(),
  };
  if (!keepCert) {
    try {
      certCleanup = await removeTrustFn(certDir, {
        home: paths.home,
        log: typeof log === 'function' ? log : () => {},
      });
    } catch {
      certCleanup = {
        ok: false,
        removed: false,
        needsManual: true,
        reason: 'error',
        sha1: '',
        oldSha1: '',
        oldCertCleanup: null,
        guide: manualCertRemovalGuide(),
      };
    }
  }

  // 4. 删除插件安装目录（及可选私有数据目录）
  if (existsSync(paths.installedDir)) {
    const st = lstatSync(paths.installedDir);
    if (st.isSymbolicLink()) throw new Error('拒绝删除符号链接目录');
    rmSync(paths.installedDir, { recursive: true, force: true });
  }

  if (purgeData && existsSync(paths.dataDir)) {
    const st = lstatSync(paths.dataDir);
    if (!st.isSymbolicLink()) rmSync(paths.dataDir, { recursive: true, force: true });
  }

  return {
    ok: true,
    id: PLUGIN_ID,
    removedDir: paths.installedDir,
    purgedData: Boolean(purgeData),
    certCleanup,
  };
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  (async () => {
    try {
      const args = process.argv.slice(2);
      const homeIdx = args.indexOf('--home');
      const home = homeIdx >= 0 ? args[homeIdx + 1] : undefined;
      const purgeData = args.includes('--purge-data');
      const keepCert = args.includes('--keep-cert');
      const wantJson = args.includes('--json');
      const result = await uninstallPlugin({
        home,
        purgeData,
        keepCert,
        log: wantJson ? () => {} : msg => console.log(msg),
      });
      if (wantJson) {
        console.log(JSON.stringify(result));
      } else {
        console.log(`已卸载 ${result.id}`);
        if (!purgeData) {
          console.log('说明：插件私有设置与 ~/.agyhub 证书/口令文件已保留；如需一并清除私有数据可加 --purge-data。');
        }
        if (result.certCleanup?.removed) {
          console.log('本机系统信任列表中的本地根证书已自动移除。');
        } else if (result.certCleanup?.needsManual) {
          console.log('注意：本机系统信任列表中的本地根证书未能自动完全移除，请手动删除。');
        }
        console.log('');
        console.log('【重要：移除电脑与手机上已安装的根证书】');
        for (const line of result.certCleanup?.guide || manualCertRemovalGuide()) {
          console.log(line);
        }
      }
    } catch (err) {
      console.error('卸载失败：' + (err?.message || err));
      process.exitCode = 1;
    }
  })();
}
