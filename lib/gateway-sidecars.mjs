// 手机/网页端通用 UI Sidecar 同源反向代理（/__agy/sidecars 与 /__agy/sidecars/<id>/*）。
//
// 设计与安全约束：
//   1. 仅在网关已完成口令鉴权（tokenOk）之后调用，绝不匿名暴露本机 Sidecar。
//   2. 动态向本机 Antigravity language_server 查询 GetSidecars（3s 缓存 + 断线重试），
//      严格校验 baseUrl 必须是 http://127.0.0.1:<port> 或 http://localhost:<port>。
//   3. Sidecar 的内部端口与 X-Sidecar-Token 仅保存在网关内存中，绝不下发到浏览器；
//      反向代理转发请求时自动补全 X-Sidecar-Token 请求头，使前端 fetch / EventSource / 静态资源开箱即用。
//   4. 侧栏展示零硬编码：仅对在 sidecar.json 声明了 show_in_toolbar: true（或 SIDECAR_UI_ENTRYPOINT_SIDEBAR）
//      的 UI Sidecar 标记 showInSidebar: true。

import {
  openUpstreamRequest,
  stripGatewayTokenFromPath,
  stripGatewayTokenFromReferer,
} from './gateway-proxy.mjs';
import { findUpstream, localCsrf } from './gateway-upstream.mjs';

const SIDECAR_CACHE_TTL_MS = 3000;
const EXCLUDED_SIDECARS = new Set([
  'agy-powertools/inspector',
  'agy-powertools-mods-mobile-web/gateway',
]);

let cachedSidecars = null;
let cachedAtMs = 0;

export function parseLoopbackBaseUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:') return null;
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return null;
  const port = Number(parsed.port || 0);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const secret = String(parsed.searchParams.get('token') || '').trim();
  return { port, token: secret };
}

export function isSidebarSidecar(views = []) {
  return Array.isArray(views) && views.some(
    v => v?.showInToolbar === true || v?.entrypoint === 'SIDECAR_UI_ENTRYPOINT_SIDEBAR',
  );
}

export function invalidateSidecarsCache() {
  cachedSidecars = null;
  cachedAtMs = 0;
}

export async function listRunningSidecars(ctx, { force = false } = {}) {
  if (ctx.sshWeb) return [];
  const now = Date.now();
  if (!force && Array.isArray(cachedSidecars) && now - cachedAtMs < SIDECAR_CACHE_TTL_MS) {
    return cachedSidecars;
  }

  const discover = ctx.findUpstream || (f => findUpstream(f, ctx));
  const openReq = ctx.openUpstreamRequest || openUpstreamRequest;
  const upPort = await discover(false);
  if (!upPort) return [];
  const csrfHeaderVal = typeof ctx.localCsrf === 'function' ? ctx.localCsrf(upPort, ctx) : localCsrf(upPort, ctx);
  if (!csrfHeaderVal) return [];

  try {
    const conn = await openReq({
      port: upPort,
      method: 'POST',
      path: '/exa.language_server_pb.LanguageServerService/GetSidecars',
      headers: [
        ['Content-Type', 'application/json'],
        ['X-Codeium-Csrf-Token', csrfHeaderVal],
      ],
      body: Buffer.from('{}', 'utf8'),
      connectTimeoutMs: 3000,
    });
    const raw = await conn.readAll(2 * 1024 * 1024);
    if ((conn.head.status || 500) !== 200) return [];
    const data = JSON.parse(raw.toString('utf8'));
    const items = [];
    for (const sc of Array.isArray(data?.sidecars) ? data.sidecars : []) {
      const id = String(sc?.sidecarId || '').trim();
      if (!id || EXCLUDED_SIDECARS.has(id)) continue;
      if (sc?.status !== 'SIDECAR_STATUS_RUNNING') continue;
      const cfg = sc?.config || {};
      if (!cfg.hasWebUi) continue;
      const parsed = parseLoopbackBaseUrl(sc?.baseUrl);
      if (!parsed) continue;
      const uiConfig = cfg.uiConfig || {};
      const views = Array.isArray(uiConfig.views) ? uiConfig.views : [];
      const firstView = views[0] || {};
      const viewPath = typeof firstView.path === 'string' && firstView.path.startsWith('/') ? firstView.path : '/';
      const title = String(firstView.title || uiConfig.displayName || cfg.displayName || id).trim();
      const displayName = String(uiConfig.displayName || cfg.displayName || title).trim();
      items.push({
        id,
        title,
        displayName,
        description: String(cfg.description || '').trim(),
        viewPath,
        proxyUrl: `/__agy/sidecars/${id}${viewPath === '/' ? '/' : viewPath}`,
        showInSidebar: isSidebarSidecar(views),
        port: parsed.port,
        token: parsed.token,
      });
    }
    cachedSidecars = items;
    cachedAtMs = now;
    return items;
  } catch {
    return Array.isArray(cachedSidecars) ? cachedSidecars : [];
  }
}

export function matchSidecarByPath(cleanPath, items) {
  const prefix = '/__agy/sidecars/';
  if (!cleanPath.startsWith(prefix)) return null;
  const rest = cleanPath.slice(prefix.length);
  const sorted = [...items].sort((a, b) => b.id.length - a.id.length);
  for (const item of sorted) {
    if (rest === item.id) {
      return { item, needsSlashRedirect: true, targetPath: '/' };
    }
    if (rest.startsWith(`${item.id}/`)) {
      const sub = rest.slice(item.id.length);
      return { item, needsSlashRedirect: false, targetPath: sub || '/' };
    }
  }
  return null;
}

export function buildSidecarUpstreamHeaders(headerEntries, sidecarToken) {
  const filtered = [];
  for (const [k, v] of headerEntries) {
    const lk = String(k || '').toLowerCase();
    if (lk === 'cookie' || lk === 'x-sidecar-token' || lk === 'authorization') continue;
    if (lk === 'referer') {
      const cleaned = stripGatewayTokenFromReferer(String(v || ''));
      if (cleaned) filtered.push([k, cleaned]);
      continue;
    }
    filtered.push([k, v]);
  }
  if (sidecarToken) {
    filtered.push(['X-Sidecar-Token', sidecarToken]);
  }
  return filtered;
}

export async function handleSidecarRoute(
  stream,
  h2Headers,
  ctx,
  {
    cleanPath,
    querySuffix,
    method,
    headerEntries,
    readStreamBody,
    safeRespond,
    writeWithBackpressure,
    buildForwardResponseHeaders,
  },
) {
  // 1. 列出运行中的 UI Sidecar（绝不下发内部 port/token）
  if (cleanPath === '/__agy/sidecars') {
    if (method !== 'GET' && method !== 'HEAD') {
      await safeRespond(stream, { ':status': 405, allow: 'GET, HEAD' });
      return true;
    }
    const items = await listRunningSidecars(ctx);
    const publicItems = items.map(({ id, title, displayName, description, viewPath, proxyUrl, showInSidebar }) => ({
      id,
      title,
      displayName,
      description,
      viewPath,
      proxyUrl,
      showInSidebar: Boolean(showInSidebar),
    }));
    const payload = Buffer.from(JSON.stringify({ ok: true, items: publicItems }), 'utf8');
    await safeRespond(
      stream,
      {
        ':status': 200,
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(payload.length),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
      method === 'HEAD' ? null : payload,
    );
    return true;
  }

  if (!cleanPath.startsWith('/__agy/sidecars/')) {
    return false;
  }

  // 2. 查找对应运行中的 Sidecar
  let items = await listRunningSidecars(ctx);
  let matched = matchSidecarByPath(cleanPath, items);
  if (!matched) {
    items = await listRunningSidecars(ctx, { force: true });
    matched = matchSidecarByPath(cleanPath, items);
  }
  if (!matched) {
    const body = Buffer.from(JSON.stringify({ ok: false, error: 'Sidecar 未运行或不存在' }), 'utf8');
    await safeRespond(
      stream,
      {
        ':status': 404,
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(body.length),
        'cache-control': 'no-store',
      },
      method === 'HEAD' ? null : body,
    );
    return true;
  }

  if (matched.needsSlashRedirect) {
    await safeRespond(stream, {
      ':status': 302,
      location: `/__agy/sidecars/${matched.item.id}/${querySuffix}`,
      'cache-control': 'no-store',
    });
    return true;
  }

  // 3. 读取请求体
  let reqBody = Buffer.alloc(0);
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      reqBody = await readStreamBody(stream, { maxBytes: 4 * 1024 * 1024, timeoutMs: 20_000 });
    } catch {
      await safeRespond(stream, { ':status': 413 });
      return true;
    }
  }

  const abortCtrl = new AbortController();
  const onClientAbort = () => abortCtrl.abort();
  stream.once('close', onClientAbort);
  stream.once('aborted', onClientAbort);
  stream.once('error', onClientAbort);

  const openReq = ctx.openUpstreamRequest || openUpstreamRequest;
  const fullTargetPath = stripGatewayTokenFromPath(`${matched.targetPath}${querySuffix}`);

  const tryOpen = async entry => openReq({
    port: entry.port,
    method,
    path: fullTargetPath,
    headers: buildSidecarUpstreamHeaders(headerEntries, entry.token),
    body: reqBody,
    signal: abortCtrl.signal,
    connectTimeoutMs: 5000,
  });

  let conn = null;
  try {
    conn = await tryOpen(matched.item);
  } catch {
    if (abortCtrl.signal.aborted) return true;
    invalidateSidecarsCache();
    const refreshed = await listRunningSidecars(ctx, { force: true });
    const reMatched = matchSidecarByPath(cleanPath, refreshed);
    if (reMatched) {
      try {
        conn = await tryOpen(reMatched.item);
      } catch {
        conn = null;
      }
    }
  }

  if (abortCtrl.signal.aborted || stream.destroyed || stream.closed) {
    conn?.abort();
    return true;
  }

  if (!conn) {
    const body = Buffer.from(JSON.stringify({ ok: false, error: '无法连接到本机界面插件服务' }), 'utf8');
    await safeRespond(
      stream,
      {
        ':status': 502,
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(body.length),
        'cache-control': 'no-store',
      },
      method === 'HEAD' ? null : body,
    );
    return true;
  }

  const { head } = conn;
  if (typeof stream.setTimeout === 'function') stream.setTimeout(0);

  // 对 HTML 做轻量相对路径兜底（兼容引用 /preload.js 的 Sidecar）
  if (head.isHtml() && method === 'GET') {
    let raw;
    try {
      raw = await conn.readAll(5 * 1024 * 1024);
    } catch {
      conn.abort();
      return true;
    }
    if (abortCtrl.signal.aborted || stream.destroyed || stream.closed) return true;
    let html = raw.toString('utf8');
    if (html.includes('src="/preload.js"')) {
      html = html.replaceAll('src="/preload.js"', 'src="./preload.js"');
    }
    const out = Buffer.from(html, 'utf8');
    await safeRespond(
      stream,
      {
        ':status': head.status || 200,
        ...buildForwardResponseHeaders(head, true),
        'content-length': String(out.length),
      },
      out,
    );
    return true;
  }

  // 非 HTML（JSON / SSE / JS / CSS / 静态资源）：流式背压透传
  const respHeaders = {
    ':status': head.status || 200,
    ...buildForwardResponseHeaders(head, false),
  };
  try {
    stream.respond(respHeaders, { endStream: method === 'HEAD' });
  } catch {
    conn.abort();
    return true;
  }
  if (method === 'HEAD') {
    conn.abort();
    return true;
  }

  const killUpstream = () => conn.abort();
  stream.once('close', killUpstream);
  stream.once('aborted', killUpstream);
  stream.once('error', killUpstream);

  try {
    for await (const chunk of conn.stream) {
      if (stream.destroyed || stream.closed) {
        conn.abort();
        return true;
      }
      await writeWithBackpressure(stream, chunk);
    }
    if (!stream.destroyed && !stream.writableEnded) {
      stream.end();
    }
  } catch {
    conn.abort();
  } finally {
    stream.removeListener('close', killUpstream);
    stream.removeListener('aborted', killUpstream);
    stream.removeListener('error', killUpstream);
  }
  return true;
}
