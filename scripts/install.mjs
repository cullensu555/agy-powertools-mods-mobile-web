import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteFile } from '../lib/atomic-fs.mjs';
import { defaultCertDir, existingCaHasNameConstraints } from '../lib/gateway-cert.mjs';
import { PLUGIN_ID, pluginPaths } from '../lib/plugin-paths.mjs';

const INSTALL_ITEMS = [
  'plugin.json',
  'package.json',
  'LICENSE',
  'README.md',
  'README_EN.md',
  'assets',
  'lib',
  'gateway/assets',
  'sidecars',
  'scripts',
];

function assertSafeTarget(targetPath) {
  if (!existsSync(targetPath)) return;
  const st = lstatSync(targetPath);
  if (st.isSymbolicLink()) throw new Error(`拒绝操作符号链接路径: ${targetPath}`);
}

export function installPlugin({ source, home } = {}) {
  const srcRoot = resolve(source || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const manifest = JSON.parse(readFileSync(join(srcRoot, 'plugin.json'), 'utf8'));
  if (manifest?.name !== PLUGIN_ID) throw new Error('plugin.json 标识不匹配');

  const paths = pluginPaths(home);
  mkdirSync(paths.pluginsDir, { recursive: true, mode: 0o700 });
  assertSafeTarget(paths.installedDir);

  const stageDir = `${paths.installedDir}.staging-${process.pid}-${Date.now()}`;
  try {
    mkdirSync(stageDir, { recursive: true, mode: 0o755 });
    for (const rel of INSTALL_ITEMS) {
      const from = join(srcRoot, rel);
      if (!existsSync(from)) continue;
      const to = join(stageDir, rel);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to, { recursive: true, dereference: false });
    }
    const cliPath = join(stageDir, 'lib', 'gateway-cli.mjs');
    if (existsSync(cliPath)) chmodSync(cliPath, 0o755);

    if (existsSync(paths.installedDir)) {
      rmSync(paths.installedDir, { recursive: true, force: true });
    }
    cpSync(stageDir, paths.installedDir, { recursive: true, dereference: false });
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }

  // 注册启用到 ~/.gemini/config/config.json（保留其他插件配置不动）
  mkdirSync(paths.configRoot, { recursive: true, mode: 0o700 });
  let config = {};
  if (existsSync(paths.configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(paths.configPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed;
    } catch {}
  }
  config.plugins ||= {};
  config.plugins[PLUGIN_ID] = { enabled: true };
  atomicWriteFile(paths.configPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });

  // 检查是否存在旧版无 Name Constraints 的本地根 CA：
  // 若存在，安全停止仅由本插件登记的旧网关进程，避免其继续在内存中使用旧证书。
  const certDir = defaultCertDir({ home: paths.home });
  const legacyCaDetected = existingCaHasNameConstraints(certDir) === false;
  if (legacyCaDetected) {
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
  }

  return {
    ok: true,
    id: PLUGIN_ID,
    version: manifest.version,
    installedDir: paths.installedDir,
    dataDir: paths.dataDir,
    legacyCaDetected,
  };
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  try {
    if (major < 22 || (major === 22 && minor < 13)) {
      throw new Error('需要 Node.js 22.13 或更高版本');
    }
    const args = process.argv.slice(2);
    const homeIdx = args.indexOf('--home');
    const home = homeIdx >= 0 ? args[homeIdx + 1] : undefined;
    const result = installPlugin({ home });
    if (args.includes('--json')) {
      console.log(JSON.stringify(result));
    } else {
      console.log(`已安装 ${result.id} v${result.version}`);
      console.log(`安装目录：${result.installedDir}`);
      if (result.legacyCaDetected) {
        console.log('');
        console.log('[安全升级提醒] 检测到旧版缺少名称限制（Name Constraints）的本地根证书。');
        console.log('已停止本插件旧网关进程；下次启动网页访问或点击「安装本机证书」时将自动重新生成 1 年期受限新根证书。');
        console.log('届时请在电脑（钥匙串 / certmgr.msc）与手机（iOS 描述文件 / Android 受信任凭据）上移除旧的 Antigravity Local CA，并重新安装信任新证书。');
        console.log('');
      }
      console.log('请重新打开 Antigravity 以加载 Mobile Web Access 面板（安装过程未关闭客户端）。');
    }
  } catch (err) {
    console.error('安装失败：' + (err?.message || err));
    process.exitCode = 1;
  }
}
