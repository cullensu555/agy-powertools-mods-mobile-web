import test from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import {
  CA_CERT,
  CA_KEY,
  CA_ROTATION_FILE,
  CA_VALIDITY_DAYS,
  SRV_CERT,
  SRV_KEY,
  caFingerprint,
  caHasNameConstraints,
  caSha1Fingerprint,
  clearCaRotation,
  createDynamicTlsContext,
  ensureCerts,
  existingCaFingerprint,
  existingCaHasNameConstraints,
  filterAllowedLanIps,
  generateCa,
  ifaceRank,
  isAllowedLanIp,
  localIps,
  readCaRotation,
  sanCoversIps,
} from '../lib/gateway-cert.mjs';
import {
  certRotationGuide,
  installTrust,
  isTrusted,
  manualCertRemovalGuide,
  removeTrust,
  removeTrustBySha1,
} from '../lib/gateway-trust.mjs';

async function withTempDir(fn) {
  const dir = mkdtempSync(join(os.tmpdir(), 'agy-cert-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('cert: 网卡优先级排序 en0 优于 utun/bridge 和 link-local', () => {
  assert.equal(ifaceRank('en0', '192.0.2.10'), 0);
  assert.equal(ifaceRank('utun3', '198.51.100.1'), 5);
  assert.equal(ifaceRank('bridge100', '198.51.100.2'), 5);
  assert.equal(ifaceRank('en1', '169.254.1.5'), 9);

  const ips = localIps({
    lo0: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    utun0: [{ family: 'IPv4', internal: false, address: '198.51.100.9' }],
    en0: [{ family: 'IPv4', internal: false, address: '192.0.2.20' }],
    en1: [{ family: 'IPv4', internal: false, address: '169.254.12.34' }],
  });
  assert.deepEqual(ips, ['127.0.0.1', '192.0.2.20', '198.51.100.9', '169.254.12.34']);
});

test('cert: 生成 CA 与服务器证书、验证签名链、复用 CA、IP 变化重签且并发互斥一致', async () => {
  await withTempDir(async dir => {
    const lanIpA = [100, 64, 0, 11].join('.');
    const lanIpB = [100, 64, 0, 22].join('.');
    const ipsA = ['127.0.0.1', lanIpA];
    // 并发调用 ensureCerts，必须通过 O_EXCL 锁串行化并得到同一张 CA
    const [b1, b2] = await Promise.all([
      ensureCerts(dir, { ips: ipsA, disableLegacyLookup: true }),
      ensureCerts(dir, { ips: ipsA, disableLegacyLookup: true }),
    ]);

    assert.equal(b1.caFingerprint, b2.caFingerprint);
    assert.match(b1.caFingerprint, /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
    assert.match(caSha1Fingerprint(b1.caPem), /^[0-9A-F]{40}$/);
    assert.equal(existingCaFingerprint(dir), b1.caFingerprint);
    assert.equal(caFingerprint(b1.caPem), b1.caFingerprint);

    // 验证 X.509 签名链、1 年有效期与 SAN
    const caX509 = new X509Certificate(b1.caPem);
    const srvX509 = new X509Certificate(b1.certPem);
    assert.equal(caX509.ca, true);
    assert.equal(srvX509.ca, false);
    assert.equal(srvX509.verify(caX509.publicKey), true);
    assert.equal(sanCoversIps(b1.certPem, ipsA), true);

    const caSpanDays = (Date.parse(caX509.validTo) - Date.parse(caX509.validFrom)) / (24 * 60 * 60 * 1000);
    assert.ok(caSpanDays >= CA_VALIDITY_DAYS - 1 && caSpanDays <= CA_VALIDITY_DAYS + 1, `CA 有效期应为约 1 年，实际 ${caSpanDays} 天`);

    const openssl = process.platform === 'darwin' && existsSync('/usr/bin/openssl') ? '/usr/bin/openssl' : 'openssl';
    const caText = execFileSync(openssl, ['x509', '-in', join(dir, CA_CERT), '-noout', '-text'], { encoding: 'utf8' });
    assert.match(caText, /X509v3 Name Constraints:\s*critical/);
    assert.match(caText, /DNS:localhost/);
    assert.match(caText, /DNS:\.local/);
    assert.match(caText, /pathlen:0/);

    // openssl verify 端到端验证 Name Constraints 允许局域网服务器证书通过
    const verifyOut = execFileSync(openssl, ['verify', '-CAfile', join(dir, CA_CERT), join(dir, SRV_CERT)], { encoding: 'utf8' });
    assert.match(verifyOut, /: OK/);

    if (process.platform !== 'win32') {
      assert.equal(statSync(join(dir, CA_KEY)).mode & 0o777, 0o600);
      assert.equal(statSync(join(dir, SRV_KEY)).mode & 0o777, 0o600);
    }

    // 相同 IP 再次调用不重签
    const b3 = await ensureCerts(dir, { ips: ipsA, disableLegacyLookup: true });
    assert.equal(b3.reissued, false);
    assert.equal(b3.caFingerprint, b1.caFingerprint);

    // 换 Wi-Fi（新 IP）只重签服务器证书，根 CA 绝对不能换
    const ipsB = ['127.0.0.1', lanIpB];
    const b4 = await ensureCerts(dir, { ips: ipsB, disableLegacyLookup: true });
    assert.equal(b4.reissued, true);
    assert.equal(b4.caFingerprint, b1.caFingerprint);
    assert.equal(sanCoversIps(b4.certPem, ipsB), true);
    assert.equal(new X509Certificate(b4.certPem).verify(caX509.publicKey), true);

    // 热替换 TLS SecureContext 可正常切换
    const dyn = createDynamicTlsContext(b1);
    const ctx1 = dyn.getContext();
    dyn.replace(b4);
    assert.notEqual(dyn.getContext(), ctx1);
  });
});

test('cert: Name Constraints 拒绝公网域名与公网 IP，且 SAN 自动过滤非私网 IP', async () => {
  const rfc1918A = [10, 0, 0, 5].join('.');
  const rfc1918B = [172, 16, 1, 5].join('.');
  const rfc1918C = [192, 168, 1, 5].join('.');
  const linkLocal = [169, 254, 1, 5].join('.');
  const cgnat = [100, 64, 1, 5].join('.');
  const publicIp = [8, 8, 8, 8].join('.');
  const outOfRangeB = [172, 32, 0, 1].join('.');

  assert.equal(isAllowedLanIp('127.0.0.1'), true);
  assert.equal(isAllowedLanIp(rfc1918A), true);
  assert.equal(isAllowedLanIp(rfc1918B), true);
  assert.equal(isAllowedLanIp(rfc1918C), true);
  assert.equal(isAllowedLanIp(linkLocal), true);
  assert.equal(isAllowedLanIp(cgnat), true);
  assert.equal(isAllowedLanIp(publicIp), false);
  assert.equal(isAllowedLanIp(outOfRangeB), false);
  assert.deepEqual(filterAllowedLanIps([publicIp, rfc1918C, outOfRangeB]), ['127.0.0.1', rfc1918C]);

  await withTempDir(async dir => {
    // 即便网卡列表里混入公网 IP，也不会被签入 SAN 导致整张证书失效
    const bundle = await ensureCerts(dir, {
      ips: ['127.0.0.1', rfc1918C, publicIp],
      disableLegacyLookup: true,
    });
    const srvSan = new X509Certificate(bundle.certPem).subjectAltName || '';
    assert.ok(srvSan.includes(`IP Address:${rfc1918C}`));
    assert.equal(srvSan.includes(`IP Address:${publicIp}`), false);

    // 验证若用此 CA 强行给公网域名签发证书，openssl verify 会按 Name Constraints 拒绝
    const openssl = process.platform === 'darwin' && existsSync('/usr/bin/openssl') ? '/usr/bin/openssl' : 'openssl';
    const reqCnf = join(dir, 'evil-req.cnf');
    const extCnf = join(dir, 'evil-ext.cnf');
    const evilKey = join(dir, 'evil.key');
    const evilCsr = join(dir, 'evil.csr');
    const evilCrt = join(dir, 'evil.crt');
    writeFileSync(reqCnf, '[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=example.org\n');
    writeFileSync(extCnf, 'basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:example.org\n');
    execFileSync(openssl, ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-pkeyopt', 'ec_param_enc:named_curve', '-nodes', '-config', reqCnf, '-keyout', evilKey, '-out', evilCsr], { stdio: 'ignore' });
    execFileSync(openssl, ['x509', '-req', '-in', evilCsr, '-CA', join(dir, CA_CERT), '-CAkey', join(dir, CA_KEY), '-CAcreateserial', '-out', evilCrt, '-days', '30', '-sha256', '-extfile', extCnf], { stdio: 'ignore' });

    assert.throws(
      () => execFileSync(openssl, ['verify', '-CAfile', join(dir, CA_CERT), evilCrt], { encoding: 'utf8', stdio: 'pipe' }),
      err => /permitted subtree violation|47/i.test(`${err?.stdout || ''}${err?.stderr || ''}`),
    );
  });
});

test('cert: 优先复用旧版 .agy-certs 中的根 CA 而不新造 CA', async () => {
  await withTempDir(async root => {
    const legacyDir = join(root, 'legacy');
    const targetDir = join(root, 'certs');
    mkdirSync(legacyDir, { recursive: true });
    const oldCa = await generateCa();
    const oldFp = caFingerprint(oldCa.certPem);
    writeFileSync(join(legacyDir, CA_CERT), oldCa.certPem);
    writeFileSync(join(legacyDir, CA_KEY), oldCa.keyPem);

    const bundle = await ensureCerts(targetDir, {
      ips: ['127.0.0.1', '192.0.2.33'],
      legacyCertsDir: legacyDir,
    });
    assert.equal(bundle.caFingerprint, oldFp);
    assert.equal(existingCaFingerprint(targetDir), oldFp);
  });
});

test('cert: 旧版 Rust flock 遗留的空 .lock 文件不会阻塞 JS 证书生成与复用', async () => {
  await withTempDir(async dir => {
    // 模拟 Rust 版遗留在 certs/ 下的 0 字节 .lock 文件
    writeFileSync(join(dir, '.lock'), '');
    const started = Date.now();
    const bundle = await ensureCerts(dir, { ips: ['127.0.0.1'], disableLegacyLookup: true });
    assert.ok(bundle.caFingerprint);
    assert.ok(Date.now() - started < 5000, '不应被旧版 .lock 阻塞');
  });
});

test('trust: verify-cert 校验信任状态，用户取消密码框时不二次弹窗', async () => {
  await withTempDir(async dir => {
    assert.equal(await isTrusted(dir, { platform: 'darwin' }), false);

    writeFileSync(join(dir, CA_CERT), 'ca');
    writeFileSync(join(dir, SRV_CERT), 'srv');

    // 已受信任时直接短路，不调 add-trusted-cert
    const calls1 = [];
    const ok1 = await installTrust(dir, false, {
      platform: 'darwin',
      log: () => {},
      outputTimeout: async (cmd, args) => {
        calls1.push([cmd, args[0]]);
        return { ok: true, status: 0, stdoutText: '', stderrText: '' };
      },
    });
    assert.equal(ok1, true);
    assert.ok(calls1.every(([, sub]) => sub === 'verify-cert'));

    // 用户取消登录钥匙串弹窗时，不得继续弹系统钥匙串密码框
    const addCalls = [];
    const ok2 = await installTrust(dir, true, {
      platform: 'darwin',
      log: () => {},
      outputTimeout: async (_cmd, args) => {
        if (args[0] === 'add-trusted-cert') {
          addCalls.push(args);
          return { ok: false, status: 1, stdoutText: '', stderrText: 'User canceled the operation (-128)' };
        }
        return { ok: false, status: 1, stdoutText: '', stderrText: '' };
      },
    });
    assert.equal(ok2, false);
    assert.equal(addCalls.length, 1);
  });
});

test('trust: removeTrust 未安装时静默跳过，已安装时按精确 SHA-1 移除并附带清理指引', async () => {
  await withTempDir(async dir => {
    const ca = await generateCa();
    const sha1 = caSha1Fingerprint(ca.certPem);
    writeFileSync(join(dir, CA_CERT), ca.certPem);

    // 1. 钥匙串中不存在该 CA：不调用 remove-trusted-cert / delete-certificate
    const calls1 = [];
    const res1 = await removeTrust(dir, {
      platform: 'darwin',
      log: () => {},
      outputTimeout: async (_cmd, args) => {
        calls1.push(args[0]);
        return { ok: false, status: 1, stdoutText: '', stderrText: '' };
      },
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.removed, false);
    assert.equal(res1.reason, 'not-installed');
    assert.equal(calls1.includes('remove-trusted-cert'), false);
    assert.equal(calls1.includes('delete-certificate'), false);

    // 2. 存在于登录钥匙串：调用 remove-trusted-cert 与 delete-certificate -Z <sha1> 后验证移除成功
    let deleted = false;
    const calls2 = [];
    const res2 = await removeTrust(dir, {
      platform: 'darwin',
      log: () => {},
      outputTimeout: async (_cmd, args) => {
        calls2.push(args);
        if (args[0] === 'find-certificate') {
          const isLogin = args[args.length - 1].includes('login.keychain-db');
          return isLogin && !deleted
            ? { ok: true, status: 0, stdoutText: `SHA-1 hash: ${sha1}\n`, stderrText: '' }
            : { ok: false, status: 44, stdoutText: '', stderrText: '' };
        }
        if (args[0] === 'verify-cert') {
          return { ok: !deleted, status: deleted ? 1 : 0, stdoutText: '', stderrText: '' };
        }
        if (args[0] === 'remove-trusted-cert') {
          return { ok: true, status: 0, stdoutText: '', stderrText: '' };
        }
        if (args[0] === 'delete-certificate') {
          assert.equal(args[1], '-Z');
          assert.equal(args[2], sha1);
          deleted = true;
          return { ok: true, status: 0, stdoutText: '', stderrText: '' };
        }
        return { ok: false, status: 1, stdoutText: '', stderrText: '' };
      },
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.removed, true);
    assert.equal(res2.needsManual, false);
    assert.ok(calls2.some(a => a[0] === 'delete-certificate' && a[2] === sha1));

    const guide = manualCertRemovalGuide(sha1).join('\n');
    assert.match(guide, /iPhone \/ iPad/);
    assert.match(guide, /Android/);
    assert.match(guide, /macOS/);
    assert.match(guide, /Windows/);
  });
});

function generateCustomCa(dir, extLines, days = 3650) {
  const openssl = process.platform === 'darwin' && existsSync('/usr/bin/openssl') ? '/usr/bin/openssl' : 'openssl';
  const cnf = join(dir, `custom-ca-${Math.random().toString(16).slice(2)}.cnf`);
  const key = join(dir, `custom-ca-${Math.random().toString(16).slice(2)}.key`);
  const crt = join(dir, `custom-ca-${Math.random().toString(16).slice(2)}.crt`);
  writeFileSync(
    cnf,
    [
      '[req]',
      'distinguished_name = dn',
      'x509_extensions = v3_ca',
      'prompt = no',
      '',
      '[dn]',
      'CN = Antigravity Local CA',
      'O = Antigravity Hub',
      '',
      '[v3_ca]',
      'basicConstraints = critical, CA:TRUE',
      'keyUsage = critical, keyCertSign, cRLSign, digitalSignature',
      ...extLines,
      '',
    ].join('\n'),
  );
  execFileSync(
    openssl,
    [
      'req', '-x509', '-newkey', 'ec',
      '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-pkeyopt', 'ec_param_enc:named_curve',
      '-nodes', '-sha256', '-days', String(days),
      '-config', cnf, '-keyout', key, '-out', crt,
    ],
    { stdio: 'ignore' },
  );
  return {
    certPem: readFileSync(crt, 'utf8'),
    keyPem: readFileSync(key, 'utf8'),
  };
}

test('cert: caHasNameConstraints 严格校验 critical + permittedSubtrees 且拒绝公网与无约束旧 CA', async () => {
  await withTempDir(async dir => {
    const valid = await generateCa();
    assert.equal(caHasNameConstraints(valid.certPem), true);

    const noNc = generateCustomCa(dir, []);
    assert.equal(caHasNameConstraints(noNc.certPem), false);

    const nonCriticalNc = generateCustomCa(dir, [
      'nameConstraints = permitted;DNS:localhost, permitted;IP:127.0.0.0/255.0.0.0',
    ]);
    assert.equal(caHasNameConstraints(nonCriticalNc.certPem), false);

    const excludedOnlyNc = generateCustomCa(dir, [
      'nameConstraints = critical, excluded;DNS:example.org',
    ]);
    assert.equal(caHasNameConstraints(excludedOnlyNc.certPem), false);

    const publicDnsNc = generateCustomCa(dir, [
      'nameConstraints = critical, permitted;DNS:localhost, permitted;DNS:example.org',
    ]);
    assert.equal(caHasNameConstraints(publicDnsNc.certPem), false);

    const publicIpNc = generateCustomCa(dir, [
      'nameConstraints = critical, permitted;IP:0.0.0.0/0.0.0.0',
    ]);
    assert.equal(caHasNameConstraints(publicIpNc.certPem), false);
  });
});

test('cert: 复用已有 10 年期无 Name Constraints 旧 CA 时自动重新生成并记录轮换提示（绝不含私钥）', async () => {
  await withTempDir(async dir => {
    const legacyCa = generateCustomCa(dir, [], 3650);
    const oldFp = caFingerprint(legacyCa.certPem);
    const oldSha1 = caSha1Fingerprint(legacyCa.certPem);
    writeFileSync(join(dir, CA_CERT), legacyCa.certPem);
    writeFileSync(join(dir, CA_KEY), legacyCa.keyPem);

    assert.equal(existingCaHasNameConstraints(dir), false);

    const bundle = await ensureCerts(dir, {
      ips: ['127.0.0.1', '100.64.0.15'],
      disableLegacyLookup: true,
    });
    assert.equal(bundle.caRotated, true);
    assert.notEqual(bundle.caFingerprint, oldFp);
    assert.equal(caHasNameConstraints(bundle.caPem), true);
    assert.equal(existingCaHasNameConstraints(dir), true);
    assert.equal(bundle.caRotation.reason, 'missing_name_constraints');
    assert.equal(bundle.caRotation.source, 'existing');
    assert.equal(bundle.caRotation.oldSha1, oldSha1);
    assert.equal(bundle.caRotation.newSha1, caSha1Fingerprint(bundle.caPem));

    // 服务器证书必须由新 CA 签发
    const newCaX509 = new X509Certificate(bundle.caPem);
    const srvX509 = new X509Certificate(bundle.certPem);
    assert.equal(srvX509.verify(newCaX509.publicKey), true);

    // 轮换文件仅存公开指纹，权限 0600，绝不保存私钥
    const rotPath = join(dir, CA_ROTATION_FILE);
    assert.equal(existsSync(rotPath), true);
    const rotRaw = readFileSync(rotPath, 'utf8');
    assert.equal(rotRaw.includes('PRIVATE KEY'), false);
    if (process.platform !== 'win32') {
      assert.equal(statSync(rotPath).mode & 0o777, 0o600);
    }
    const readBack = readCaRotation(dir);
    assert.equal(readBack.oldSha1, oldSha1);
    assert.equal(readBack.newFingerprint256, bundle.caFingerprint);

    // 再次 ensureCerts 应复用新 CA，不再轮换
    const b2 = await ensureCerts(dir, {
      ips: ['127.0.0.1', '100.64.0.15'],
      disableLegacyLookup: true,
    });
    assert.equal(b2.caRotated, false);
    assert.equal(b2.caFingerprint, bundle.caFingerprint);

    // 清除提醒后不再返回
    assert.deepEqual(clearCaRotation(dir), { ok: true, cleared: true });
    assert.equal(readCaRotation(dir), null);
  });
});

test('cert: 旧版 .agy-certs 中的无 Name Constraints 根 CA 不会被复制，改为重新生成并提示清理', async () => {
  await withTempDir(async root => {
    const legacyDir = join(root, 'legacy');
    const targetDir = join(root, 'certs');
    mkdirSync(legacyDir, { recursive: true });
    const legacyCa = generateCustomCa(legacyDir, [], 3650);
    const oldFp = caFingerprint(legacyCa.certPem);
    const oldSha1 = caSha1Fingerprint(legacyCa.certPem);
    writeFileSync(join(legacyDir, CA_CERT), legacyCa.certPem);
    writeFileSync(join(legacyDir, CA_KEY), legacyCa.keyPem);

    const bundle = await ensureCerts(targetDir, {
      ips: ['127.0.0.1', '100.64.0.33'],
      legacyCertsDir: legacyDir,
    });
    assert.equal(bundle.caRotated, true);
    assert.notEqual(bundle.caFingerprint, oldFp);
    assert.equal(caHasNameConstraints(bundle.caPem), true);
    assert.equal(bundle.caRotation.source, 'legacy-agy-certs');
    assert.equal(bundle.caRotation.oldSha1, oldSha1);
    assert.equal(bundle.caRotation.legacyDir, legacyDir);

    const guide = certRotationGuide(bundle.caRotation).join('\n');
    assert.match(guide, new RegExp(oldSha1));
    assert.match(guide, /\.agy-certs/);
    assert.match(guide, /iPhone \/ iPad/);
    assert.match(guide, /Android/);
  });
});

test('trust: Windows 按精确 SHA-1 校验信任，且 removeTrustBySha1 仅移除指定旧 CA', async () => {
  await withTempDir(async dir => {
    const newCa = await generateCa();
    const oldCa = generateCustomCa(dir, [], 3650);
    const newSha1 = caSha1Fingerprint(newCa.certPem);
    const oldSha1 = caSha1Fingerprint(oldCa.certPem);
    writeFileSync(join(dir, CA_CERT), newCa.certPem);
    writeFileSync(join(dir, SRV_CERT), 'srv');

    // Windows isTrusted 必须传入当前新 CA 的 SHA-1，而不是通用名 "Antigravity Local CA"
    const winArgs = [];
    const trusted = await isTrusted(dir, {
      platform: 'win32',
      outputTimeout: async (_cmd, args) => {
        winArgs.push(args);
        return { ok: args.includes(newSha1), status: 0, stdoutText: '', stderrText: '' };
      },
    });
    assert.equal(trusted, true);
    assert.deepEqual(winArgs[0], ['-user', '-verifystore', 'Root', newSha1]);

    // removeTrustBySha1 拒绝非法指纹
    const bad = await removeTrustBySha1('not-a-sha1', { platform: 'darwin', log: () => {} });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, 'invalid-sha1');

    // macOS 按精确 oldSha1 导出 PEM 后先 remove-trusted-cert 再 delete-certificate -Z <oldSha1>
    let deletedOld = false;
    const macCalls = [];
    const rem = await removeTrustBySha1(oldSha1, {
      platform: 'darwin',
      log: () => {},
      outputTimeout: async (_cmd, args) => {
        macCalls.push(args);
        if (args[0] === 'find-certificate') {
          const isLogin = args[args.length - 1].includes('login.keychain-db');
          if (!isLogin || deletedOld) return { ok: false, status: 44, stdoutText: '', stderrText: '' };
          return {
            ok: true,
            status: 0,
            stdoutText: args.includes('-p') ? `${newCa.certPem}\n${oldCa.certPem}\n` : `SHA-1 hash: ${oldSha1}\n`,
            stderrText: '',
          };
        }
        if (args[0] === 'remove-trusted-cert') {
          const pemText = readFileSync(args[args.length - 1], 'utf8');
          assert.equal(caSha1Fingerprint(pemText), oldSha1);
          return { ok: true, status: 0, stdoutText: '', stderrText: '' };
        }
        if (args[0] === 'delete-certificate') {
          assert.equal(args[1], '-Z');
          assert.equal(args[2], oldSha1);
          deletedOld = true;
          return { ok: true, status: 0, stdoutText: '', stderrText: '' };
        }
        return { ok: false, status: 1, stdoutText: '', stderrText: '' };
      },
    });
    assert.equal(rem.ok, true);
    assert.equal(rem.removed, true);
    assert.ok(macCalls.some(a => a[0] === 'remove-trusted-cert'));
    assert.ok(macCalls.some(a => a[0] === 'delete-certificate' && a[2] === oldSha1));
  });
});

test('trust: 卸载调用 removeTrust 时同时读取 ca-rotation.json 一并移除旧根证书并清理轮换记录', async () => {
  await withTempDir(async dir => {
    const oldCa = generateCustomCa(dir, [], 3650);
    const oldSha1 = caSha1Fingerprint(oldCa.certPem);
    const newCa = await generateCa();
    const newSha1 = caSha1Fingerprint(newCa.certPem);
    writeFileSync(join(dir, CA_CERT), newCa.certPem);
    writeFileSync(
      join(dir, CA_ROTATION_FILE),
      JSON.stringify({
        rotatedAt: '2026-12-29T00:00:00.000Z',
        reason: 'missing_name_constraints',
        source: 'existing',
        oldSha1,
        newSha1,
        newFingerprint256: caFingerprint(newCa.certPem),
      }),
    );

    const installedSet = new Set([oldSha1, newSha1]);
    const deleted = [];
    const res = await removeTrust(dir, {
      platform: 'darwin',
      log: () => {},
      outputTimeout: async (_cmd, args) => {
        if (args[0] === 'find-certificate') {
          const isLogin = args[args.length - 1].includes('login.keychain-db');
          if (!isLogin || installedSet.size === 0) {
            return { ok: false, status: 44, stdoutText: '', stderrText: '' };
          }
          const lines = [...installedSet].map(h => `SHA-1 hash: ${h}`).join('\n');
          const pems = [
            installedSet.has(oldSha1) ? oldCa.certPem : '',
            installedSet.has(newSha1) ? newCa.certPem : '',
          ].filter(Boolean).join('\n');
          return { ok: true, status: 0, stdoutText: args.includes('-p') ? pems : lines, stderrText: '' };
        }
        if (args[0] === 'verify-cert') {
          return { ok: installedSet.has(newSha1), status: installedSet.has(newSha1) ? 0 : 1, stdoutText: '', stderrText: '' };
        }
        if (args[0] === 'remove-trusted-cert') {
          return { ok: true, status: 0, stdoutText: '', stderrText: '' };
        }
        if (args[0] === 'delete-certificate' && args[1] === '-Z') {
          deleted.push(args[2]);
          installedSet.delete(args[2]);
          return { ok: true, status: 0, stdoutText: '', stderrText: '' };
        }
        return { ok: false, status: 1, stdoutText: '', stderrText: '' };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.removed, true);
    assert.equal(res.needsManual, false);
    assert.equal(res.oldSha1, oldSha1);
    assert.equal(res.oldCertCleanup.removed, true);
    assert.equal(deleted.includes(oldSha1), true);
    assert.equal(deleted.includes(newSha1), true);
    // 旧证书清理完成后自动删除 ca-rotation.json
    assert.equal(existsSync(join(dir, CA_ROTATION_FILE)), false);
  });
});
