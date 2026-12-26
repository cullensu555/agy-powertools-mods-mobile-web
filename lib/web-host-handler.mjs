import { publicWebSettings } from './web-ui-settings.mjs';
import { validateWebSettingsPatch } from './web-settings-handler.mjs';
import { readWebSessionViewOptions } from './web-session-view.mjs';
import { readWebSubagentIds } from './web-subagent-stats.mjs';

// 只处理已认证网页的安全只读/显示设置与脱敏翻译请求，不启动监听器，不复用桌面危险操作分发器。
// proxy.status 返回静态只读状态，让未修改的原版 Powertools 前端静默跳过桌面代理探测。
const METHODS = new Set([
  'settings.get', 'settings.set', 'settings.reset',
  'state', 'turn.toolDetails', 'dashboard', 'quota.history', 'customCss.get',
  'mods.list', 'acpSources.list', 'beta.providersList', 'update.status',
  'sessions.search', 'subagents.stats', 'i18n.pack', 'proxy.status',
  'beta.translateThinking', 'beta.abortTranslate',
]);
const ENDPOINT = '/__agy/powertools/rpc';
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const THEME_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const SEARCH_FIELDS = new Set(['id', 'method', 'windowStartedAtMs', 'query', 'scope', 'conversationIds', 'excludeIds', 'maxResults']);
// 翻译 RPC 禁止前端覆盖模型、凭据、本机路径等服务端敏感配置；其余上游可能新增的无害元数据
// 会按白名单挑选机制静默忽略，避免每次上游对齐新增字段就把网页端翻译整包拒成 400。
const FORBIDDEN_TRANSLATE_FIELDS = new Set([
  'apiKey', 'baseUrl', 'provider', 'protocol', 'model', 'modelMeta', 'aiConfig',
  'appDataDir', 'dataDir', 'path', 'host', 'target', 'command',
  'token', 'cookie', 'secret', 'password', 'authorization', 'headers', 'env'
]);
const MAX_WEB_RPC_REQUEST_BYTES = 32768;
export const MAX_WEB_RPC_RESPONSE_BYTES = 16 * 1024 * 1024;

export function readWebSearchOptions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !SEARCH_FIELDS.has(key))) throw new Error('搜索参数无效');
  if (typeof value.query !== 'string' || !value.query.trim() || value.query.length > 256) throw new Error('搜索参数无效');
  if (Object.hasOwn(value, 'scope') && !['all', 'text', 'code'].includes(value.scope)) throw new Error('搜索范围无效');
  // 桌面搜索最多返回 100 条；网页原生组件请求 24 条，不能再固定截为 20 条。
  if (Object.hasOwn(value, 'maxResults') && (!Number.isInteger(value.maxResults) || value.maxResults < 1 || value.maxResults > 100)) throw new Error('搜索数量无效');
  const options = { query: value.query, scope: value.scope ?? 'all', maxResults: value.maxResults ?? 20 };
  for (const key of ['conversationIds', 'excludeIds']) {
    if (!Object.hasOwn(value, key)) continue;
    if (!Array.isArray(value[key]) || value[key].length > 100) throw new Error('搜索会话标识无效');
    for (const id of value[key]) {
      if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('搜索会话标识无效');
    }
    options[key] = [...value[key]];
  }
  return options;
}

export function validateWebHostRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Number.isSafeInteger(value.id) || value.id < 1 || !METHODS.has(value.method)) {
    throw new Error('请求方法或标识无效');
  }
  // 只复制已校验参数，不能将网页提供的路径、执行状态或账号身份透传给数据层。
  const request = { id: value.id, method: value.method };
  if (value.method === 'settings.set') {
    // 前端附带的窗口时间戳不参与存储，仅校验设置 patch，绝不转交桌面分发器。
    if (Object.keys(value).some(key => !['id', 'method', 'settings', 'windowStartedAtMs'].includes(key))) throw new Error('网页设置请求参数无效');
    request.settings = validateWebSettingsPatch(value.settings);
  }
  if (value.method === 'state') {
    if (typeof value.conversationId !== 'string' || !ID_RE.test(value.conversationId)) throw new Error('会话标识无效');
    request.conversationId = value.conversationId;
    Object.assign(request, readWebSessionViewOptions(value));
    if (Object.hasOwn(value, 'knownRev')) {
      if (!Number.isSafeInteger(value.knownRev) || value.knownRev < 1) throw new Error('状态版本号无效');
      request.knownRev = value.knownRev;
    }
  }
  if (value.method === 'turn.toolDetails') {
    if (typeof value.conversationId !== 'string' || !ID_RE.test(value.conversationId)) throw new Error('会话标识无效');
    if (!Number.isSafeInteger(value.stepIndexStart) || value.stepIndexStart < 0) throw new Error('轮次起始索引无效');
    request.conversationId = value.conversationId;
    request.stepIndexStart = value.stepIndexStart;
  }
  if (value.method === 'dashboard') {
    if (Object.hasOwn(value, 'force')) {
      if (typeof value.force !== 'boolean') throw new Error('刷新参数无效');
      request.force = value.force;
    }
    if (Object.hasOwn(value, 'compactRows')) {
      if (typeof value.compactRows !== 'boolean') throw new Error('压缩参数无效');
      request.compactRows = value.compactRows;
    }
    if (Object.hasOwn(value, 'knownDataVersion')) {
      if (!Number.isSafeInteger(value.knownDataVersion) || value.knownDataVersion < 1) throw new Error('数据版本号无效');
      request.knownDataVersion = value.knownDataVersion;
    }
    if (Object.hasOwn(value, 'accountKey')) {
      if (typeof value.accountKey !== 'string' || value.accountKey.length > 128 || /[\u0000-\u001f\u007f]/.test(value.accountKey)) {
        throw new Error('账号筛选参数无效');
      }
      request.accountKey = value.accountKey.trim();
    }
    if (Object.hasOwn(value, 'deviceFilter')) {
      if (typeof value.deviceFilter !== 'string' || value.deviceFilter.length > 128 || /[\u0000-\u001f\u007f]/.test(value.deviceFilter)) {
        throw new Error('设备筛选参数无效');
      }
      request.deviceFilter = value.deviceFilter.trim();
    }
  }
  if (value.method === 'customCss.get') {
    if (Object.hasOwn(value, 'themeId') && value.themeId !== '' && value.themeId !== undefined) {
      if (typeof value.themeId !== 'string' || !THEME_ID_RE.test(value.themeId)) throw new Error('主题标识无效');
      request.themeId = value.themeId;
    }
  }
  if (value.method === 'acpSources.list') {
    if (Object.hasOwn(value, 'force')) {
      if (typeof value.force !== 'boolean') throw new Error('刷新参数无效');
      request.force = value.force;
    }
  }
  if (value.method === 'subagents.stats') request.conversationIds = readWebSubagentIds(value);
  if (value.method === 'sessions.search') {
    Object.assign(request, readWebSearchOptions(value));
  }
  if (value.method === 'i18n.pack') {
    if (typeof value.language !== 'string' || !/^[a-z]{2}(?:-[A-Za-z]{2})?$/.test(value.language)) throw new Error('语言参数无效');
    request.language = value.language;
  }
  if (value.method === 'beta.translateThinking') {
    if (Object.keys(value).some(key => FORBIDDEN_TRANSLATE_FIELDS.has(key))) throw new Error('翻译请求参数无效');
    if (typeof value.text !== 'string' || value.text.length > 24000) throw new Error('翻译文本参数无效');
    request.text = value.text;
    if (Object.hasOwn(value, 'reqId')) {
      if (typeof value.reqId !== 'string' || value.reqId.length > 128) throw new Error('翻译请求标识无效');
      request.reqId = value.reqId;
    }
    if (Object.hasOwn(value, 'conversationId')) {
      if (typeof value.conversationId !== 'string' || (value.conversationId !== '' && !ID_RE.test(value.conversationId))) {
        throw new Error('翻译会话标识无效');
      }
      request.conversationId = value.conversationId;
    }
    if (Object.hasOwn(value, 'targetLang')) {
      if (typeof value.targetLang !== 'string' || value.targetLang.length > 32) throw new Error('目标语言无效');
      request.targetLang = value.targetLang;
    }
    if (Object.hasOwn(value, 'contextPrev')) {
      if (typeof value.contextPrev !== 'string' || value.contextPrev.length > 2000) throw new Error('上下文参数无效');
      request.contextPrev = value.contextPrev;
    }
    if (Object.hasOwn(value, 'stream')) {
      if (typeof value.stream !== 'boolean') throw new Error('流式参数无效');
      request.stream = value.stream;
    }
    if (Object.hasOwn(value, 'useCache')) {
      if (typeof value.useCache !== 'boolean') throw new Error('缓存参数无效');
      request.useCache = value.useCache;
    }
  }
  if (value.method === 'beta.abortTranslate') {
    if (Object.keys(value).some(key => FORBIDDEN_TRANSLATE_FIELDS.has(key))) throw new Error('取消翻译参数无效');
    if (Object.hasOwn(value, 'reqId')) {
      if (typeof value.reqId !== 'string' || value.reqId.length > 128) throw new Error('翻译请求标识无效');
      request.reqId = value.reqId;
    }
  }
  return request;
}

export function createWebHostHandler({ origin, authenticate, handlers }) {
  const expected = new URL(origin);
  if (expected.protocol !== 'https:' || expected.origin !== origin || typeof authenticate !== 'function') throw new Error('必须提供 HTTPS 来源和鉴权函数');
  const reply = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(value));
  };
  return async (req, res) => {
    if (req.url !== ENDPOINT) { reply(res, 404, { error: '接口不存在' }); return; }
    if (req.method !== 'POST') { reply(res, 405, { error: '请求方法不支持' }); return; }
    if (req.headers.origin !== origin || req.headers['x-agy-powertools'] !== 'web' || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      reply(res, 403, { error: '请求来源无效' }); return;
    }
    try {
      if (await authenticate(req) !== true) { reply(res, 401, { error: '需要认证' }); return; }
    } catch { reply(res, 401, { error: '认证失败' }); return; }
    let request;
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > MAX_WEB_RPC_REQUEST_BYTES) { reply(res, 413, { error: '请求过大' }); return; }
        chunks.push(bytes);
      }
      request = validateWebHostRequest(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch { reply(res, 400, { error: '请求参数无效' }); return; }
    const handler = Object.hasOwn(handlers || {}, request.method) ? handlers[request.method] : null;
    if (typeof handler !== 'function') { reply(res, 501, { error: '功能尚未接入' }); return; }
    try {
      const rawResult = await handler(request);
      const result = ['settings.get', 'settings.set', 'settings.reset'].includes(request.method) ? publicWebSettings(rawResult)
        : request.method === 'state' && rawResult && typeof rawResult === 'object' && Object.hasOwn(rawResult, 'settings')
          ? { ...rawResult, settings: publicWebSettings(rawResult.settings) } : rawResult;
      const body = JSON.stringify({ id: request.id, result });
      if (Buffer.byteLength(body) > MAX_WEB_RPC_RESPONSE_BYTES) { reply(res, 413, { error: '结果过大' }); return; }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    } catch { reply(res, 500, { error: '数据读取失败' }); }
  };
}
