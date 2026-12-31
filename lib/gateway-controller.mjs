import qrcode from './vendor/qrcode.cjs';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIN_NODE_VERSION = [22, 13, 0];
const DEFAULT_STATUS_CACHE_TTL_MS = 8000;
let cachedWinConsoleNode = undefined;

function parseNodeVersion(raw) {
  const m = String(raw || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function versionAtLeast(actual, min = MIN_NODE_VERSION) {
  if (!actual) return false;
  for (let i = 0; i < 3; i += 1) {
    if (actual[i] > min[i]) return true;
    if (actual[i] < min[i]) return false;
  }
  return true;
}

/**
 * Windows 上 Sidecar 默认由 GUI 子系统的 Antigravity.exe + ELECTRON_RUN_AS_NODE=1 运行，
 * 每次派生都会触发 Windows 应用启动忙光标（IDC_APPSTARTING）。
 * 若本机安装了满足 >=22.13 的控制台版 node.exe，优先选用它执行 .mjs 子进程并剥离 ELECTRON_RUN_AS_NODE；
 * 否则回退到当前 process.execPath（配合 windowsHide: true）。
 */
export function resolveJsRuntime({
  platform = process.platform,
  execPath = process.execPath,
  env = process.env,
  fileExists = existsSync,
  probeVersion,
} = {}) {
  if (platform !== 'win32') {
    return { cmd: execPath, stripElectronRunAsNode: false };
  }
  const useCache = platform === process.platform && execPath === process.execPath && env === process.env && fileExists === existsSync && !probeVersion;
  if (useCache && cachedWinConsoleNode !== undefined) {
    return cachedWinConsoleNode
      ? { cmd: cachedWinConsoleNode, stripElectronRunAsNode: true }
      : { cmd: execPath, stripElectronRunAsNode: false };
  }

  const candidates = [];
  const seen = new Set();
  const pushCandidate = p => {
    if (!p || typeof p !== 'string') return;
    const key = p.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(p);
  };

  const rawPath = env?.PATH || env?.Path || '';
  for (const dir of String(rawPath).split(';')) {
    const trimmed = dir.trim().replace(/^"|"$/g, '');
    if (trimmed) pushCandidate(join(trimmed, 'node.exe'));
  }
  const programFiles = env?.ProgramFiles || 'C:\\Program Files';
  pushCandidate(join(programFiles, 'nodejs', 'node.exe'));
  if (env?.LOCALAPPDATA) {
    pushCandidate(join(env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe'));
  }

  const cleanEnv = { ...env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;

  const checkVer = probeVersion || (candidate => {
    try {
      return execFileSync(candidate, ['-p', 'process.versions.node'], {
        timeout: 2000,
        windowsHide: true,
        encoding: 'utf8',
        env: cleanEnv,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return '';
    }
  });

  let found = null;
  for (const candidate of candidates) {
    if (!fileExists(candidate)) continue;
    if (versionAtLeast(parseNodeVersion(checkVer(candidate)))) {
      found = candidate;
      break;
    }
  }
  if (useCache) cachedWinConsoleNode = found;
  return found
    ? { cmd: found, stripElectronRunAsNode: true }
    : { cmd: execPath, stripElectronRunAsNode: false };
}

export function writeGatewayClipboard(value) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'darwin') { reject(new Error('当前平台不支持原生复制')); return; }
    const child = spawn('/usr/bin/pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('error', () => reject(new Error('复制失败，请重试')));
    child.on('close', code => code === 0 ? resolve() : reject(new Error('复制失败，请重试')));
    child.stdin.on('error', () => reject(new Error('复制失败，请重试')));
    child.stdin.end(value);
  });
}

export function createGatewayController({
  binary = fileURLToPath(new URL('./gateway-cli.mjs', import.meta.url)),
  run,
  home,
  env = process.env,
  clipboard = writeGatewayClipboard,
  statusCacheTtlMs = DEFAULT_STATUS_CACHE_TTL_MS,
  now = () => Date.now(),
} = {}) {
  let statusCache = null;
  const clearStatusCache = () => { statusCache = null; };

  const execute = run || ((args, timeoutMs = 20000) => new Promise((resolve, reject) => {
    const isJsEntry = typeof binary === 'string' && binary.endsWith('.mjs');
    const runtime = isJsEntry ? resolveJsRuntime({ env }) : { cmd: binary, stripElectronRunAsNode: false };
    const cmd = isJsEntry ? runtime.cmd : binary;
    const cmdArgs = isJsEntry ? [binary, ...args] : args;
    const childEnv = { ...env, ...(home ? { HOME: home } : {}) };
    if (runtime.stripElectronRunAsNode) delete childEnv.ELECTRON_RUN_AS_NODE;
    execFile(cmd, cmdArgs, { timeout: timeoutMs, maxBuffer: 1024 * 1024, encoding: 'utf8', windowsHide: true, env: childEnv }, (error, stdout) => {
      // stderr不回传，避免命令诊断包含本机路径或访问口令。
      if (error) { reject(new Error('网关命令执行失败，请检查网关状态')); return; }
      try { resolve(JSON.parse(stdout.trim())); } catch { reject(new Error('网关返回格式无效')); }
    });
  }));
  const dispatch = async request => {
    if (!run && !existsSync(binary)) return { ok: false, available: false, error: '尚未安装融合网关内核' };
    const kind = request.kind === 'web' || request.kind === 'ssh_web' ? request.kind : null;
    if (request.method === 'gateway.status') {
      const ttl = Number.isFinite(statusCacheTtlMs) && statusCacheTtlMs > 0 ? statusCacheTtlMs : 0;
      if (ttl > 0 && request.force !== true && statusCache && now() - statusCache.at < ttl) {
        return statusCache.value;
      }
    } else if (request.method !== 'gateway.hosts' && request.method !== 'gateway.qr' && request.method !== 'gateway.copyLink') {
      // 任意写/状态变更操作前立即失效 status 缓存，确保紧随其后的查询读取实时状态
      clearStatusCache();
    }
    if (request.method === 'gateway.setEnabled') {
      if (!kind || typeof request.enabled !== 'boolean') throw new Error('网关开关参数无效');
      if (kind === 'ssh_web' && request.enabled && (typeof request.target !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(request.target))) throw new Error('请选择有效的 SSH 主机');
    }
    if (['gateway.setEnabled','gateway.rotateToken','gateway.reconcile'].includes(request.method)) {
      const state = await execute(['status']);
      const legacyActive = ['web','ssh_web'].some(name => (state[name]?.running || state[name]?.starting) && state[name]?.current !== true && state[name]?.owned !== true);
      if (legacyActive) return { ok: false, error: '旧 AgyHub 网关仍在运行，请先退出旧 App 并完成服务迁移' };
    }
    if (request.method === 'gateway.copyLink') {
      if (!kind) throw new Error('访问类型无效');
      const state = await execute(['status']);
      const item = state[kind];
      if (!item?.running || typeof item.url !== 'string' || !item.url.startsWith('https://') || item.url.length > 2048) throw new Error('请先启动网页访问');
      await clipboard(item.url);
      return { ok: true };
    }
    if (request.method === 'gateway.qr') {
      if (!kind) throw new Error('访问类型无效');
      const state = await execute(['status']);
      const item = state[kind];
      if (!item?.running || typeof item.url !== 'string' || !item.url.startsWith('https://') || item.url.length > 2048) throw new Error('请先启动网页访问');
      const code = qrcode(0, 'M');
      code.addData(item.url); code.make();
      return { ok: true, dataUrl: code.createDataURL(4, 16), url: item.url };
    }
    if (request.method === 'gateway.reconcile') {
      const state = await execute(['status']);
      const needsCaUpgrade = state.ca_has_name_constraints === false;
      for (const name of ['web', 'ssh_web']) {
        const item = state[name];
        if (!item?.enabled || item.starting) continue;
        // 仅当检测到现有根 CA 缺少 Name Constraints 时，主动重启本插件自有运行中网关以立即触发安全轮换
        const restartForCaUpgrade = needsCaUpgrade && item.running && item.owned === true;
        if (item.running && !restartForCaUpgrade) continue;
        if (restartForCaUpgrade) {
          await execute([name === 'web' ? 'stop-web' : 'stop-ssh-web']);
        }
        let result;
        if (name === 'web') result = await execute(['start-web']);
        else if (typeof item.target === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(item.target)) result = await execute(['start-ssh-web', '--target', item.target]);
        else continue;
        if (result?.ok !== true) return { ok: false };
      }
      return { ok: true };
    }
    if (request.method === 'gateway.trustCert') {
      // 安装根证书会弹系统密码/Touch ID 授权框，给足 185 秒等待用户确认
      return execute(['trust-cert', '--json'], 185000);
    }
    if (request.method === 'gateway.removeOldCert') {
      // 按精确旧 SHA-1 清理本机钥匙串/根存储中的旧 CA，可能弹系统授权框
      return execute(['untrust-cert', '--old', '--json'], 185000);
    }
    if (request.method === 'gateway.dismissCertNotice') {
      return execute(['dismiss-cert-notice']);
    }
    if (request.method === 'gateway.stopOwned') {
      // 仅停止由本插件自己拉起的网关进程（绝不触碰旧版独立 AgyHub App，也不改动 web_enabled 持久化配置）
      const state = await execute(['status'], 5000);
      const stopped = [];
      for (const name of ['web', 'ssh_web']) {
        const item = state[name];
        if (!item || item.owned !== true || (!item.running && !item.starting)) continue;
        const res = await execute([name === 'web' ? 'stop-web' : 'stop-ssh-web'], 5000);
        if (res?.ok !== false) stopped.push(name);
      }
      return { ok: true, stopped };
    }
    const commands = { 'gateway.status': ['status'], 'gateway.hosts': ['ssh-hosts'], 'gateway.rotateToken': ['rotate-token'] };
    let args = commands[request.method];
    if (request.method === 'gateway.setEnabled') {
      if (!kind || typeof request.enabled !== 'boolean') throw new Error('网关开关参数无效');
      if (kind === 'ssh_web' && request.enabled && (typeof request.target !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(request.target))) throw new Error('请选择有效的 SSH 主机');
      // 禁用持久开关后再停止服务，避免旧守护把用户刚关闭的服务拉起。
      const saved = await execute(['set-enabled', kind, request.enabled ? '1' : '0']);
      if (saved.ok === false) return saved;
      if (kind === 'ssh_web' && request.enabled) {
        if (typeof request.target !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(request.target)) throw new Error('请选择有效的 SSH 主机');
        args = ['start-ssh-web', '--target', request.target];
      } else args = [request.enabled ? 'start-web' : kind === 'web' ? 'stop-web' : 'stop-ssh-web'];
    }
    if (!args) throw new Error('不支持此网关操作');
    const result = await execute(args);
    if (request.method !== 'gateway.status') return result;
    const service = value => ({ enabled: value?.enabled === true, running: value?.running === true, starting: value?.starting === true, url: value?.running ? value.url || '' : '', port: value?.port || 0, target: value?.target || '', error: value?.last_error || '' });
    const legacyActive = ['web','ssh_web'].some(name => (result[name]?.running || result[name]?.starting) && result[name]?.current !== true && result[name]?.owned !== true);
    const rawRot = result.ca_rotation && typeof result.ca_rotation === 'object' ? result.ca_rotation : null;
    const caRotation = rawRot ? {
      rotatedAt: rawRot.rotatedAt || '',
      reason: rawRot.reason || 'missing_name_constraints',
      source: rawRot.source || 'existing',
      oldSha1: rawRot.oldSha1 || '',
      newSha1: rawRot.newSha1 || '',
      hasLegacyDir: Boolean(rawRot.legacyDir),
    } : null;
    const formatted = {
      ok: true,
      available: true,
      legacyActive,
      version: result.version,
      web: service(result.web),
      ssh_web: service(result.ssh_web),
      caTrusted: result.ca_trusted === true,
      caHasNameConstraints: typeof result.ca_has_name_constraints === 'boolean' ? result.ca_has_name_constraints : null,
      caRotation,
    };
    const ttl = Number.isFinite(statusCacheTtlMs) && statusCacheTtlMs > 0 ? statusCacheTtlMs : 0;
    // starting 过渡态不缓存，避免启动就绪探测被缓存延迟
    if (ttl > 0 && !formatted.web.starting && !formatted.ssh_web.starting) {
      statusCache = { at: now(), value: formatted };
    } else {
      clearStatusCache();
    }
    return formatted;
  };
  let queue = Promise.resolve();
  return request => {
    const next = queue.then(() => dispatch(request));
    queue = next.catch(() => {});
    return next;
  };
}
