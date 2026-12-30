// 本地根 CA 信任检查与安装（macOS 钥匙串 + Windows 根存储）。
//
// 从 Rust 内核 gateway/src/trust.rs 移植。
//
// 关键判定方式：
//   不能只查钥匙串里有没有同名证书（用户可能导入了但未设为「始终信任」，或是旧 CA）。
//   macOS 直接让系统验证当前服务器证书能否通过 SSL 链校验：
//     /usr/bin/security verify-cert -c agy-gate.crt -p ssl -n localhost -L -q
//   返回 0 才是真的可信。

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import {
  CA_CERT,
  SRV_CERT,
  caSha1Fingerprint,
  clearCaRotation,
  readCaRotation,
} from './gateway-cert.mjs';
import { homeDir, outputTimeout } from './gateway-sys.mjs';

const CA_CN = 'Antigravity Local CA';

function loginKeychain(opts = {}) {
  return join(homeDir(opts.home), 'Library', 'Keychains', 'login.keychain-db');
}

function currentCaSha1(certDir) {
  try {
    return caSha1Fingerprint(readFileSync(join(certDir, CA_CERT), 'utf8'));
  } catch {
    return '';
  }
}

/** 当前服务器证书在本机是否受信任（本机浏览器打开不报不安全）。 */
export async function isTrusted(certDir, opts = {}) {
  const runner = opts.outputTimeout || outputTimeout;
  const platform = opts.platform || process.platform;
  const srv = join(certDir, SRV_CERT);
  if (!existsSync(srv)) return false;

  if (platform === 'darwin') {
    const out = await runner(
      '/usr/bin/security',
      ['verify-cert', '-c', srv, '-p', 'ssl', '-n', 'localhost', '-L', '-q'],
      5000,
    );
    return Boolean(out?.ok);
  }

  if (platform === 'win32') {
    // 必须按当前 CA 的精确 SHA-1 校验，避免被旧版同名 "Antigravity Local CA" 误判为已信任
    const sha1 = currentCaSha1(certDir);
    if (!sha1) return false;
    const out = await runner('certutil.exe', ['-user', '-verifystore', 'Root', sha1], 5000);
    return Boolean(out?.ok);
  }

  return false;
}

async function isCaTrusted(caCertPath, opts = {}) {
  const runner = opts.outputTimeout || outputTimeout;
  const platform = opts.platform || process.platform;
  if (!existsSync(caCertPath)) return false;

  if (platform === 'darwin') {
    const out = await runner(
      '/usr/bin/security',
      ['verify-cert', '-c', caCertPath, '-p', 'ssl', '-L', '-q'],
      5000,
    );
    return Boolean(out?.ok);
  }

  if (platform === 'win32') {
    let sha1 = '';
    try { sha1 = caSha1Fingerprint(readFileSync(caCertPath, 'utf8')); } catch {}
    if (!sha1) return false;
    const out = await runner('certutil.exe', ['-user', '-verifystore', 'Root', sha1], 5000);
    return Boolean(out?.ok);
  }

  return false;
}

/**
 * 安装根 CA 到系统信任库（先尝试用户级登录钥匙串，仅在需要时回退系统钥匙串）。
 * @returns {Promise<boolean>} 装完后经系统校验确认可信返回 true。
 */
export async function installTrust(certDir, force = false, opts = {}) {
  const runner = opts.outputTimeout || outputTimeout;
  const platform = opts.platform || process.platform;
  const log = typeof opts.log === 'function' ? opts.log : msg => process.stderr.write(`${msg}\n`);

  const caCert = join(certDir, CA_CERT);
  if (!existsSync(caCert)) {
    log(`  ✗ 根证书还不存在：${caCert}`);
    return false;
  }

  const trustedNow = async () => (await isTrusted(certDir, opts)) || (await isCaTrusted(caCert, opts));

  if (!force && (await trustedNow())) {
    log('  ✓ 根证书已受信任');
    return true;
  }

  if (platform === 'win32') {
    const out = await runner('certutil.exe', ['-user', '-addstore', 'Root', caCert], 120_000);
    if (out?.ok && (await trustedNow())) {
      log('  ✓ 已装入当前用户受信任根证书存储');
      return true;
    }
    log(`  ✗ 自动安装失败，请手动双击 ${caCert} 安装到「受信任的根证书颁发机构」`);
    return false;
  }

  if (platform !== 'darwin') {
    log(`  ! 当前平台需手动导入根证书：${caCert}`);
    return false;
  }

  log('  将把本地根证书加入钥匙串并设为受信任的根：');
  log(`    ${caCert}`);
  log(`  证书名：${CA_CN}`);
  log('  macOS 会弹窗要求输入登录密码（或指纹），这是系统行为。');

  const attempts = [
    {
      name: '登录钥匙串',
      args: ['add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', loginKeychain(opts), caCert],
    },
    {
      name: '系统钥匙串',
      args: ['add-trusted-cert', '-d', '-r', 'trustRoot', '-p', 'ssl', '-k', '/Library/Keychains/System.keychain', caCert],
    },
  ];

  for (const attempt of attempts) {
    const out = await runner('/usr/bin/security', attempt.args, 180_000);
    if (out?.ok) {
      if (await trustedNow()) {
        log(`  ✓ 已装入${attempt.name}并设为受信任的根`);
        log('  浏览器若仍提示不安全，完全退出浏览器再打开。');
        return true;
      }
      log(`  ! 已写入${attempt.name}，但系统验证仍不通过，继续尝试`);
      continue;
    }
    if (out) {
      const last = out.stderrText.trim().split(/\r?\n/).pop() || '';
      log(`  ! ${attempt.name}写入失败${last ? `：${last}` : ''}`);
      // 用户主动点取消时不弹第二个密码框
      if (last.includes('canceled') || last.includes('cancelled') || last.includes('-128')) {
        break;
      }
    } else {
      log(`  ! ${attempt.name}写入超时（密码框没有被确认）`);
    }
  }

  log(`  ✗ 自动安装没有成功，请手动双击 ${caCert} 并在钥匙串中将 "${CA_CN}" 设为「始终信任」。`);
  return false;
}

/** 返回各平台手动移除本地根证书的明确指引文本（卸载后展示给用户）。 */
export function manualCertRemovalGuide(sha1 = '') {
  const hashHint = sha1 ? `（SHA-1: ${sha1}）` : '';
  return [
    `如需手动移除根证书 "${CA_CN}"${hashHint}：`,
    '  - macOS：打开「钥匙串访问」→ 在「登录」与「系统」钥匙串中搜索 "Antigravity Local CA" → 核对 SHA-1 后右键删除。',
    '  - Windows：运行 certmgr.msc →「受信任的根证书颁发机构 → 证书」→ 删除 "Antigravity Local CA"。',
    '  - iPhone / iPad：设置 → 通用 → VPN 与设备管理 → 删除 "Antigravity Local CA" 描述文件（并检查 通用 → 关于本机 → 证书信任设置）。',
    '  - Android：设置 → 安全 → 加密与凭据 → 受信任的凭据 → 用户 → 找到 "Antigravity Local CA" 并移除。',
  ];
}

/** 返回旧根证书轮换后的清理与重新信任指引文本（覆盖电脑与手机）。 */
export function certRotationGuide(rotation = {}) {
  const oldSha1 = typeof rotation?.oldSha1 === 'string' ? rotation.oldSha1 : '';
  const newSha1 = typeof rotation?.newSha1 === 'string' ? rotation.newSha1 : '';
  const reasonText = rotation?.reason === 'missing_name_constraints'
    ? '检测到旧版根证书缺少 X.509 名称限制（Name Constraints），已自动重新生成 1 年期受限新根证书。'
    : '已自动重新生成新的本地根证书（1 年期，带 X.509 名称限制）。';
  const lines = [
    `[安全提示] ${reasonText}`,
    '请在电脑与手机上移除旧证书，并重新安装信任新证书：',
  ];
  if (oldSha1) lines.push(`  旧证书 SHA-1（需移除）: ${oldSha1}`);
  if (newSha1) lines.push(`  新证书 SHA-1（需信任）: ${newSha1}`);
  if (rotation?.legacyDir) {
    lines.push(`  旧目录残留提醒：检测到旧版 .agy-certs 目录（${rotation.legacyDir}），已跳过复用，建议确认后手动删除其中的旧私钥文件。`);
  }
  lines.push(...manualCertRemovalGuide(oldSha1));
  lines.push('然后重新信任新证书：');
  lines.push('  - 电脑端：在 Mobile Web Access 面板点击「安装本机证书」（或运行 `node lib/gateway-cli.mjs trust-cert`）。');
  lines.push('  - 手机端：重新下载 https://<局域网IP>:<端口>/__agy/ca.crt 安装并启用完全信任。');
  return lines;
}

async function keychainHasSha1(runner, keychainPath, sha1) {
  if (!sha1) return false;
  const out = await runner(
    '/usr/bin/security',
    ['find-certificate', '-a', '-Z', '-c', CA_CN, keychainPath],
    5000,
  );
  if (!out?.ok) return false;
  return out.stdoutText.toUpperCase().includes(sha1);
}

/** 从钥匙串中按精确 SHA-1 导出匹配的 PEM（仅用于先 remove-trusted-cert 再 delete-certificate）。 */
async function exportPemBySha1(runner, keychainPath, sha1) {
  if (!sha1) return '';
  const out = await runner(
    '/usr/bin/security',
    ['find-certificate', '-a', '-Z', '-p', '-c', CA_CN, keychainPath],
    5000,
  );
  if (!out?.ok || !out.stdoutText) return '';
  const blocks = out.stdoutText.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
  for (const pem of blocks) {
    if (caSha1Fingerprint(pem) === sha1) return pem;
  }
  return '';
}

/**
 * 仅按精确 SHA-1 指纹从本机系统信任库移除指定旧根证书（用于升级轮换清理旧 CA，绝不影响新 CA 或其他证书）。
 */
export async function removeTrustBySha1(sha1, opts = {}) {
  const cleanSha1 = String(sha1 || '').replace(/:/g, '').trim().toUpperCase();
  const guide = manualCertRemovalGuide(cleanSha1);
  if (!/^[0-9A-F]{40}$/.test(cleanSha1)) {
    return { ok: false, removed: false, needsManual: true, reason: 'invalid-sha1', sha1: '', guide };
  }

  const runner = opts.outputTimeout || outputTimeout;
  const platform = opts.platform || process.platform;
  const log = typeof opts.log === 'function' ? opts.log : msg => process.stderr.write(`${msg}\n`);

  if (platform === 'win32') {
    const exists = await runner('certutil.exe', ['-user', '-verifystore', 'Root', cleanSha1], 5000);
    if (!exists?.ok) {
      return { ok: true, removed: false, needsManual: false, reason: 'not-installed', sha1: cleanSha1, guide };
    }
    const del = await runner('certutil.exe', ['-user', '-delstore', 'Root', cleanSha1], 60_000);
    const ok = Boolean(del?.ok);
    if (ok) log(`  ✓ 已从当前用户受信任根证书存储移除旧根 CA（SHA-1: ${cleanSha1}）`);
    else log('  ! 自动移除旧根证书未完成，请按指引手动删除');
    return { ok, removed: ok, needsManual: !ok, reason: ok ? 'removed' : 'manual-required', sha1: cleanSha1, guide };
  }

  if (platform !== 'darwin') {
    return { ok: true, removed: false, needsManual: true, reason: 'unsupported-platform', sha1: cleanSha1, guide };
  }

  const loginKc = loginKeychain(opts);
  const systemKc = '/Library/Keychains/System.keychain';
  const [inLogin, inSystem] = await Promise.all([
    keychainHasSha1(runner, loginKc, cleanSha1),
    keychainHasSha1(runner, systemKc, cleanSha1),
  ]);

  if (!inLogin && !inSystem) {
    return { ok: true, removed: false, needsManual: false, reason: 'not-installed', sha1: cleanSha1, guide };
  }

  let removedAny = false;
  let needsManual = false;
  let tmpDir = '';

  const untrustPem = async (pem, isSystem) => {
    if (!pem) return false;
    if (!tmpDir) tmpDir = mkdtempSync(join(os.tmpdir(), 'agy-untrust-'));
    const pemPath = join(tmpDir, `${cleanSha1}-${isSystem ? 'sys' : 'login'}.crt`);
    writeFileSync(pemPath, pem, { mode: 0o600 });
    const args = isSystem ? ['remove-trusted-cert', '-d', pemPath] : ['remove-trusted-cert', pemPath];
    const res = await runner('/usr/bin/security', args, 60_000);
    return Boolean(res?.ok);
  };

  try {
    if (inLogin) {
      const pem = await exportPemBySha1(runner, loginKc, cleanSha1);
      if (pem && (await untrustPem(pem, false))) removedAny = true;
      const del = await runner('/usr/bin/security', ['delete-certificate', '-Z', cleanSha1, loginKc], 30_000);
      if (del?.ok) removedAny = true;
      else needsManual = true;
    }

    if (inSystem) {
      const pem = await exportPemBySha1(runner, systemKc, cleanSha1);
      if (pem && (await untrustPem(pem, true))) removedAny = true;
      const delSys = await runner('/usr/bin/security', ['delete-certificate', '-Z', cleanSha1, systemKc], 30_000);
      if (delSys?.ok) removedAny = true;
      else needsManual = true;
    }
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  }

  const [stillInLogin, stillInSystem] = await Promise.all([
    keychainHasSha1(runner, loginKc, cleanSha1),
    keychainHasSha1(runner, systemKc, cleanSha1),
  ]);
  if (stillInLogin || stillInSystem) needsManual = true;

  if (removedAny && !needsManual) {
    log(`  ✓ 已从本机钥匙串移除旧根证书（SHA-1: ${cleanSha1}）`);
  } else if (needsManual) {
    log('  ! 旧根证书未能完全自动移除（可能位于系统钥匙串或取消了授权），请按指引手动删除');
  }

  return {
    ok: !needsManual,
    removed: removedAny && !needsManual,
    needsManual,
    reason: needsManual ? 'manual-required' : 'removed',
    sha1: cleanSha1,
    guide,
  };
}

/**
 * 从本机系统信任列表与证书存储中移除当前本地根 CA，以及 `ca-rotation.json` 记录的旧根 CA（绝不误删其他证书）。
 * 若本机未安装对应根 CA 则直接跳过、不弹任何系统确认框。
 */
export async function removeTrust(certDir, opts = {}) {
  const runner = opts.outputTimeout || outputTimeout;
  const platform = opts.platform || process.platform;
  const log = typeof opts.log === 'function' ? opts.log : msg => process.stderr.write(`${msg}\n`);

  const rotation = readCaRotation(certDir, { allowStale: true });
  const oldSha1 = typeof rotation?.oldSha1 === 'string' ? rotation.oldSha1.replace(/:/g, '').trim().toUpperCase() : '';
  const caCert = join(certDir, CA_CERT);

  let sha1 = '';
  if (existsSync(caCert)) {
    try {
      sha1 = caSha1Fingerprint(readFileSync(caCert, 'utf8'));
    } catch {}
  }

  // 先尝试按精确 SHA-1 清理轮换留下的旧根证书（即使当前 agy-ca.crt 已不存在也必须清理）
  let oldCertCleanup = null;
  if (/^[0-9A-F]{40}$/.test(oldSha1) && oldSha1 !== sha1) {
    oldCertCleanup = await removeTrustBySha1(oldSha1, opts);
    if (!oldCertCleanup.needsManual) {
      clearCaRotation(certDir);
    }
  }

  const buildMergedGuide = () => {
    const lines = manualCertRemovalGuide(sha1);
    if (/^[0-9A-F]{40}$/.test(oldSha1) && oldSha1 !== sha1) {
      lines.push(`  - 轮换前旧根证书 SHA-1（如仍残留请一并删除）：${oldSha1}`);
    }
    return lines;
  };
  const guide = buildMergedGuide();

  if (!existsSync(caCert)) {
    const removed = Boolean(oldCertCleanup?.removed);
    const needsManual = Boolean(oldCertCleanup?.needsManual);
    return {
      ok: !needsManual,
      removed,
      needsManual,
      reason: needsManual ? 'manual-required' : (removed ? 'removed' : 'no-cert'),
      sha1: '',
      oldSha1: oldCertCleanup ? oldSha1 : '',
      oldCertCleanup,
      guide,
    };
  }

  const finalize = (curOk, curRemoved, curNeedsManual, curReason) => {
    const removed = Boolean(curRemoved || oldCertCleanup?.removed);
    const needsManual = Boolean(curNeedsManual || oldCertCleanup?.needsManual);
    const ok = Boolean(curOk && (!oldCertCleanup || !oldCertCleanup.needsManual));
    const reason = needsManual
      ? 'manual-required'
      : (removed ? 'removed' : curReason);
    return {
      ok,
      removed,
      needsManual,
      reason,
      sha1,
      oldSha1: oldCertCleanup ? oldSha1 : '',
      oldCertCleanup,
      guide,
    };
  };

  if (platform === 'win32') {
    const target = sha1 || CA_CN;
    const exists = await runner('certutil.exe', ['-user', '-verifystore', 'Root', target], 5000);
    if (!exists?.ok) {
      return finalize(true, false, false, 'not-installed');
    }
    const del = await runner('certutil.exe', ['-user', '-delstore', 'Root', target], 60_000);
    const ok = Boolean(del?.ok);
    if (ok) log('  ✓ 已从当前用户受信任根证书存储移除本地根 CA');
    else log('  ! 自动移除 Windows 根证书未完成，请按下方步骤手动删除');
    return finalize(ok, ok, !ok, ok ? 'removed' : 'manual-required');
  }

  if (platform !== 'darwin') {
    return finalize(true, false, true, 'unsupported-platform');
  }

  const loginKc = loginKeychain(opts);
  const systemKc = '/Library/Keychains/System.keychain';
  const [inLogin, inSystem, trustedBefore] = await Promise.all([
    keychainHasSha1(runner, loginKc, sha1),
    keychainHasSha1(runner, systemKc, sha1),
    isCaTrusted(caCert, opts),
  ]);

  if (!inLogin && !inSystem && !trustedBefore) {
    return finalize(true, false, false, 'not-installed');
  }

  let removedAny = false;
  let needsManual = false;

  if (inLogin || trustedBefore) {
    const untrust = await runner('/usr/bin/security', ['remove-trusted-cert', caCert], 60_000);
    if (untrust?.ok) removedAny = true;
    if (inLogin && sha1) {
      const del = await runner('/usr/bin/security', ['delete-certificate', '-Z', sha1, loginKc], 30_000);
      if (del?.ok) removedAny = true;
      else needsManual = true;
    }
  }

  if (inSystem) {
    const untrustSys = await runner('/usr/bin/security', ['remove-trusted-cert', '-d', caCert], 60_000);
    if (untrustSys?.ok) {
      removedAny = true;
    } else {
      needsManual = true;
    }
    if (sha1) {
      const delSys = await runner('/usr/bin/security', ['delete-certificate', '-Z', sha1, systemKc], 30_000);
      if (delSys?.ok) removedAny = true;
      else needsManual = true;
    }
  }

  const [stillInLogin, stillInSystem, stillTrusted] = await Promise.all([
    keychainHasSha1(runner, loginKc, sha1),
    keychainHasSha1(runner, systemKc, sha1),
    isCaTrusted(caCert, opts),
  ]);

  if (stillInLogin || stillInSystem || stillTrusted) {
    needsManual = true;
  }

  if (removedAny && !needsManual) {
    log('  ✓ 已从本机钥匙串移除本地根证书及其信任设置');
  } else if (needsManual) {
    log('  ! 本机根证书尚未完全自动移除（可能位于系统钥匙串或取消了授权），请按下方步骤手动删除');
  }

  return finalize(!needsManual, removedAny && !needsManual, needsManual, needsManual ? 'manual-required' : 'removed');
}
