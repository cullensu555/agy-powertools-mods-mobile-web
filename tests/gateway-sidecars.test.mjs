import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  buildSidecarUpstreamHeaders,
  handleSidecarRoute,
  invalidateSidecarsCache,
  isSidebarSidecar,
  listRunningSidecars,
  matchSidecarByPath,
  parseLoopbackBaseUrl,
} from '../lib/gateway-sidecars.mjs';
import { patchHtml } from '../lib/gateway-inject.mjs';

function makeMockStream() {
  const emitter = new EventEmitter();
  const state = { headers: null, chunks: [], ended: false };
  emitter.destroyed = false;
  emitter.closed = false;
  emitter.writableEnded = false;
  emitter.setTimeout = () => {};
  emitter.respond = (headers, opts = {}) => {
    state.headers = headers;
    if (opts.endStream) {
      emitter.writableEnded = true;
      state.ended = true;
    }
  };
  emitter.end = () => {
    emitter.writableEnded = true;
    state.ended = true;
  };
  return { stream: emitter, state };
}

test('sidecars: parseLoopbackBaseUrl 仅放行 127.0.0.1 / localhost HTTP 端口并提取秘钥', () => {
  const ok1 = parseLoopbackBaseUrl('http://127.0.0.1:55401/?token=abc123');
  assert.deepEqual(ok1, { port: 55401, token: 'abc123' });

  const ok2 = parseLoopbackBaseUrl('http://localhost:52781/?token=xyz');
  assert.deepEqual(ok2, { port: 52781, token: 'xyz' });

  assert.equal(parseLoopbackBaseUrl('https://127.0.0.1:55401/'), null);
  assert.equal(parseLoopbackBaseUrl('http://example.com:8080/'), null);
  assert.equal(parseLoopbackBaseUrl('http://127.0.0.1:99999/'), null);
  assert.equal(parseLoopbackBaseUrl('not-a-url'), null);
});

test('sidecars: isSidebarSidecar 与 matchSidecarByPath 行为准确', () => {
  assert.equal(isSidebarSidecar([{ entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE' }]), false);
  assert.equal(isSidebarSidecar([{ entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE', showInToolbar: true }]), true);
  assert.equal(isSidebarSidecar([{ entrypoint: 'SIDECAR_UI_ENTRYPOINT_SIDEBAR' }]), true);

  const items = [
    { id: 'demo/panel', port: 55001, token: 't1' },
    { id: 'demo/panel-v2', port: 55002, token: 't2' },
  ];
  assert.deepEqual(matchSidecarByPath('/__agy/sidecars/demo/panel', items), {
    item: items[0],
    needsSlashRedirect: true,
    targetPath: '/',
  });
  assert.deepEqual(matchSidecarByPath('/__agy/sidecars/demo/panel-v2/api/badge', items), {
    item: items[1],
    needsSlashRedirect: false,
    targetPath: '/api/badge',
  });
  assert.equal(matchSidecarByPath('/__agy/sidecars/unknown/app', items), null);
});

test('sidecars: buildSidecarUpstreamHeaders 剔除 Cookie/Authorization 并注入 X-Sidecar-Token', () => {
  const out = buildSidecarUpstreamHeaders(
    [
      ['Accept', 'application/json'],
      ['Cookie', 'agygate=secret'],
      ['Authorization', 'Bearer other'],
      ['X-Sidecar-Token', 'spoof'],
    ],
    'real-sidecar-secret',
  );
  assert.deepEqual(out, [
    ['Accept', 'application/json'],
    ['X-Sidecar-Token', 'real-sidecar-secret'],
  ]);
});

test('sidecars: /__agy/sidecars 过滤自研/Powertools 且不泄露 port 或 token', async () => {
  invalidateSidecarsCache();
  const mockPayload = {
    sidecars: [
      {
        sidecarId: 'agy-powertools/inspector',
        status: 'SIDECAR_STATUS_RUNNING',
        baseUrl: 'http://127.0.0.1:53116/?token=pt-secret',
        config: { hasWebUi: true, uiConfig: { displayName: 'Powertools', views: [{ path: '/', showInToolbar: true }] } },
      },
      {
        sidecarId: 'agy-powertools-mods-mobile-web/gateway',
        status: 'SIDECAR_STATUS_RUNNING',
        baseUrl: 'http://127.0.0.1:52787/?token=mw-secret',
        config: { hasWebUi: true, uiConfig: { displayName: 'Mobile Web', views: [{ path: '/', showInToolbar: true }] } },
      },
      {
        sidecarId: 'demo-plugin/inbox',
        status: 'SIDECAR_STATUS_RUNNING',
        baseUrl: 'http://localhost:55407/?token=inbox-secret',
        config: {
          hasWebUi: true,
          description: 'Demo UI panel',
          uiConfig: {
            displayName: 'Demo Inbox',
            views: [{ path: '/', title: 'Demo Inbox', entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE', showInToolbar: true }],
          },
        },
      },
      {
        sidecarId: 'demo-plugin/aux-only',
        status: 'SIDECAR_STATUS_RUNNING',
        baseUrl: 'http://127.0.0.1:55408/?token=aux-secret',
        config: {
          hasWebUi: true,
          uiConfig: { displayName: 'Aux Only', views: [{ path: '/', title: 'Aux Only', entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE' }] },
        },
      },
    ],
  };

  const ctx = {
    sshWeb: false,
    findUpstream: async () => 52750,
    localCsrf: () => 'test-hdr-val',
    openUpstreamRequest: async () => ({
      head: { status: 200 },
      readAll: async () => Buffer.from(JSON.stringify(mockPayload), 'utf8'),
    }),
  };

  const list = await listRunningSidecars(ctx, { force: true });
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'demo-plugin/inbox');
  assert.equal(list[0].showInSidebar, true);
  assert.equal(list[1].id, 'demo-plugin/aux-only');
  assert.equal(list[1].showInSidebar, false);

  const { stream, state } = makeMockStream();
  let respondedBody = null;
  const handled = await handleSidecarRoute(stream, {}, ctx, {
    cleanPath: '/__agy/sidecars',
    querySuffix: '',
    method: 'GET',
    headerEntries: [],
    readStreamBody: async () => Buffer.alloc(0),
    safeRespond: async (_s, headers, body) => {
      state.headers = headers;
      respondedBody = body;
    },
    writeWithBackpressure: async () => {},
    buildForwardResponseHeaders: () => ({}),
  });
  assert.equal(handled, true);
  assert.equal(state.headers[':status'], 200);
  const parsed = JSON.parse(respondedBody.toString('utf8'));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.items.length, 2);
  assert.equal('port' in parsed.items[0], false);
  assert.equal('token' in parsed.items[0], false);
  assert.equal(parsed.items[0].showInSidebar, true);
  assert.equal(parsed.items[1].showInSidebar, false);
});

test('sidecars: 本机模式 HTML 注入通用侧栏与标准 /api/badge 协议，SSH 模式不注入', () => {
  const localHtml = patchHtml('<html><head></head><body></body></html>', 0, false, { sshWeb: false });
  assert.ok(localHtml.includes('agy-gw-sidecar-nav'));
  assert.ok(localHtml.includes('/api/badge'));
  assert.ok(localHtml.includes('agy:open-conversation'));
  assert.ok(localHtml.includes('scheduleRenderNav'));

  const sshHtml = patchHtml('<html><head></head><body></body></html>', 0, false, { sshWeb: true });
  assert.equal(sshHtml.includes('agy-gw-sidecar-nav'), false);
});
