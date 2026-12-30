import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import http2 from 'node:http2';
import tls from 'node:tls';
import { gunzipSync, gzipSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureCerts } from '../lib/gateway-cert.mjs';
import { GatewayConfig } from '../lib/gateway-config.mjs';
import { TokenSource, safeTokenEqual, startGatewayServer, tokenOk, wsOriginOk } from '../lib/gateway-server.mjs';
import { collectSshHosts, parseSubcommand, runCli } from '../lib/gateway-cli.mjs';
import { createGatewayController } from '../lib/gateway-controller.mjs';

const CLI_PATH = fileURLToPath(new URL('../lib/gateway-cli.mjs', import.meta.url));

async function withTempDir(prefix, fn) {
  const base = realpathSync(os.tmpdir());
  const dir = mkdtempSync(join(base, prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function h2Request(client, headers, body = null) {
  return new Promise((resolve, reject) => {
    const req = client.request(headers);
    let respHeaders = {};
    const chunks = [];
    req.once('response', h => {
      respHeaders = h;
    });
    req.on('data', c => chunks.push(c));
    req.once('end', () => {
      resolve({ status: respHeaders[':status'], headers: respHeaders, body: Buffer.concat(chunks) });
    });
    req.once('error', reject);
    if (body) req.end(body);
    else req.end();
  });
}

function runCliSubprocess(args, home) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [CLI_PATH, ...args],
      { timeout: 15_000, env: { ...process.env, HOME: home }, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) reject(Object.assign(err, { stdout, stderr }));
        else resolve({ stdout, stderr });
      },
    );
  });
}

test('server: HTTP/2 多路复用（6 条永不结束流并存时短请求秒返）、鉴权种 Cookie、bundle/RPC 路由与断流释放上游', async () => {
  await withTempDir('agy-srv-e2e-', async root => {
    const certDir = join(root, 'certs');
    const bundle = await ensureCerts(certDir, { ips: ['127.0.0.1'], disableLegacyLookup: true });

    // 准备 Powertools bundle 与本地 UDS RPC 宿主
    mkdirSync(join(root, 'web'), { recursive: true });
    writeFileSync(join(root, 'web', 'powertools-web.js'), 'window.__PT_LOADED__ = true;');

    const cfgDir = join(root, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools-mods-mobile-web');
    mkdirSync(cfgDir, { recursive: true });
    const rpcSock = join(root, 'rpc.sock');
    const rpcKey = 'b'.repeat(64);
    const rpcCfg = join(cfgDir, 'web-host.json');
    writeFileSync(rpcCfg, JSON.stringify({ socketPath: rpcSock, key: rpcKey }), { mode: 0o600 });
    chmodSync(rpcCfg, 0o600);

    const rpcServer = http.createServer((req, res) => {
      assert.equal(req.headers['x-agy-internal-key'], rpcKey);
      assert.equal(req.headers['x-agy-internal-scope'], 'web');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rpc: 'pong' }));
    });
    await new Promise(resolve => rpcServer.listen(rpcSock, resolve));

    // 准备模拟上游 language_server（首页 + 永不结束 SSE 流 + 短响应）
    let activeStreams = 0;
    const closedStreams = [];
    const upstreamServer = http.createServer((req, res) => {
      if (req.url.startsWith('/sse')) {
        activeStreams += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: hi\n\n');
        req.on('close', () => {
          activeStreams -= 1;
          closedStreams.push(req.url);
        });
        return;
      }
      if (req.url.startsWith('/ping')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('pong');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Raw</title></head><body><script>{"csrfToken":""}</script></body></html>');
    });
    await new Promise(resolve => upstreamServer.listen(0, '127.0.0.1', resolve));
    const upstreamPort = upstreamServer.address().port;

    const token = 'a1b2c3d4e5f60708';
    const gw = await startGatewayServer({
      port: 0,
      host: '127.0.0.1',
      certBundle: bundle,
      tokenSource: new TokenSource(token, token),
      caPem: bundle.caPem,
      sshWeb: false,
      home: root,
      gatewayRoot: root,
      findUpstream: async () => upstreamPort,
    });

    const client = http2.connect(`https://127.0.0.1:${gw.port}`, { ca: bundle.caPem });

    try {
      // 1. 内置免口令路由
      const caResp = await h2Request(client, { ':path': '/__agy/ca.crt', ':method': 'GET' });
      assert.equal(caResp.status, 200);
      assert.ok(caResp.body.toString('utf8').includes('BEGIN CERTIFICATE'));

      const redir = await h2Request(client, { ':path': '/__agy/?t=abc', ':method': 'GET' });
      assert.equal(redir.status, 302);
      assert.equal(redir.headers.location, '/?t=abc');

      // 2. 未鉴权访问首页和 bundle 必须 401
      const unauthHome = await h2Request(client, { ':path': '/', ':method': 'GET' });
      assert.equal(unauthHome.status, 401);
      const unauthBundle = await h2Request(client, { ':path': '/__agy/powertools.js', ':method': 'GET' });
      assert.equal(unauthBundle.status, 401);

      // 3. 带 ?t= 首次访问首页：返回 200、注入 powertools.js、并种带 HttpOnly + Secure + SameSite=Lax 的 agygate Cookie
      const authHome = await h2Request(client, { ':path': `/?t=${token}`, ':method': 'GET' });
      assert.equal(authHome.status, 200);
      const setCookie = String(authHome.headers['set-cookie'] || '');
      assert.ok(setCookie.includes(`agygate=${token}`));
      assert.match(setCookie, /\bHttpOnly\b/);
      assert.match(setCookie, /\bSecure\b/);
      assert.match(setCookie, /\bSameSite=Lax\b/);
      assert.ok(authHome.body.toString('utf8').includes('/__agy/powertools.js'));

      // 4. 仅凭 Cookie 访问 bundle -> 200
      const bundleResp = await h2Request(client, {
        ':path': '/__agy/powertools.js',
        ':method': 'GET',
        cookie: `agygate=${token}`,
      });
      assert.equal(bundleResp.status, 200);
      assert.equal(bundleResp.body.toString('utf8'), 'window.__PT_LOADED__ = true;');

      // 5. /__agy/powertools/rpc 校验错误 Origin 返回 403，合法请求返回 200
      const authority = `127.0.0.1:${gw.port}`;
      const badOrigin = await h2Request(
        client,
        {
          ':path': '/__agy/powertools/rpc',
          ':method': 'POST',
          ':authority': authority,
          cookie: `agygate=${token}`,
          origin: 'https://evil.example',
          'x-agy-powertools': 'web',
          'content-type': 'application/json',
        },
        Buffer.from('{}'),
      );
      assert.equal(badOrigin.status, 403);

      const okRpc = await h2Request(
        client,
        {
          ':path': '/__agy/powertools/rpc',
          ':method': 'POST',
          ':authority': authority,
          cookie: `agygate=${token}`,
          origin: `https://${authority}`,
          'x-agy-powertools': 'web',
          'content-type': 'application/json',
        },
        Buffer.from('{"method":"ping"}'),
      );
      assert.equal(okRpc.status, 200);
      assert.deepEqual(JSON.parse(okRpc.body.toString('utf8')), { ok: true, rpc: 'pong' });

      // 6. 同时挂起 6 条永不结束的 SSE 流，第 7 条短请求必须照常快速返回 200
      const openStreams = [];
      for (let i = 0; i < 6; i += 1) {
        const s = client.request({
          ':path': `/sse?id=${i}`,
          ':method': 'GET',
          cookie: `agygate=${token}`,
        });
        await new Promise((resolve, reject) => {
          s.once('data', resolve);
          s.once('error', reject);
        });
        openStreams.push(s);
      }
      assert.equal(activeStreams, 6);

      const started = Date.now();
      const quick = await h2Request(client, {
        ':path': '/ping',
        ':method': 'GET',
        cookie: `agygate=${token}`,
      });
      assert.equal(quick.status, 200);
      assert.equal(quick.body.toString('utf8'), 'pong');
      assert.ok(Date.now() - started < 1000);

      // 7. 浏览器关闭 6 条流后，上游连接必须及时释放（不泄漏 fd）
      for (const s of openStreams) {
        s.close(http2.constants.NGHTTP2_CANCEL);
      }
      const waitDeadline = Date.now() + 2000;
      while (activeStreams > 0 && Date.now() < waitDeadline) {
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      assert.equal(activeStreams, 0);
      assert.equal(closedStreams.length, 6);
    } finally {
      client.close();
      await gw.close();
      await new Promise(resolve => upstreamServer.close(resolve));
      await new Promise(resolve => rpcServer.close(resolve));
    }
  });
});

test('server: safeTokenEqual 与 tokenOk 固定耗时精确匹配口令并拒绝拼接与伪装路径', () => {
  const token = 'test-key-1234';
  assert.equal(safeTokenEqual(token, token), true);
  assert.equal(safeTokenEqual('test-key-123', token), false);
  assert.equal(safeTokenEqual('test-key-12345', token), false);
  assert.equal(safeTokenEqual('', token), false);
  assert.equal(safeTokenEqual(token, ''), false);
  assert.equal(tokenOk([], '/__agy/powertools.js?t=test-key-1234', token), true);
  assert.equal(tokenOk([['cookie', 'foo=1; agygate=test-key-1234']], '/__agy/powertools.js', token), true);
  assert.equal(tokenOk([], '/__agy/powertools.js', token), false);
  assert.equal(tokenOk([], '/__agy/powertools.js?t=test-key-1234-extra', token), false);
  assert.equal(tokenOk([], '/__agy/powertools.js?other=test-key-1234', token), false);
});

test('cli: 子命令解析剥离带值开关，ssh-hosts 展开 Include', async () => {
  assert.equal(parseSubcommand(['--port', '18898', 'status']), 'status');
  assert.equal(parseSubcommand(['--target', 'status', 'start-ssh-web']), 'start-ssh-web');
  assert.equal(parseSubcommand(['--version']), 'version');
  assert.equal(parseSubcommand(['-h']), 'help');
  assert.equal(parseSubcommand(['--port', '18898']), 'run');

  await withTempDir('agy-ssh-cfg-', home => {
    const sshDir = join(home, '.ssh');
    const confD = join(sshDir, 'config.d');
    mkdirSync(confD, { recursive: true });
    writeFileSync(join(sshDir, 'config'), 'Include config.d/*.conf\nHost alpha *\nHost !excluded beta\n');
    writeFileSync(join(confD, 'work.conf'), 'Host gamma\n');
    const hosts = collectSshHosts(join(sshDir, 'config'), sshDir, [], 0, { home });
    assert.deepEqual(hosts, ['gamma', 'alpha', 'beta']);
  });
});

test('cli: 临时 HOME 下端到端 start-web -> status(完整字段对齐) -> rotate-token -> stop-web 闭环', async () => {
  await withTempDir('agy-cli-e2e-', async home => {
    // 绝不用 8898/8897，防止触碰本机正在运行的服务
    const cfg = GatewayConfig.default({ home });
    cfg.web_port = 18988;
    cfg.ssh_web_port = 18987;
    cfg.save();

    try {
      const startRes = await runCliSubprocess(['start-web'], home);
      const started = JSON.parse(startRes.stdout.trim());
      assert.equal(started.ok, true);
      assert.equal(started.running, true);
      assert.equal(started.port, 18988);
      assert.ok(started.pid > 0);

      // status 输出单行 JSON，核对 docs/JS_GATEWAY_REWRITE.md 5.2 全部契约字段
      const statusRes = await runCliSubprocess(['status'], home);
      const status = JSON.parse(statusRes.stdout.trim());
      for (const topKey of [
        'version', 'token', 'both_on', 'lan_ip', 'ca_fingerprint', 'ca_trusted',
        'ca_has_name_constraints', 'ca_rotation',
        'upstream_ok', 'upstream_port', 'web', 'ssh_web',
      ]) {
        assert.ok(Object.hasOwn(status, topKey), `status 缺少顶层字段: ${topKey}`);
      }
      assert.equal(status.ca_has_name_constraints, true);
      if (status.ca_rotation !== null) {
        assert.equal(status.ca_rotation.reason, 'missing_name_constraints');
        const dismissRes = await runCliSubprocess(['dismiss-cert-notice'], home);
        const dismissed = JSON.parse(dismissRes.stdout.trim());
        assert.equal(dismissed.ok, true);
        assert.equal(dismissed.cleared, true);
        const afterDismiss = JSON.parse((await runCliSubprocess(['status'], home)).stdout.trim());
        assert.equal(afterDismiss.ca_rotation, null);
      } else {
        const dismissRes = await runCliSubprocess(['dismiss-cert-notice'], home);
        const dismissed = JSON.parse(dismissRes.stdout.trim());
        assert.equal(dismissed.ok, true);
        assert.equal(dismissed.cleared, false);
      }
      for (const svcKey of [
        'running', 'starting', 'current', 'owned', 'pid', 'port', 'url', 'enabled', 'last_error', 'preferred_port', 'lan_accessible',
      ]) {
        assert.ok(Object.hasOwn(status.web, svcKey), `status.web 缺少字段: ${svcKey}`);
        assert.ok(Object.hasOwn(status.ssh_web, svcKey), `status.ssh_web 缺少字段: ${svcKey}`);
      }
      assert.ok(Object.hasOwn(status.ssh_web, 'target'));
      assert.equal(status.web.running, true);
      assert.equal(status.web.current, true);
      assert.equal(status.web.owned, true);
      assert.equal(status.web.port, 18988);

      // 幂等再启动必须复用同一 PID
      const reuseRes = await runCliSubprocess(['start-web'], home);
      const reused = JSON.parse(reuseRes.stdout.trim());
      assert.equal(reused.ok, true);
      assert.equal(reused.reused, true);
      assert.equal(reused.pid, started.pid);

      // rotate-token 立即更换并落盘
      const rotRes = await runCliSubprocess(['rotate-token'], home);
      const rot = JSON.parse(rotRes.stdout.trim());
      assert.equal(rot.ok, true);
      assert.notEqual(rot.token, status.token);

      // stop-web 优雅停止并清理登记
      const stopRes = await runCliSubprocess(['stop-web'], home);
      const stopped = JSON.parse(stopRes.stdout.trim());
      assert.equal(stopped.ok, true);
      assert.equal(stopped.stopped.length, 1);
      assert.equal(stopped.stopped[0].pid, started.pid);

      const afterRes = await runCliSubprocess(['status'], home);
      const after = JSON.parse(afterRes.stdout.trim());
      assert.equal(after.web.running, false);
    } finally {
      // 兜底确保测试子进程彻底清理
      await runCliSubprocess(['stop'], home).catch(() => {});
    }
  });
});

test('cli: runCli 内存调用 set-enabled / usage / version / help', async () => {
  await withTempDir('agy-cli-mem-', async home => {
    const out = [];
    const code1 = await runCli(['--version'], { writeOut: s => out.push(s), opts: { home } });
    assert.equal(code1, 0);
    assert.match(out.join(''), /^agyhub /);

    out.length = 0;
    const code2 = await runCli(['set-enabled', 'ssh_web', '1'], { writeOut: s => out.push(s), opts: { home } });
    assert.equal(code2, 0);
    assert.equal(JSON.parse(out.join('')).ssh_web_enabled, true);

    out.length = 0;
    const code3 = await runCli(['usage', 'off'], { writeOut: s => out.push(s), opts: { home } });
    assert.equal(code3, 0);
    assert.equal(JSON.parse(out.join('')).enabled, false);
  });
});

test('controller: createGatewayController 默认入口直连纯 JS 网关（不传 mock run）完整走通 status/qr/start/stop', async () => {
  await withTempDir('agy-ctrl-e2e-', async home => {
    const cfg = GatewayConfig.default({ home });
    cfg.web_port = 18990;
    cfg.ssh_web_port = 18989;
    cfg.web_enabled = false;
    cfg.save();

    const controller = createGatewayController({ home });
    try {
      const s0 = await controller({ method: 'gateway.status' });
      assert.equal(s0.ok, true);
      assert.equal(s0.available, true);
      assert.equal(s0.legacyActive, false);
      assert.equal(s0.web.running, false);

      const started = await controller({ method: 'gateway.setEnabled', kind: 'web', enabled: true });
      assert.equal(started.ok, true);
      assert.equal(started.running, true);

      const s1 = await controller({ method: 'gateway.status' });
      assert.equal(s1.web.running, true);
      assert.equal(s1.web.port, 18990);
      assert.match(s1.web.url, /^https:\/\/.*:18990\/\?t=[0-9a-f]{16}$/);

      const qr = await controller({ method: 'gateway.qr', kind: 'web' });
      assert.equal(qr.ok, true);
      assert.match(qr.dataUrl, /^data:image\/gif;base64,/);

      const stopped = await controller({ method: 'gateway.setEnabled', kind: 'web', enabled: false });
      assert.equal(stopped.ok, true);
      const s2 = await controller({ method: 'gateway.status' });
      assert.equal(s2.web.running, false);
    } finally {
      await runCliSubprocess(['stop'], home).catch(() => {});
    }
  });
});

test('server: /main.js 单飞缓存、上游 gzip 解压打补丁、浏览器 gzip 与 304 协商，及 powertools.js 压缩缓存', async () => {
  await withTempDir('agy-cache-e2e-', async root => {
    const certDir = join(root, 'certs');
    const bundle = await ensureCerts(certDir, { ips: ['127.0.0.1'], disableLegacyLookup: true });
    mkdirSync(join(root, 'web'), { recursive: true });
    const ptPayload = '/* powertools */ ' + 'var x=1;\n'.repeat(2000);
    writeFileSync(join(root, 'web', 'powertools-web.js'), ptPayload);

    let mainHits = 0;
    const rawMainJs = '(function(){var DemoComp=function(){};' + 'var pad="hello";\n'.repeat(500) + '}).call(this);';
    const upstreamServer = http.createServer((req, res) => {
      if (req.url === '/main.js') {
        mainHits += 1;
        const gz = gzipSync(Buffer.from(rawMainJs, 'utf8'));
        res.writeHead(200, { 'Content-Type': 'application/javascript', 'Content-Encoding': 'gzip' });
        res.end(gz);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise(resolve => upstreamServer.listen(0, '127.0.0.1', resolve));
    const upstreamPort = upstreamServer.address().port;

    const token = '1122334455667788';
    const gw = await startGatewayServer({
      port: 0,
      host: '127.0.0.1',
      certBundle: bundle,
      tokenSource: new TokenSource(token, token),
      caPem: bundle.caPem,
      sshWeb: false,
      home: root,
      gatewayRoot: root,
      findUpstream: async () => upstreamPort,
    });
    const client = http2.connect(`https://127.0.0.1:${gw.port}`, { ca: bundle.caPem });
    try {
      // 并发 3 次请求 /main.js：必须单飞合并为 1 次上游请求，且返回 gzip + ETag + 注入后的补丁
      const [r1, r2, r3] = await Promise.all([
        h2Request(client, { ':path': '/main.js', ':method': 'GET', cookie: `agygate=${token}`, 'accept-encoding': 'gzip' }),
        h2Request(client, { ':path': '/main.js', ':method': 'GET', cookie: `agygate=${token}`, 'accept-encoding': 'gzip' }),
        h2Request(client, { ':path': '/main.js', ':method': 'GET', cookie: `agygate=${token}` }),
      ]);
      assert.equal(mainHits, 1);
      assert.equal(r1.status, 200);
      assert.equal(r1.headers['content-encoding'], 'gzip');
      assert.ok(r1.headers.etag);
      const unzipped = gunzipSync(r1.body).toString('utf8');
      assert.ok(unzipped.includes('__agyScopeExports'));
      assert.equal(r2.status, 200);
      assert.equal(r3.headers['content-encoding'], undefined);
      assert.equal(r3.body.toString('utf8'), unzipped);

      // 带 If-None-Match 命中 ETag -> 304 Not Modified
      const r304 = await h2Request(client, {
        ':path': '/main.js',
        ':method': 'GET',
        cookie: `agygate=${token}`,
        'if-none-match': r1.headers.etag,
      });
      assert.equal(r304.status, 304);
      assert.equal(r304.body.length, 0);
      assert.equal(mainHits, 1);

      // powertools.js 同样支持 gzip + ETag 304
      const pt1 = await h2Request(client, {
        ':path': '/__agy/powertools.js',
        ':method': 'GET',
        cookie: `agygate=${token}`,
        'accept-encoding': 'gzip',
      });
      assert.equal(pt1.status, 200);
      assert.equal(pt1.headers['content-encoding'], 'gzip');
      assert.equal(gunzipSync(pt1.body).toString('utf8'), ptPayload);
      assert.ok(pt1.body.length < Buffer.byteLength(ptPayload) / 2);

      const pt304 = await h2Request(client, {
        ':path': '/__agy/powertools.js',
        ':method': 'GET',
        cookie: `agygate=${token}`,
        'if-none-match': pt1.headers.etag,
      });
      assert.equal(pt304.status, 304);
    } finally {
      client.close();
      await gw.close();
      await new Promise(resolve => upstreamServer.close(resolve));
    }
  });
});

test('server: wsOriginOk 同源校验、上游转发剥离口令与 Cookie，且换口令后立即断开旧 WebSocket 与 H2 连接', async () => {
  assert.equal(wsOriginOk({ origin: 'https://localhost:8898' }, 'localhost:8898'), true);
  assert.equal(wsOriginOk({ origin: 'https://127.0.0.1:8898' }, '127.0.0.1:8898'), true);
  assert.equal(wsOriginOk({ origin: 'http://localhost:8898' }, 'localhost:8898'), false);
  assert.equal(wsOriginOk({ origin: 'https://evil.example' }, 'localhost:8898'), false);
  assert.equal(wsOriginOk({ origin: 'https://localhost:9999' }, 'localhost:8898'), false);
  assert.equal(wsOriginOk({}, 'localhost:8898'), false);

  await withTempDir('agy-ws-sec-', async root => {
    const certDir = join(root, 'certs');
    const bundle = await ensureCerts(certDir, { ips: ['127.0.0.1'], disableLegacyLookup: true });

    const seenHttp = [];
    const seenWs = [];
    const upstreamSockets = new Set();

    const upstreamServer = http.createServer((req, res) => {
      seenHttp.push({ url: req.url, cookie: req.headers.cookie || '', referer: req.headers.referer || '' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body>ok</body></html>');
    });
    upstreamServer.on('upgrade', (req, socket) => {
      seenWs.push({
        url: req.url,
        origin: req.headers.origin || '',
        cookie: req.headers.cookie || '',
      });
      upstreamSockets.add(socket);
      socket.once('close', () => upstreamSockets.delete(socket));
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: dummy\r\n\r\n',
      );
    });
    await new Promise(resolve => upstreamServer.listen(0, '127.0.0.1', resolve));
    const upstreamPort = upstreamServer.address().port;

    let currentToken = 'initial-token-1111';
    const dynamicTokenSource = { get: () => currentToken };

    const gw = await startGatewayServer({
      port: 0,
      host: '127.0.0.1',
      certBundle: bundle,
      tokenSource: dynamicTokenSource,
      caPem: bundle.caPem,
      sshWeb: false,
      home: root,
      gatewayRoot: root,
      findUpstream: async () => upstreamPort,
      tokenWatchIntervalMs: 40,
    });

    const authority = `127.0.0.1:${gw.port}`;
    const h2Client = http2.connect(`https://${authority}`, { ca: bundle.caPem });
    try {
      // 1. 首次带 ?t= 与混合 Cookie 访问首页：浏览器种 Cookie，但上游绝对看不到 ?t= 与 agygate Cookie
      const homeResp = await h2Request(h2Client, {
        ':path': `/?t=${currentToken}&keep=1`,
        ':method': 'GET',
        cookie: `foo=bar; agygate=${currentToken}; baz=2`,
        referer: `https://${authority}/prev?t=${currentToken}&x=9`,
      });
      assert.equal(homeResp.status, 200);
      assert.ok(String(homeResp.headers['set-cookie'] || '').includes(`agygate=${currentToken}`));
      assert.equal(seenHttp.length, 1);
      assert.equal(seenHttp[0].url, '/?keep=1');
      assert.equal(seenHttp[0].cookie, 'foo=bar; baz=2');
      assert.equal(seenHttp[0].referer, `https://${authority}/prev?x=9`);

      // 2. HTTP/2 WebSocket 缺少 Origin 或跨站 Origin -> 403，且不触达上游
      const badWs1 = await h2Request(h2Client, {
        ':method': 'CONNECT',
        ':protocol': 'websocket',
        ':authority': authority,
        ':path': `/ws?t=${currentToken}`,
      });
      assert.equal(badWs1.status, 403);
      const badWs2 = await h2Request(h2Client, {
        ':method': 'CONNECT',
        ':protocol': 'websocket',
        ':authority': authority,
        ':path': '/ws',
        cookie: `agygate=${currentToken}`,
        origin: 'https://evil.example',
      });
      assert.equal(badWs2.status, 403);
      assert.equal(seenWs.length, 0);

      // 3. HTTP/1.1 Upgrade WebSocket 跨站 Origin -> 403
      const h1BadStatus = await new Promise((resolve, reject) => {
        const sock = tls.connect({ host: '127.0.0.1', port: gw.port, ca: bundle.caPem, ALPNProtocols: ['http/1.1'] }, () => {
          sock.write(
            `GET /ws HTTP/1.1\r\nHost: ${authority}\r\nOrigin: https://evil.example\r\ncookie: agygate=${currentToken}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
          );
        });
        let buf = '';
        sock.on('data', chunk => { buf += chunk.toString('utf8'); });
        sock.once('close', () => resolve(buf.split('\r\n')[0] || ''));
        sock.once('error', reject);
      });
      assert.match(h1BadStatus, /403 Forbidden/);
      assert.equal(seenWs.length, 0);

      // 4. 合法同源 Origin 的 HTTP/2 WebSocket 建立成功，且上游不收到 agygate Cookie 或 ?t=
      const wsStream = h2Client.request({
        ':method': 'CONNECT',
        ':protocol': 'websocket',
        ':authority': authority,
        ':path': `/ws?t=${currentToken}&room=1`,
        origin: `https://${authority}`,
        cookie: `up=1; agygate=${currentToken}`,
      });
      const wsStatus = await new Promise((resolve, reject) => {
        wsStream.once('response', h => resolve(Number(h[':status'])));
        wsStream.once('error', reject);
      });
      assert.equal(wsStatus, 200);
      assert.equal(seenWs.length, 1);
      assert.equal(seenWs[0].url, '/ws?room=1');
      assert.equal(seenWs[0].cookie, 'up=1');
      assert.equal(seenWs[0].origin, `http://127.0.0.1:${upstreamPort}`);

      // 5. 同时建立一条合法同源 HTTP/1.1 WebSocket，再更换口令：两条旧连接必须立即被服务端断开
      const h1Sock = await new Promise((resolve, reject) => {
        const sock = tls.connect({ host: '127.0.0.1', port: gw.port, ca: bundle.caPem, ALPNProtocols: ['http/1.1'] }, () => {
          sock.write(
            `GET /ws2?t=${currentToken}&m=2 HTTP/1.1\r\nHost: ${authority}\r\nOrigin: https://${authority}\r\ncookie: agygate=${currentToken}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
          );
        });
        let headBuf = '';
        const onData = chunk => {
          headBuf += chunk.toString('utf8');
          if (headBuf.includes('\r\n\r\n')) {
            sock.removeListener('data', onData);
            assert.match(headBuf, /101 Switching Protocols/);
            resolve(sock);
          }
        };
        sock.on('data', onData);
        sock.once('error', reject);
      });
      assert.equal(seenWs.length, 2);
      assert.equal(seenWs[1].url, '/ws2?m=2');
      assert.equal(seenWs[1].cookie, '');

      const h2Closed = new Promise(resolve => {
        if (h2Client.closed || h2Client.destroyed) resolve(true);
        else {
          h2Client.once('close', () => resolve(true));
          h2Client.once('error', () => resolve(true));
        }
      });
      const h1Closed = new Promise(resolve => {
        if (h1Sock.destroyed) resolve(true);
        else {
          h1Sock.once('close', () => resolve(true));
          h1Sock.once('error', () => resolve(true));
        }
      });

      // 更换口令（模拟 rotate-token）
      currentToken = 'rotated-token-9999';

      await Promise.race([
        Promise.all([h2Closed, h1Closed]),
        new Promise((_, reject) => setTimeout(() => reject(new Error('换口令后旧连接未在预期内断开')), 2000)),
      ]);
      assert.equal(h2Client.closed || h2Client.destroyed, true);
      assert.equal(h1Sock.destroyed || h1Sock.closed, true);
    } finally {
      for (const s of upstreamSockets) { try { s.destroy(); } catch {} }
      try { h2Client.close(); } catch {}
      await gw.close();
      await new Promise(resolve => upstreamServer.close(resolve));
    }
  });
});
