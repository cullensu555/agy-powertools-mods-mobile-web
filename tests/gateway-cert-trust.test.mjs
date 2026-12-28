import test from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import {
  CA_CERT,
  CA_KEY,
  CA_VALIDITY_DAYS,
  SRV_CERT,
  SRV_KEY,
  caFingerprint,
  caSha1Fingerprint,
  createDynamicTlsContext,
  ensureCerts,
  existingCaFingerprint,
  filterAllowedLanIps,
  generateCa,
  ifaceRank,
  isAllowedLanIp,
  localIps,
  sanCoversIps,
} from '../lib/gateway-cert.mjs';
import { installTrust, isTrusted, manualCertRemovalGuide, removeTrust } from '../lib/gateway-trust.mjs';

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
