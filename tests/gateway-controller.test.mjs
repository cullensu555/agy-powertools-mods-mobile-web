import test from 'node:test';
import assert from 'node:assert/strict';
import { createGatewayController, resolveJsRuntime } from '../lib/gateway-controller.mjs';

test('网关状态只显示真实运行链接，不透传口令和pid', async () => {
  const controller = createGatewayController({ run: async args => {
    assert.deepEqual(args, ['status']);
    return { version: '1.3.3', token: 'private', web: { running: false, url: 'hidden' }, ssh_web: { running: true, url: 'https://localhost:18897/' }, ca_trusted: true };
  } });
  const value = await controller({ method: 'gateway.status' });
  assert.equal(value.web.url, '');
  assert.equal(value.ssh_web.url, 'https://localhost:18897/');
  assert.equal(Object.hasOwn(value, 'token'), false);
});

test('启停固定命令，禁用先保存开关再停服务', async () => {
  const calls = [];
  const controller = createGatewayController({ run: async args => { calls.push(args); return { ok: true }; } });
  await controller({ method: 'gateway.setEnabled', kind: 'web', enabled: false });
  assert.deepEqual(calls, [['status'], ['set-enabled', 'web', '0'], ['stop-web']]);
  calls.length = 0;
  await controller({ method: 'gateway.setEnabled', kind: 'ssh_web', enabled: true, target: 'sample-host' });
  assert.deepEqual(calls, [['status'], ['set-enabled', 'ssh_web', '1'], ['start-ssh-web', '--target', 'sample-host']]);
});

test('无效SSH参数不修改配置，未知命令不会落到内核run', async () => {
  let calls = 0;
  const controller = createGatewayController({ run: async () => { calls++; return {}; } });
  await assert.rejects(controller({ method: 'gateway.setEnabled', kind: 'ssh_web', enabled: true, target: '--bad' }), /SSH/);
  await assert.rejects(controller({ method: 'gateway.execute', command: 'run' }), /不支持/);
  assert.equal(calls, 0);
});

test('旧网关运行时拒绝变更，不修改配置或替换服务', async () => {
  const calls = [];
  const controller = createGatewayController({ run: async args => { calls.push(args); return { web: { running: true, current: false } }; } });
  for (const request of [{ method: 'gateway.setEnabled', kind: 'web', enabled: false }, { method: 'gateway.rotateToken' }, { method: 'gateway.reconcile' }]) {
    const result = await controller(request);
    assert.equal(result.ok, false);
    assert.match(result.error, /旧 AgyHub/);
  }
  assert.deepEqual(calls, [['status'], ['status'], ['status']]);
});

test('同安装路径升级前的融合内核不误判为旧App，也不自动重启', async () => {
  const calls = [];
  const controller = createGatewayController({run: async args => { calls.push(args); return {ok: true, web: {running: true, current: false, owned: true}}; }});
  assert.equal((await controller({method: 'gateway.status'})).legacyActive, false);
  calls.length = 0;
  assert.equal((await controller({method: 'gateway.reconcile'})).ok, true);
  assert.ok(calls.every(args => args[0] === 'status'));
});

test('二维码仅从内核当前运行链接本地生成', async () => {
  const controller = createGatewayController({ run: async args => {
    assert.deepEqual(args, ['status']);
    return { web: { running: true, url: 'https://localhost:18898/?t=fixture' } };
  } });
  const value = await controller({ method: 'gateway.qr', kind: 'web', url: 'https://example.com' });
  assert.match(value.dataUrl, /^data:image\/gif;base64,/);
  assert.equal(value.url, 'https://localhost:18898/?t=fixture');
  await assert.rejects(controller({ method: 'gateway.qr', kind: 'ssh_web' }), /先启动/);
});

test('复制只取当前网关链接，不允许客户端指定剪贴板内容', async () => {
  let copied;
  const controller = createGatewayController({run: async () => ({web: {running: true, url: 'https://localhost:18898/?t=fixture'}}), clipboard: async value => { copied = value; }});
  assert.equal((await controller({method: 'gateway.copyLink', kind: 'web', url: 'untrusted'})).ok, true);
  assert.equal(copied, 'https://localhost:18898/?t=fixture');
  await assert.rejects(controller({method: 'gateway.copyLink', kind: 'ssh_web'}), /先启动/);
});

test('没有融合内核时明确不可用，不依赖旧AgyHub安装', async () => {
  const controller = createGatewayController({ binary: '/nonexistent/fusion-gateway' });
  assert.equal((await controller({ method: 'gateway.status' })).available, false);
});

test('gateway.trustCert 转发 trust-cert --json 并给足密码确认超时', async () => {
  const seen = [];
  const controller = createGatewayController({
    run: async (args, timeoutMs) => {
      seen.push({ args, timeoutMs });
      return { ok: true, trusted: true };
    }
  });
  const res = await controller({ method: 'gateway.trustCert' });
  assert.deepEqual(res, { ok: true, trusted: true });
  assert.deepEqual(seen[0].args, ['trust-cert', '--json']);
  assert.ok(seen[0].timeoutMs >= 180000);
});

test('gateway.status 透传 CA 名称限制与轮换提示（不暴露本机 legacyDir 路径）', async () => {
  const controller = createGatewayController({
    run: async () => ({
      version: '1.0.5',
      ca_trusted: false,
      ca_has_name_constraints: true,
      ca_rotation: {
        rotatedAt: '2026-12-29T00:00:00.000Z',
        reason: 'missing_name_constraints',
        source: 'legacy-agy-certs',
        oldSha1: 'A'.repeat(40),
        newSha1: 'B'.repeat(40),
        legacyDir: '/fixture/legacy/.agy-certs',
      },
      web: { running: false },
      ssh_web: { running: false },
    }),
  });
  const st = await controller({ method: 'gateway.status' });
  assert.equal(st.caHasNameConstraints, true);
  assert.equal(st.caRotation.oldSha1, 'A'.repeat(40));
  assert.equal(st.caRotation.newSha1, 'B'.repeat(40));
  assert.equal(st.caRotation.hasLegacyDir, true);
  assert.equal(Object.hasOwn(st.caRotation, 'legacyDir'), false);
});

test('gateway.reconcile 检测到旧 CA 缺少名称限制时重启本插件自有网关进程', async () => {
  const calls = [];
  const controller = createGatewayController({
    run: async args => {
      calls.push(args);
      if (args[0] === 'status') {
        return {
          ca_has_name_constraints: false,
          web: { enabled: true, running: true, current: false, owned: true },
          ssh_web: { enabled: false, running: false },
        };
      }
      return { ok: true };
    },
  });
  const res = await controller({ method: 'gateway.reconcile' });
  assert.equal(res.ok, true);
  assert.deepEqual(calls, [['status'], ['status'], ['stop-web'], ['start-web']]);
});

test('gateway.removeOldCert 与 gateway.dismissCertNotice 转发固定安全命令', async () => {
  const calls = [];
  const controller = createGatewayController({
    run: async (args, timeoutMs) => {
      calls.push({ args, timeoutMs });
      return { ok: true };
    },
  });
  await controller({ method: 'gateway.removeOldCert' });
  await controller({ method: 'gateway.dismissCertNotice' });
  assert.deepEqual(calls[0].args, ['untrust-cert', '--old', '--json']);
  assert.ok(calls[0].timeoutMs >= 180000);
  assert.deepEqual(calls[1].args, ['dismiss-cert-notice']);
});

test('gateway.stopOwned 只停止本插件自有运行中网关，不触碰非自有旧 App 也不改开关配置', async () => {
  const calls = [];
  const controller = createGatewayController({
    run: async args => {
      calls.push(args);
      if (args[0] === 'status') {
        return {
          web: { enabled: true, running: true, owned: true },
          ssh_web: { enabled: true, running: true, owned: false },
        };
      }
      return { ok: true };
    },
  });
  const res = await controller({ method: 'gateway.stopOwned' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.stopped, ['web']);
  assert.deepEqual(calls, [['status'], ['stop-web']]);
});

test('resolveJsRuntime 在 Windows 优先选择 >=22.13 控制台版 node.exe，否则回退 execPath', () => {
  const picked = resolveJsRuntime({
    platform: 'win32',
    execPath: 'C:\\Program Files\\Antigravity\\Antigravity.exe',
    env: { PATH: 'C:\\old-node;C:\\new-node' },
    fileExists: p => p.includes('old-node') || p.includes('new-node'),
    probeVersion: p => (p.includes('old-node') ? '20.11.0\n' : '22.14.0\n'),
  });
  assert.equal(picked.stripElectronRunAsNode, true);
  assert.ok(picked.cmd.includes('new-node'));

  const fallback = resolveJsRuntime({
    platform: 'win32',
    execPath: 'C:\\Program Files\\Antigravity\\Antigravity.exe',
    env: { PATH: 'C:\\old-node' },
    fileExists: p => p.includes('old-node'),
    probeVersion: () => '20.18.0\n',
  });
  assert.deepEqual(fallback, {
    cmd: 'C:\\Program Files\\Antigravity\\Antigravity.exe',
    stripElectronRunAsNode: false,
  });

  const nonWin = resolveJsRuntime({
    platform: 'darwin',
    execPath: '/opt/node/bin/node',
  });
  assert.deepEqual(nonWin, { cmd: '/opt/node/bin/node', stripElectronRunAsNode: false });
});

test('gateway.status 在 TTL 内命中缓存，变更操作立即失效且 starting 过渡态不缓存', async () => {
  let clock = 1000;
  let calls = 0;
  let starting = false;
  const controller = createGatewayController({
    statusCacheTtlMs: 8000,
    now: () => clock,
    run: async args => {
      calls += 1;
      if (args[0] === 'status') {
        return { version: '1.0.7', web: { running: !starting, starting, url: 'https://localhost:18898/' } };
      }
      return { ok: true };
    },
  });

  const s1 = await controller({ method: 'gateway.status' });
  const s2 = await controller({ method: 'gateway.status' });
  assert.equal(calls, 1);
  assert.deepEqual(s2, s1);

  // 超过 TTL 后重新查询
  clock += 9000;
  await controller({ method: 'gateway.status' });
  assert.equal(calls, 2);

  // 写操作立即失效缓存
  await controller({ method: 'gateway.rotateToken' });
  const callsAfterRotate = calls;
  await controller({ method: 'gateway.status' });
  assert.equal(calls, callsAfterRotate + 1);

  // starting 过渡态不缓存
  starting = true;
  clock += 9000;
  const beforeStarting = calls;
  await controller({ method: 'gateway.status' });
  await controller({ method: 'gateway.status' });
  assert.equal(calls, beforeStarting + 2);
});
