import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import {
  SIDECAR_SHIM_FILENAME,
  buildSidecarShimJs,
  buildSidecarUpstreamHeaders,
  handleSidecarRoute,
  invalidateSidecarsCache,
  isSidebarSidecar,
  listRunningSidecars,
  matchSidecarByPath,
  parseLoopbackBaseUrl,
  parseSidecarPortRoute,
  rewriteSidecarHtml,
  stripTokensFromQuery,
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
  assert.equal(sshHtml.includes('__AGY_SIDECAR_IFRAME_PATCHED__'), false);
});

test('sidecars: parseSidecarPortRoute 与 stripTokensFromQuery 准确解析并剥离敏感凭据', () => {
  assert.deepEqual(parseSidecarPortRoute('/__agy/sidecars/p/59163'), { port: 59163, subPath: '/' });
  assert.deepEqual(parseSidecarPortRoute('/__agy/sidecars/p/59163/index.html'), { port: 59163, subPath: '/index.html' });
  assert.equal(parseSidecarPortRoute('/__agy/sidecars/p/0/'), null);
  assert.equal(parseSidecarPortRoute('/__agy/sidecars/p/70000/'), null);
  assert.equal(parseSidecarPortRoute('/__agy/sidecars/swarm/swarm_board/'), null);

  assert.equal(stripTokensFromQuery('?token=secret&conversationId=abc-1&t=gw'), '?conversationId=abc-1');
  assert.equal(stripTokensFromQuery('?token=only'), '');
  assert.equal(stripTokensFromQuery(''), '');
});

test('sidecars: /__agy/sidecars/p/<port>/* 仅重定向运行中的非排除 Sidecar，未知或排除端口返回 404', async () => {
  invalidateSidecarsCache();
  const mockPayload = {
    sidecars: [
      {
        sidecarId: 'agy-powertools-mods-mobile-web/gateway',
        status: 'SIDECAR_STATUS_RUNNING',
        baseUrl: 'http://127.0.0.1:52787/?token=mw-secret',
        config: { hasWebUi: true, uiConfig: { displayName: 'Mobile Web', views: [{ path: '/' }] } },
      },
      {
        sidecarId: 'swarm/swarm_board',
        status: 'SIDECAR_STATUS_RUNNING',
        baseUrl: 'http://localhost:59163/?token=swarm-secret',
        config: { hasWebUi: true, uiConfig: { displayName: 'Swarm', views: [{ path: '/' }] } },
      },
    ],
  };
  const ctx = {
    sshWeb: false,
    findUpstream: async () => 52750,
    localCsrf: () => 'csrf-val',
    openUpstreamRequest: async () => ({
      head: { status: 200 },
      readAll: async () => Buffer.from(JSON.stringify(mockPayload), 'utf8'),
    }),
  };

  const runRoute = async (cleanPath, querySuffix = '') => {
    const { stream, state } = makeMockStream();
    let body = null;
    await handleSidecarRoute(stream, {}, ctx, {
      cleanPath,
      querySuffix,
      method: 'GET',
      headerEntries: [],
      readStreamBody: async () => Buffer.alloc(0),
      safeRespond: async (_s, headers, b) => { state.headers = headers; body = b; },
      writeWithBackpressure: async () => {},
      buildForwardResponseHeaders: () => ({}),
    });
    return { headers: state.headers, body };
  };

  // 命中运行中的 swarm/swarm_board：302 且剥离 token/t，保留 conversationId
  const hit = await runRoute('/__agy/sidecars/p/59163/', '?token=leak&conversationId=conv-42&t=gw');
  assert.equal(hit.headers[':status'], 302);
  assert.equal(hit.headers.location, '/__agy/sidecars/swarm/swarm_board/?conversationId=conv-42');

  // 被排除的自研插件管理面板端口绝不放行
  const excluded = await runRoute('/__agy/sidecars/p/52787/', '?conversationId=conv-42');
  assert.equal(excluded.headers[':status'], 404);

  // 任意未知本机端口绝不放行（防 SSRF）
  const unknown = await runRoute('/__agy/sidecars/p/9999/');
  assert.equal(unknown.headers[':status'], 404);
});

test('sidecars: rewriteSidecarHtml 统一重写根相对静态资源、在 <head> 顶部注入 shim 且保持幂等', () => {
  const input = [
    '<!doctype html><html><head>',
    '<link rel="stylesheet" href="/styles.css">',
    "<link rel='stylesheet' href='/hive.css'>",
    '<link rel="stylesheet" href="//cdn.example.com/x.css">',
    '<script src="/preload.js"></script>',
    '<script src="/app.js"></script>',
    '<script src="/__agy/already.js"></script>',
    '</head><body><img src="/logo.png"><a href="https://example.com">ext</a></body></html>',
  ].join('\n');

  const out = rewriteSidecarHtml(input, 'swarm/swarm_board');
  const shimTag = `<script src="/__agy/sidecars/swarm/swarm_board/${SIDECAR_SHIM_FILENAME}"></script>`;
  assert.ok(out.includes(shimTag));
  assert.ok(out.indexOf(shimTag) < out.indexOf('/preload.js'), 'shim 必须在 preload.js 之前加载');
  assert.ok(out.includes('href="/__agy/sidecars/swarm/swarm_board/styles.css"'));
  assert.ok(out.includes("href='/__agy/sidecars/swarm/swarm_board/hive.css'"));
  assert.ok(out.includes('src="/__agy/sidecars/swarm/swarm_board/preload.js"'));
  assert.ok(out.includes('src="/__agy/sidecars/swarm/swarm_board/app.js"'));
  assert.ok(out.includes('src="/__agy/sidecars/swarm/swarm_board/logo.png"'));
  // 协议相对链接、/__agy/ 路径与外部链接保持不变
  assert.ok(out.includes('href="//cdn.example.com/x.css"'));
  assert.ok(out.includes('src="/__agy/already.js"'));
  assert.ok(out.includes('href="https://example.com"'));
  // 幂等校验
  assert.equal(rewriteSidecarHtml(out, 'swarm/swarm_board'), out);
});

test('sidecars: shim 脚本语法合法，且准确补齐 fetch / EventSource / XHR / DOM 根相对路径并剥离上游 Set-Cookie', async () => {
  invalidateSidecarsCache();
  const shimSource = buildSidecarShimJs('swarm/swarm_board');
  new vm.Script(shimSource, { filename: SIDECAR_SHIM_FILENAME });

  const fetched = [];
  const esUrls = [];
  const xhrUrls = [];
  const imgSrcs = [];
  const attrCalls = [];

  function FakeEventSource(url) { esUrls.push(url); }
  function FakeXHR() {}
  FakeXHR.prototype.open = function (_method, url) { xhrUrls.push(url); };
  function FakeElement(tagName) { this.tagName = tagName; }
  FakeElement.prototype.setAttribute = function (name, val) { attrCalls.push([this.tagName, name, val]); };
  function FakeImg() {}
  Object.defineProperty(FakeImg.prototype, 'src', {
    configurable: true,
    get() { return this._src || ''; },
    set(v) { this._src = v; imgSrcs.push(v); },
  });

  const sandbox = {
    URL,
    location: { origin: 'https://192.0.2.10:8898', href: 'https://192.0.2.10:8898/__agy/sidecars/swarm/swarm_board/' },
    fetch: url => { fetched.push(url); return Promise.resolve({ ok: true }); },
    EventSource: FakeEventSource,
    XMLHttpRequest: FakeXHR,
    Element: FakeElement,
    HTMLImageElement: FakeImg,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(shimSource, sandbox);

  sandbox.fetch('/api/swarm?id=1');
  sandbox.fetch('/__agy/sidecars/swarm/swarm_board/api/swarm?id=2');
  sandbox.fetch('https://192.0.2.10:8898/api/swarm/raw?id=3');
  sandbox.fetch('https://example.com/external');
  new sandbox.EventSource('/api/swarm/messages?conv=1');
  new sandbox.XMLHttpRequest().open('GET', '/narrator_bootstrap.js');
  const img = new sandbox.HTMLImageElement();
  img.src = '/api/frame?idx=7';
  const el = new sandbox.Element('IMG');
  el.setAttribute('src', '/api/frame?idx=8');

  assert.deepEqual(fetched, [
    '/__agy/sidecars/swarm/swarm_board/api/swarm?id=1',
    '/__agy/sidecars/swarm/swarm_board/api/swarm?id=2',
    'https://192.0.2.10:8898/__agy/sidecars/swarm/swarm_board/api/swarm/raw?id=3',
    'https://example.com/external',
  ]);
  assert.deepEqual(esUrls, ['/__agy/sidecars/swarm/swarm_board/api/swarm/messages?conv=1']);
  assert.deepEqual(xhrUrls, ['/__agy/sidecars/swarm/swarm_board/narrator_bootstrap.js']);
  assert.deepEqual(imgSrcs, ['/__agy/sidecars/swarm/swarm_board/api/frame?idx=7']);
  assert.deepEqual(attrCalls, [['IMG', 'src', '/__agy/sidecars/swarm/swarm_board/api/frame?idx=8']]);

  // 验证路由直接下发 shim 脚本，且转发 HTML 时剥离上游 Set-Cookie
  const mockPayload = {
    sidecars: [{
      sidecarId: 'swarm/swarm_board',
      status: 'SIDECAR_STATUS_RUNNING',
      baseUrl: 'http://localhost:59163/?token=swarm-secret',
      config: { hasWebUi: true, uiConfig: { displayName: 'Swarm', views: [{ path: '/' }] } },
    }],
  };
  const ctx = {
    sshWeb: false,
    findUpstream: async () => 52750,
    localCsrf: () => 'csrf-val',
    openUpstreamRequest: async ({ path }) => {
      if (path.includes('GetSidecars')) {
        return { head: { status: 200 }, readAll: async () => Buffer.from(JSON.stringify(mockPayload), 'utf8') };
      }
      return {
        head: { status: 200, isHtml: () => true },
        readAll: async () => Buffer.from('<html><head><link href="/styles.css"><script src="/app.js"></script></head><body></body></html>', 'utf8'),
        abort: () => {},
      };
    },
  };

  // 1) 请求 shim 脚本路由
  const s1 = makeMockStream();
  let b1 = null;
  await handleSidecarRoute(s1.stream, {}, ctx, {
    cleanPath: `/__agy/sidecars/swarm/swarm_board/${SIDECAR_SHIM_FILENAME}`,
    querySuffix: '',
    method: 'GET',
    headerEntries: [],
    readStreamBody: async () => Buffer.alloc(0),
    safeRespond: async (_s, headers, body) => { s1.state.headers = headers; b1 = body; },
    writeWithBackpressure: async () => {},
    buildForwardResponseHeaders: () => ({}),
  });
  assert.equal(s1.state.headers[':status'], 200);
  assert.match(s1.state.headers['content-type'], /javascript/);
  assert.ok(b1.toString('utf8').includes('__AGY_SIDECAR_SHIM__'));

  // 2) 请求 HTML 路由：剥离 Set-Cookie 且重写静态资源 + 注入 shim
  const s2 = makeMockStream();
  let b2 = null;
  await handleSidecarRoute(s2.stream, {}, ctx, {
    cleanPath: '/__agy/sidecars/swarm/swarm_board/',
    querySuffix: '?conversationId=conv-1',
    method: 'GET',
    headerEntries: [],
    readStreamBody: async () => Buffer.alloc(0),
    safeRespond: async (_s, headers, body) => { s2.state.headers = headers; b2 = body; },
    writeWithBackpressure: async () => {},
    buildForwardResponseHeaders: () => ({
      'content-type': 'text/html; charset=utf-8',
      'set-cookie': 'agy_sidecar_swarm_swarm_board=secret; Path=/; HttpOnly; SameSite=Lax',
    }),
  });
  assert.equal(s2.state.headers[':status'], 200);
  assert.equal('set-cookie' in s2.state.headers, false);
  const htmlOut = b2.toString('utf8');
  assert.ok(htmlOut.includes(`/__agy/sidecars/swarm/swarm_board/${SIDECAR_SHIM_FILENAME}`));
  assert.ok(htmlOut.includes('href="/__agy/sidecars/swarm/swarm_board/styles.css"'));
  assert.ok(htmlOut.includes('src="/__agy/sidecars/swarm/swarm_board/app.js"'));
});

test('sidecars: SIDECAR_NAV_JS 拦截带 ?token= 的本机 Sidecar iframe，不误伤普通 localhost 预览', () => {
  const html = patchHtml('<html><head></head><body></body></html>', 0, false, { sshWeb: false });
  assert.ok(html.includes('__AGY_SIDECAR_IFRAME_PATCHED__'));
  assert.ok(html.includes('/__agy/sidecars/p/'));

  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  const sidecarScript = scripts.find(s => s.includes('__AGY_SIDECAR_IFRAME_PATCHED__'));
  assert.ok(sidecarScript, '应包含 Sidecar iframe 拦截脚本');

  const assignedSrcs = [];
  const attrSrcs = [];
  function FakeIframe() {}
  Object.defineProperty(FakeIframe.prototype, 'src', {
    configurable: true,
    get() { return this._src || ''; },
    set(v) { this._src = v; assignedSrcs.push(v); },
  });
  function FakeElement(tagName) { this.tagName = tagName; }
  FakeElement.prototype.setAttribute = function (name, val) { attrSrcs.push([this.tagName, name, val]); };

  const sandbox = {
    URL,
    location: { href: 'https://192.0.2.10:8898/c/abc', pathname: '/c/abc' },
    HTMLIFrameElement: FakeIframe,
    Element: FakeElement,
    document: {
      documentElement: null,
      addEventListener: () => {},
      querySelectorAll: () => [],
      getElementById: () => null,
    },
    MutationObserver: function () { this.observe = () => {}; },
    addEventListener: () => {},
    fetch: () => Promise.resolve({ ok: false }),
    setInterval: () => 0,
    setTimeout: () => 0,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(sidecarScript, sandbox);

  const f1 = new sandbox.HTMLIFrameElement();
  f1.src = 'http://localhost:59163/?token=secret123&conversationId=conv-9';
  const f2 = new sandbox.HTMLIFrameElement();
  f2.src = 'http://127.0.0.1:59163/board?token=secret123&t=gw&theme=dark#top';
  // 普通 localhost 开发预览（无 ?token=）不应被拦截
  const f3 = new sandbox.HTMLIFrameElement();
  f3.src = 'http://localhost:3000/dashboard?tab=1';

  const el1 = new sandbox.Element('IFRAME');
  el1.setAttribute('src', 'http://localhost:59163/?token=secret123&conversationId=conv-10');
  const el2 = new sandbox.Element('IFRAME');
  el2.setAttribute('src', 'http://localhost:5173/');

  assert.deepEqual(assignedSrcs, [
    '/__agy/sidecars/p/59163/?conversationId=conv-9',
    '/__agy/sidecars/p/59163/board?theme=dark#top',
    'http://localhost:3000/dashboard?tab=1',
  ]);
  assert.deepEqual(attrSrcs, [
    ['IFRAME', 'src', '/__agy/sidecars/p/59163/?conversationId=conv-10'],
    ['IFRAME', 'src', 'http://localhost:5173/'],
  ]);
});
