// 本地根 CA + 服务器证书管理（生成、复用、互斥锁、SAN 覆盖校验、热替换）。
//
// 从 Rust 内核 gateway/src/cert.rs 移植，使用系统 openssl + Node 内置 crypto.X509Certificate。
//
// 不可退化约束：
//   1. 绝不随意更换已有根 CA：换 CA 会导致手机与浏览器已装证书全部失效。
//   2. 生成/签发必须持互斥锁（O_EXCL 原子锁文件）：防止网关与 trust-cert 并发生成两张 CA 互相覆盖。
//   3. 网卡 IP 排序确保物理局域网网卡（en*）优先于 VPN（utun）与虚拟机网桥（bridge）。
//   4. 换 Wi-Fi 导致局域网 IP 变化时重签服务器证书并支持原地热替换，不中断已有连接。

import { X509Certificate, createHash, createPublicKey } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { atomicWriteFile } from './atomic-fs.mjs';
import { chmod600, chmod700, dataDir, outputTimeout, pidAlive } from './gateway-sys.mjs';

export const CA_CERT = 'agy-ca.crt';
export const CA_KEY = 'agy-ca.key';
export const SRV_CERT = 'agy-gate.crt';
export const SRV_KEY = 'agy-gate.key';
export const CA_ROTATION_FILE = 'ca-rotation.json';
export const CA_VALIDITY_DAYS = 365;
export const SRV_VALIDITY_DAYS = 365;
// 仅允许 localhost / .local / 回环 / RFC1918 私网 / Link-local / RFC6598(Tailscale等内网)
export const CA_NAME_CONSTRAINTS = [
  'permitted;DNS:localhost',
  'permitted;DNS:.local',
  'permitted;IP:127.0.0.0/255.0.0.0',
  'permitted;IP:10.0.0.0/255.0.0.0',
  'permitted;IP:172.16.0.0/255.240.0.0',
  'permitted;IP:192.168.0.0/255.255.0.0',
  'permitted;IP:169.254.0.0/255.255.0.0',
  'permitted;IP:100.64.0.0/255.192.0.0',
].join(', ');
const CERT_RENEW_MARGIN_MS = 30 * 24 * 60 * 60 * 1000;
const SRV_SIGNER = 'agy-gate.signer';
// 使用独立锁文件名，避免与旧版 Rust `libc::flock` 遗留的常驻空 `.lock` 文件冲突
const LOCK_FILE = '.js.lock';
const STALE_LOCK_MS = 60_000;
const LOCK_WAIT_TIMEOUT_MS = 30_000;

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

/** 默认证书目录：AGEHUB_CERT_DIR 环境变量或 ~/.agyhub/certs。 */
export function defaultCertDir(opts = {}) {
  if (typeof opts.certDir === 'string' && opts.certDir.length > 0) return opts.certDir;
  if (!opts.home && process.env.AGEHUB_CERT_DIR) return process.env.AGEHUB_CERT_DIR;
  return join(dataDir(opts), 'certs');
}

/** 计算 CA 证书的 SHA-256 指纹（冒号分隔大写十六进制，与 openssl/Rust 输出一致）。 */
export function caFingerprint(caPem) {
  if (typeof caPem !== 'string' || !caPem.includes('BEGIN CERTIFICATE')) return '';
  try {
    const x509 = new X509Certificate(caPem);
    return x509.fingerprint256 || '';
  } catch {
    // 兜底手动解码第一个 PEM 块
    try {
      const match = caPem.match(/-----BEGIN CERTIFICATE-----\s*([\s\S]+?)\s*-----END CERTIFICATE-----/);
      if (!match) return '';
      const der = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
      const hex = createHash('sha256').update(der).digest('hex').toUpperCase();
      return hex.match(/.{2}/g)?.join(':') || '';
    } catch {
      return '';
    }
  }
}

/** 计算证书的 SHA-1 指纹（40 位连续大写十六进制，用于精准匹配钥匙串/证书存储删除）。 */
export function caSha1Fingerprint(caPem) {
  if (typeof caPem !== 'string' || !caPem.includes('BEGIN CERTIFICATE')) return '';
  try {
    const x509 = new X509Certificate(caPem);
    if (x509.fingerprint) return x509.fingerprint.replace(/:/g, '').toUpperCase();
  } catch {}
  try {
    const match = caPem.match(/-----BEGIN CERTIFICATE-----\s*([\s\S]+?)\s*-----END CERTIFICATE-----/);
    if (!match) return '';
    const der = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
    return createHash('sha1').update(der).digest('hex').toUpperCase();
  } catch {
    return '';
  }
}

/** 读取已存在的 CA 指纹（只读，不生成任何文件）。 */
export function existingCaFingerprint(dir) {
  try {
    return caFingerprint(readFileSync(join(dir, CA_CERT), 'utf8'));
  } catch {
    return '';
  }
}

/** 读取单条 ASN.1 DER TLV；越界或格式异常返回 null。 */
function readDerTlv(buf, offset, end = buf.length) {
  if (!Buffer.isBuffer(buf) || offset < 0 || offset + 2 > end) return null;
  const tag = buf[offset];
  let lenByte = buf[offset + 1];
  let headerLen = 2;
  let length = 0;

  if ((lenByte & 0x80) === 0) {
    length = lenByte;
  } else {
    const numBytes = lenByte & 0x7f;
    // 拒绝不定长编码与过长字段
    if (numBytes === 0 || numBytes > 4 || offset + 2 + numBytes > end) return null;
    for (let i = 0; i < numBytes; i += 1) {
      length = (length << 8) | buf[offset + 2 + i];
    }
    headerLen = 2 + numBytes;
  }

  const valueStart = offset + headerLen;
  const valueEnd = valueStart + length;
  if (valueEnd > end || valueEnd < valueStart) return null;
  return { tag, valueStart, valueEnd, nextOffset: valueEnd };
}

function isAllowedNameConstraintDns(dns) {
  const lower = String(dns || '').trim().toLowerCase();
  if (!lower || lower.includes('*') || lower.includes(' ')) return false;
  return lower === 'localhost' || lower === '.local' || lower.endsWith('.local') || lower.endsWith('.localhost');
}

function isAllowedNameConstraintIpv4Range(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== 8) return false;
  const ip = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const mask = ((bytes[4] << 24) | (bytes[5] << 16) | (bytes[6] << 8) | bytes[7]) >>> 0;
  if (mask === 0) return false;
  // 校验掩码为连续高位 1（合法 CIDR 前缀掩码）
  const inv = (~mask) >>> 0;
  if (((inv + 1) & inv) !== 0) return false;
  const net = (ip & mask) >>> 0;
  const bcast = (net | inv) >>> 0;
  const toIpv4 = n => `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
  return isAllowedLanIp(toIpv4(net)) && isAllowedLanIp(toIpv4(bcast));
}

function isAllowedNameConstraintIpv6Range(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== 32) return false;
  const first = bytes[0];
  const maskFirst = bytes[16];
  // 仅允许回环 ::1/128、ULA fc00::/7、Link-local fe80::/10
  const isLoopback = bytes.slice(0, 15).every(b => b === 0) && bytes[15] === 1 && bytes.slice(16, 32).every(b => b === 0xff);
  const isUla = (first & 0xfe) === 0xfc && (maskFirst & 0xfe) === 0xfe;
  const isLinkLocal = first === 0xfe && (bytes[1] & 0xc0) === 0x80 && maskFirst === 0xff && (bytes[17] & 0xc0) === 0xc0;
  return isLoopback || isUla || isLinkLocal;
}

/**
 * 同步校验 CA 证书是否带有合规的 X.509 Name Constraints（OID 2.5.29.30）：
 *   1. 有效 X.509 CA 证书（BasicConstraints CA:TRUE）；
 *   2. 含有 Name Constraints 扩展且标记为 critical；
 *   3. 包含至少一条 permittedSubtrees，且全部条目均限定在 localhost/.local/私网/回环范围内。
 */
export function caHasNameConstraints(certPem) {
  if (typeof certPem !== 'string' || !certPem.includes('BEGIN CERTIFICATE')) return false;
  let x509;
  try {
    x509 = new X509Certificate(certPem);
  } catch {
    return false;
  }
  if (!x509.ca || !Buffer.isBuffer(x509.raw)) return false;

  const raw = x509.raw;
  const certSeq = readDerTlv(raw, 0, raw.length);
  if (!certSeq || certSeq.tag !== 0x30) return false;

  const tbsSeq = readDerTlv(raw, certSeq.valueStart, certSeq.valueEnd);
  if (!tbsSeq || tbsSeq.tag !== 0x30) return false;

  // 在 TBSCertificate 中定位 [3] EXPLICIT Extensions (0xA3)
  let extWrapper = null;
  let pos = tbsSeq.valueStart;
  while (pos < tbsSeq.valueEnd) {
    const field = readDerTlv(raw, pos, tbsSeq.valueEnd);
    if (!field) return false;
    if (field.tag === 0xa3) {
      extWrapper = field;
      break;
    }
    pos = field.nextOffset;
  }
  if (!extWrapper) return false;

  const extSeq = readDerTlv(raw, extWrapper.valueStart, extWrapper.valueEnd);
  if (!extSeq || extSeq.tag !== 0x30) return false;

  // OID 2.5.29.30 (id-ce-nameConstraints) 的 DER 值字节为 55 1d 1e
  let extPos = extSeq.valueStart;
  while (extPos < extSeq.valueEnd) {
    const ext = readDerTlv(raw, extPos, extSeq.valueEnd);
    if (!ext || ext.tag !== 0x30) return false;
    extPos = ext.nextOffset;

    const oid = readDerTlv(raw, ext.valueStart, ext.valueEnd);
    if (!oid || oid.tag !== 0x06) continue;
    if (
      oid.valueEnd - oid.valueStart !== 3 ||
      raw[oid.valueStart] !== 0x55 ||
      raw[oid.valueStart + 1] !== 0x1d ||
      raw[oid.valueStart + 2] !== 0x1e
    ) {
      continue;
    }

    let next = readDerTlv(raw, oid.nextOffset, ext.valueEnd);
    if (!next) return false;
    let critical = false;
    if (next.tag === 0x01) {
      critical = next.valueEnd - next.valueStart === 1 && raw[next.valueStart] !== 0;
      next = readDerTlv(raw, next.nextOffset, ext.valueEnd);
    }
    if (!critical || !next || next.tag !== 0x04) return false;

    const ncSeq = readDerTlv(raw, next.valueStart, next.valueEnd);
    if (!ncSeq || ncSeq.tag !== 0x30) return false;

    let permitted = null;
    let ncPos = ncSeq.valueStart;
    while (ncPos < ncSeq.valueEnd) {
      const part = readDerTlv(raw, ncPos, ncSeq.valueEnd);
      if (!part) return false;
      if (part.tag === 0xa0) {
        permitted = part;
        break;
      }
      ncPos = part.nextOffset;
    }
    if (!permitted) return false;

    let subCount = 0;
    let subPos = permitted.valueStart;
    while (subPos < permitted.valueEnd) {
      const subtree = readDerTlv(raw, subPos, permitted.valueEnd);
      if (!subtree || subtree.tag !== 0x30) return false;
      subPos = subtree.nextOffset;

      const base = readDerTlv(raw, subtree.valueStart, subtree.valueEnd);
      if (!base) return false;
      const baseBytes = raw.subarray(base.valueStart, base.valueEnd);
      if (base.tag === 0x82) {
        // dNSName
        if (!isAllowedNameConstraintDns(baseBytes.toString('utf8'))) return false;
      } else if (base.tag === 0x87) {
        // iPAddress
        if (baseBytes.length === 8) {
          if (!isAllowedNameConstraintIpv4Range(baseBytes)) return false;
        } else if (baseBytes.length === 32) {
          if (!isAllowedNameConstraintIpv6Range(baseBytes)) return false;
        } else {
          return false;
        }
      } else {
        // 其他未受限 GeneralName 类型一律拒绝
        return false;
      }
      subCount += 1;
    }

    return subCount > 0;
  }

  return false;
}

/** 校验 CA 证书与私钥是否公钥配对。 */
export function caMatchesKey(certPem, keyPem) {
  if (typeof certPem !== 'string' || typeof keyPem !== 'string') return false;
  try {
    const certPub = new X509Certificate(certPem).publicKey.export({ type: 'spki', format: 'der' });
    const keyPub = createPublicKey(keyPem).export({ type: 'spki', format: 'der' });
    return certPub.equals(keyPub);
  } catch {
    return false;
  }
}

/**
 * 只读检查证书目录中已有 CA 是否带有合规 Name Constraints。
 * 未生成 CA 时返回 null，存在时返回 boolean。
 */
export function existingCaHasNameConstraints(dir) {
  const caPath = join(dir, CA_CERT);
  if (!existsSync(caPath)) return null;
  try {
    return caHasNameConstraints(readFileSync(caPath, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * 读取待用户确认的根证书轮换提示（只包含公开指纹与原因，绝不含私钥）。
 * 若轮换记录对应的 newFingerprint256 已不再是当前 CA，则返回 null。
 */
/**
 * 读取证书轮换提示记录（仅含公开指纹，绝不含旧私钥）。
 * 默认若轮换记录对应的 newFingerprint256 已不再是当前 CA 则返回 null；
 * 卸载清理等场景可传 `{ allowStale: true }` 以读取任何历史残留的 oldSha1。
 */
export function readCaRotation(dir, { allowStale = false } = {}) {
  const file = join(dir, CA_ROTATION_FILE);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (!allowStale) {
      if (typeof parsed.newFingerprint256 !== 'string' || !parsed.newFingerprint256) return null;
      const currentFp = existingCaFingerprint(dir);
      if (currentFp && currentFp !== parsed.newFingerprint256) return null;
    }
    return {
      rotatedAt: typeof parsed.rotatedAt === 'string' ? parsed.rotatedAt : '',
      reason: typeof parsed.reason === 'string' ? parsed.reason : 'missing_name_constraints',
      source: typeof parsed.source === 'string' ? parsed.source : 'existing',
      oldFingerprint256: typeof parsed.oldFingerprint256 === 'string' ? parsed.oldFingerprint256 : '',
      oldSha1: typeof parsed.oldSha1 === 'string' ? parsed.oldSha1 : '',
      newFingerprint256: typeof parsed.newFingerprint256 === 'string' ? parsed.newFingerprint256 : '',
      newSha1: typeof parsed.newSha1 === 'string' ? parsed.newSha1 : '',
      ...(typeof parsed.legacyDir === 'string' && parsed.legacyDir ? { legacyDir: parsed.legacyDir } : {}),
    };
  } catch {
    return null;
  }
}

/** 清除根证书轮换提示（用户确认已在电脑与手机移除旧证书并信任新证书后调用）。 */
export function clearCaRotation(dir) {
  const file = join(dir, CA_ROTATION_FILE);
  if (!existsSync(file)) return { ok: true, cleared: false };
  try {
    unlinkSync(file);
    return { ok: true, cleared: true };
  } catch {
    return { ok: false, cleared: false };
  }
}

/**
 * 判断 IPv4 地址是否位于根 CA Name Constraints 允许的局域网/回环网段内。
 * 绝不把公网 IP 签入服务器证书 SAN，否则会导致整张证书因 permitted subtree violation 被浏览器拒绝。
 */
export function isAllowedLanIp(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map(p => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some(n => n < 0 || n > 255)) return false;
  const [a, b] = nums;
  if (a === 127) return true; // 127.0.0.0/8 回环
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 Link-local
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale 等内网
  return false;
}

/** 过滤出可用于服务器证书 SAN 的合法本机/局域网 IPv4（始终包含 127.0.0.1）。 */
export function filterAllowedLanIps(ips = localIps()) {
  const out = ['127.0.0.1'];
  const seen = new Set(out);
  for (const ip of Array.isArray(ips) ? ips : []) {
    if (!isAllowedLanIp(ip) || seen.has(ip)) continue;
    seen.add(ip);
    out.push(ip);
  }
  return out;
}

/** 检查证书是否已过期或将在 marginMs 内过期。 */
export function certExpiringSoon(certPem, marginMs = 0, nowMs = Date.now()) {
  if (typeof certPem !== 'string' || !certPem.includes('BEGIN CERTIFICATE')) return true;
  try {
    const x509 = new X509Certificate(certPem);
    const notAfterMs = Date.parse(x509.validTo);
    if (!Number.isFinite(notAfterMs)) return true;
    return notAfterMs - nowMs <= marginMs;
  } catch {
    return true;
  }
}

function isLinkLocalV4(ip) {
  return typeof ip === 'string' && ip.startsWith('169.254.');
}

/** 网卡优先级（越小越优先）：Wi-Fi/以太网 > 普通网卡 > VPN/虚拟网桥 > link-local。 */
export function ifaceRank(name, ip) {
  if (isLinkLocalV4(ip)) return 9;
  const lower = String(name || '').toLowerCase();
  if (lower.startsWith('en') || lower.startsWith('eth') || lower.startsWith('wlan') || lower.startsWith('wi-fi')) {
    return 0;
  }
  for (const prefix of [
    'utun', 'ipsec', 'ppp', 'bridge', 'vmnet', 'vboxnet',
    'awdl', 'llw', 'anpi', 'gif', 'stf', 'ap', 'docker', 'tailscale', 'wg', 'vethernet',
  ]) {
    if (lower.startsWith(prefix)) return 5;
  }
  return 3;
}

/**
 * 收集本机所有可用于访问的 IPv4 地址。
 * 首位固定为 127.0.0.1，后面按网卡优先级排序的非回环 IPv4（手机最容易连上的排第一）。
 */
export function localIps(networkInterfaces = os.networkInterfaces()) {
  const seen = new Set();
  const found = [];

  for (const [name, addrs] of Object.entries(networkInterfaces || {})) {
    if (!Array.isArray(addrs)) continue;
    for (const info of addrs) {
      if (!info) continue;
      const isV4 = info.family === 'IPv4' || info.family === 4;
      if (!isV4 || info.internal || !info.address) continue;
      if (info.address === '127.0.0.1' || seen.has(info.address)) continue;
      seen.add(info.address);
      found.push({ rank: ifaceRank(name, info.address), ip: info.address });
    }
  }

  found.sort((a, b) => a.rank - b.rank);
  return ['127.0.0.1', ...found.map(item => item.ip)];
}

/** 找旧版（agygate）留下的 .agy-certs 目录（有 CA 证书与 CA 私钥）。 */
export function findLegacyCerts(opts = {}) {
  const candidates = [];
  if (typeof opts.legacyCertsDir === 'string' && opts.legacyCertsDir) {
    candidates.push(opts.legacyCertsDir);
  } else if (process.env.AGEHUB_LEGACY_CERTS) {
    candidates.push(process.env.AGEHUB_LEGACY_CERTS);
  }

  // 从本模块目录向上找
  let cur = MODULE_DIR;
  for (let i = 0; i < 5; i += 1) {
    const parent = dirname(cur);
    if (parent === cur) break;
    candidates.push(join(parent, '.agy-certs'));
    cur = parent;
  }

  // 从工作目录向上找
  try {
    let cwd = process.cwd();
    for (let i = 0; i < 4; i += 1) {
      candidates.push(join(cwd, '.agy-certs'));
      const parent = dirname(cwd);
      if (parent === cwd) break;
      cwd = parent;
    }
  } catch {}

  for (const dir of candidates) {
    if (existsSync(join(dir, CA_CERT)) && existsSync(join(dir, CA_KEY))) {
      return dir;
    }
  }
  return null;
}

/**
 * 检查服务器证书的 SAN 是否完整覆盖给定 IP 列表（以及 127.0.0.1 / localhost）。
 * 用 Node 内置 crypto.X509Certificate 精确解析。
 */
export function sanCoversIps(certPem, ips = localIps()) {
  if (typeof certPem !== 'string' || !certPem.includes('BEGIN CERTIFICATE')) return false;
  let x509;
  try {
    x509 = new X509Certificate(certPem);
  } catch {
    return false;
  }
  const san = x509.subjectAltName || '';
  const entries = new Set(
    san
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),
  );
  if (!entries.has('DNS:localhost') || !entries.has('IP Address:127.0.0.1')) {
    return false;
  }
  for (const ip of filterAllowedLanIps(ips)) {
    if (ip === '127.0.0.1') continue;
    if (!entries.has(`IP Address:${ip}`)) {
      return false;
    }
  }
  return true;
}

function opensslBin(opts = {}) {
  if (typeof opts.opensslBin === 'string' && opts.opensslBin) return opts.opensslBin;
  if (process.platform === 'darwin' && existsSync('/usr/bin/openssl')) return '/usr/bin/openssl';
  return 'openssl';
}

async function runOpenssl(args, opts = {}) {
  const bin = opensslBin(opts);
  const res = await outputTimeout(bin, args, 15_000);
  if (!res || !res.ok) {
    const detail = res?.stderrText?.trim() || 'openssl 执行失败或超时';
    throw new Error(`证书操作失败（openssl）：${detail}`);
  }
  return res;
}

/** 生成本地根 CA（EC P-256，1 年有效期，CN=Antigravity Local CA，带 Name Constraints 仅限 localhost 与局域网）。 */
export async function generateCa(opts = {}) {
  const days = Number.isInteger(opts.caDays) && opts.caDays > 0 ? opts.caDays : CA_VALIDITY_DAYS;
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'agy-ca-'));
  try {
    const keyPath = join(tmpDir, 'ca.key');
    const certPath = join(tmpDir, 'ca.crt');
    const extPath = join(tmpDir, 'ca.cnf');
    writeFileSync(
      extPath,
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
        'basicConstraints = critical, CA:TRUE, pathlen:0',
        'keyUsage = critical, keyCertSign, cRLSign, digitalSignature',
        'subjectKeyIdentifier = hash',
        'authorityKeyIdentifier = keyid:always,issuer',
        `nameConstraints = critical, ${CA_NAME_CONSTRAINTS}`,
        '',
      ].join('\n'),
      'utf8',
    );

    await runOpenssl(
      [
        'req',
        '-x509',
        '-newkey', 'ec',
        '-pkeyopt', 'ec_paramgen_curve:prime256v1',
        '-pkeyopt', 'ec_param_enc:named_curve',
        '-nodes',
        '-sha256',
        '-days', String(days),
        '-config', extPath,
        '-keyout', keyPath,
        '-out', certPath,
      ],
      opts,
    );
    return {
      certPem: readFileSync(certPath, 'utf8'),
      keyPem: readFileSync(keyPath, 'utf8'),
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** 用本地根 CA 签发服务器证书（覆盖 localhost + 127.0.0.1 + 允许网段内的局域网 IPv4）。 */
export async function signServerCert(caCertPem, caKeyPem, ips = localIps(), opts = {}) {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'agy-srv-'));
  try {
    const caCertPath = join(tmpDir, 'ca.crt');
    const caKeyPath = join(tmpDir, 'ca.key');
    const srvKeyPath = join(tmpDir, 'srv.key');
    const srvCsrPath = join(tmpDir, 'srv.csr');
    const srvCertPath = join(tmpDir, 'srv.crt');
    const reqCnfPath = join(tmpDir, 'req.cnf');
    const extCnfPath = join(tmpDir, 'ext.cnf');
    const serialPath = join(tmpDir, 'ca.srl');

    writeFileSync(caCertPath, caCertPem, { mode: 0o600 });
    writeFileSync(caKeyPath, caKeyPem, { mode: 0o600 });

    const uniqueIps = filterAllowedLanIps(ips);
    const altNames = ['DNS.1 = localhost'];
    uniqueIps.forEach((ip, index) => {
      altNames.push(`IP.${index + 1} = ${ip}`);
    });

    // 服务器证书有效期不超过 SRV_VALIDITY_DAYS，且不超过签发 CA 的剩余有效天数
    let srvDays = Number.isInteger(opts.srvDays) && opts.srvDays > 0 ? opts.srvDays : SRV_VALIDITY_DAYS;
    try {
      const caX509 = new X509Certificate(caCertPem);
      const caNotAfter = Date.parse(caX509.validTo);
      if (Number.isFinite(caNotAfter)) {
        const remainDays = Math.floor((caNotAfter - Date.now()) / (24 * 60 * 60 * 1000));
        if (remainDays >= 1) srvDays = Math.min(srvDays, remainDays);
      }
    } catch {}

    writeFileSync(
      reqCnfPath,
      [
        '[req]',
        'distinguished_name = dn',
        'prompt = no',
        '',
        '[dn]',
        'CN = Antigravity Hub',
        'O = Antigravity Hub',
        '',
      ].join('\n'),
      'utf8',
    );

    writeFileSync(
      extCnfPath,
      [
        'basicConstraints = CA:FALSE',
        'keyUsage = critical, digitalSignature, keyEncipherment',
        'extendedKeyUsage = serverAuth',
        'subjectKeyIdentifier = hash',
        'authorityKeyIdentifier = keyid,issuer',
        'subjectAltName = @alt_names',
        '',
        '[alt_names]',
        ...altNames,
        '',
      ].join('\n'),
      'utf8',
    );

    await runOpenssl(
      [
        'req',
        '-new',
        '-newkey', 'ec',
        '-pkeyopt', 'ec_paramgen_curve:prime256v1',
        '-pkeyopt', 'ec_param_enc:named_curve',
        '-nodes',
        '-config', reqCnfPath,
        '-keyout', srvKeyPath,
        '-out', srvCsrPath,
      ],
      opts,
    );

    await runOpenssl(
      [
        'x509',
        '-req',
        '-in', srvCsrPath,
        '-CA', caCertPath,
        '-CAkey', caKeyPath,
        '-CAcreateserial',
        '-CAserial', serialPath,
        '-out', srvCertPath,
        '-days', String(srvDays),
        '-sha256',
        '-extfile', extCnfPath,
      ],
      opts,
    );

    return {
      certPem: readFileSync(srvCertPath, 'utf8'),
      keyPem: readFileSync(srvKeyPath, 'utf8'),
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function tryCleanStaleLock(lockPath) {
  try {
    const st = statSync(lockPath);
    const ageMs = Date.now() - st.mtimeMs;
    let ownerDead = false;
    try {
      const content = readFileSync(lockPath, 'utf8').trim();
      if (!content && ageMs > 500) {
        // 超过 500ms 仍为空文件（旧 flock 残留或异常中断），视为陈旧锁
        ownerDead = true;
      } else if (content) {
        const pid = Number(content.split(':')[0]);
        if (Number.isInteger(pid) && pid > 0 && !pidAlive(pid)) {
          ownerDead = true;
        }
      }
    } catch {}
    if (ownerDead || ageMs > STALE_LOCK_MS) {
      unlinkSync(lockPath);
      return true;
    }
  } catch {}
  return false;
}

/**
 * 基于 O_EXCL（`wx`）的跨平台进程互斥锁，避免并发生成两张 CA 互相覆盖。
 */
export async function withCertLock(dir, fn, timeoutMs = LOCK_WAIT_TIMEOUT_MS) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmod700(dir);
  const lockPath = join(dir, LOCK_FILE);
  const deadline = Date.now() + timeoutMs;

  let acquired = false;
  while (!acquired) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeFileSync(fd, `${process.pid}:${Date.now()}\n`);
      } finally {
        closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      if (tryCleanStaleLock(lockPath)) continue;
      if (Date.now() >= deadline) {
        throw new Error('等待证书生成互斥锁超时');
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }

  try {
    return await fn();
  } finally {
    try { unlinkSync(lockPath); } catch {}
  }
}

function writeSecureFile(filePath, content) {
  atomicWriteFile(filePath, content, { encoding: 'utf8', mode: 0o600, dirMode: 0o700 });
  chmod600(filePath);
}

/**
 * 确保证书目录中存在可用的根 CA 与覆盖当前本机 IP 的服务器证书。
 * 复用已有 CA 或旧版 .agy-certs 前，会严格检查有效期、Name Constraints 与密钥配对；
 * 若旧 CA 缺少名称限制则重新生成，并持久化轮换提示（仅公开指纹，不含旧私钥）。
 * @returns {Promise<{ certPem: string, keyPem: string, caPem: string, caFingerprint: string, reissued: boolean, caRotated: boolean, caRotation: object|null }>}
 */
export async function ensureCerts(dir, opts = {}) {
  const ips = Array.isArray(opts.ips) ? opts.ips : localIps();
  return withCertLock(dir, async () => {
    const caCertPath = join(dir, CA_CERT);
    const caKeyPath = join(dir, CA_KEY);
    const srvCertPath = join(dir, SRV_CERT);
    const srvKeyPath = join(dir, SRV_KEY);
    const signerPath = join(dir, SRV_SIGNER);
    const rotationPath = join(dir, CA_ROTATION_FILE);

    const inspectCaReason = (pem, keyPem) => {
      if (!caHasNameConstraints(pem)) return 'missing_name_constraints';
      if (certExpiringSoon(pem, 0)) return 'expired';
      if (!caMatchesKey(pem, keyPem)) return 'invalid_key_pair';
      return null;
    };

    let replacedInfo = null;

    // 1. 尚无 CA 时，检查旧版 .agy-certs：仅当旧 CA 未过期且带合规 Name Constraints 才复用
    if (!(existsSync(caCertPath) && existsSync(caKeyPath))) {
      const legacy = opts.disableLegacyLookup ? null : findLegacyCerts(opts);
      if (legacy) {
        let legacyCaPem = '';
        let legacyCaKeyPem = '';
        try {
          legacyCaPem = readFileSync(join(legacy, CA_CERT), 'utf8');
          legacyCaKeyPem = readFileSync(join(legacy, CA_KEY), 'utf8');
        } catch {}
        const reason = inspectCaReason(legacyCaPem, legacyCaKeyPem);
        if (!reason) {
          copyFileSync(join(legacy, CA_CERT), caCertPath);
          copyFileSync(join(legacy, CA_KEY), caKeyPath);
          chmod600(caCertPath);
          chmod600(caKeyPath);
        } else {
          // 跳过复制无名称限制或已失效的旧版 .agy-certs CA，记录旧指纹以便提示用户清理
          replacedInfo = {
            reason,
            source: 'legacy-agy-certs',
            oldFingerprint256: caFingerprint(legacyCaPem),
            oldSha1: caSha1Fingerprint(legacyCaPem),
            legacyDir: legacy,
          };
        }
      }
    }

    // 2. 根 CA：存在、未过期、带合规 Name Constraints 且密钥配对才复用，否则重新生成
    let caPem;
    let caKeyPem;
    if (existsSync(caCertPath) && existsSync(caKeyPath)) {
      const existingCaPem = readFileSync(caCertPath, 'utf8');
      const existingCaKeyPem = readFileSync(caKeyPath, 'utf8');
      const reason = inspectCaReason(existingCaPem, existingCaKeyPem);
      if (!reason) {
        caPem = existingCaPem;
        caKeyPem = existingCaKeyPem;
      } else {
        replacedInfo = {
          reason,
          source: 'existing',
          oldFingerprint256: caFingerprint(existingCaPem),
          oldSha1: caSha1Fingerprint(existingCaPem),
        };
      }
    }

    let caRotated = false;
    let caRotation = null;
    if (!caPem || !caKeyPem) {
      const generated = await generateCa(opts);
      caPem = generated.certPem;
      caKeyPem = generated.keyPem;
      writeSecureFile(caCertPath, caPem);
      writeSecureFile(caKeyPath, caKeyPem);

      if (replacedInfo) {
        caRotated = true;
        caRotation = {
          rotatedAt: new Date().toISOString(),
          reason: replacedInfo.reason,
          source: replacedInfo.source,
          oldFingerprint256: replacedInfo.oldFingerprint256,
          oldSha1: replacedInfo.oldSha1,
          newFingerprint256: caFingerprint(caPem),
          newSha1: caSha1Fingerprint(caPem),
          ...(replacedInfo.legacyDir ? { legacyDir: replacedInfo.legacyDir } : {}),
        };
        writeSecureFile(rotationPath, `${JSON.stringify(caRotation, null, 2)}\n`);
      }
    }

    // 3. 服务器证书：检查签发者 CA 指纹 + SAN 是否覆盖当前所有允许网段 IP + 未临近过期
    const fp = caFingerprint(caPem);
    let signerOk = false;
    try {
      signerOk = readFileSync(signerPath, 'utf8').trim() === fp;
    } catch {}

    let needReissue = true;
    if (existsSync(srvCertPath) && existsSync(srvKeyPath) && signerOk) {
      const existingSrv = readFileSync(srvCertPath, 'utf8');
      if (sanCoversIps(existingSrv, ips) && !certExpiringSoon(existingSrv, CERT_RENEW_MARGIN_MS)) {
        needReissue = false;
      }
    }

    let certPem;
    let keyPem;
    if (needReissue) {
      const signed = await signServerCert(caPem, caKeyPem, ips, opts);
      certPem = signed.certPem;
      keyPem = signed.keyPem;
      writeSecureFile(srvCertPath, certPem);
      writeSecureFile(srvKeyPath, keyPem);
      atomicWriteFile(signerPath, fp, { encoding: 'utf8', mode: 0o600, dirMode: 0o700 });
    } else {
      certPem = readFileSync(srvCertPath, 'utf8');
      keyPem = readFileSync(srvKeyPath, 'utf8');
    }

    return {
      certPem,
      keyPem,
      caPem,
      caFingerprint: fp,
      reissued: needReissue,
      caRotated,
      caRotation,
    };
  });
}

/**
 * 构建支持原地热替换证书的 TLS SecureContext 管理器（用于换 Wi-Fi 重签不中断连接）。
 */
export function createDynamicTlsContext(initialBundle) {
  let current = tls.createSecureContext({
    key: initialBundle.keyPem,
    cert: initialBundle.certPem,
  });

  return {
    getContext() {
      return current;
    },
    replace(bundle) {
      current = tls.createSecureContext({
        key: bundle.keyPem,
        cert: bundle.certPem,
      });
    },
    sniCallback(_servername, cb) {
      cb(null, current);
    },
  };
}
