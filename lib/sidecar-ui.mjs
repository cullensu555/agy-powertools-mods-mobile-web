import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

function findPreloadJs(env) {
  const candidates = [
    env.ANTIGRAVITY_APP_DATA_DIR && join(env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
  ].filter(Boolean);
  for (const path of candidates) {
    if (existsSync(path)) {
      try { return readFileSync(path, 'utf8'); } catch {}
    }
  }
  return '';
}

function readJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); }
      catch { reject(new Error('请求格式无效')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}

/**
 * 渲染 Aux Pane 侧栏面板 HTML（严格零 innerHTML / eval，纯安全 DOM API 构建）。
 * 自动复用 Antigravity & Powertools 语义 CSS 变量，跟随浅色/深色主题。
 */
export function renderAuxPaneHtml({ version = '1.0.0', language = 'zh-CN' } = {}) {
  const lang = language === 'en' ? 'en' : 'zh-CN';
  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Mobile Web Access</title>
  <script src="/preload.js"></script>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 14px;
      background: var(--background, #fafafa);
      color: var(--foreground, #1f2328);
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .ptmod-mw-stack { display: flex; flex-direction: column; gap: 12px; width: 100%; }
    #app.ptmod-mw-stack { max-width: 560px; margin: 0 auto; }
    .ptmod-mw-card {
      border: 1px solid var(--border, rgba(127, 127, 127, 0.22));
      background: var(--card, rgba(127, 127, 127, 0.04));
      border-radius: 12px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .ptmod-mw-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .ptmod-mw-title-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .ptmod-mw-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted-foreground, #98a2b3); flex: none; }
    .ptmod-mw-dot[data-state="running"] { background: var(--success, #16a34a); }
    .ptmod-mw-dot[data-state="starting"] { background: var(--warning, #f59e0b); }
    .ptmod-mw-dot[data-state="error"] { background: var(--error, #dc2626); }
    .ptmod-mw-title { margin: 0; font-size: 14px; font-weight: 600; }
    .ptmod-mw-ver { font-size: 11px; color: var(--muted-foreground, #667085); }
    .ptmod-mw-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .ptmod-mw-col { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
    .ptmod-mw-label { font-size: 13px; font-weight: 500; }
    .ptmod-mw-desc { font-size: 11.5px; color: var(--muted-foreground, #667085); line-height: 1.45; }
    .ptmod-mw-sep { height: 1px; background: var(--border, rgba(127, 127, 127, 0.16)); }
    .ptmod-mw-switch {
      appearance: none;
      width: 36px;
      height: 20px;
      border-radius: 999px;
      background: var(--secondary, rgba(127, 127, 127, 0.28));
      position: relative;
      cursor: pointer;
      flex: none;
      transition: background-color 140ms ease;
    }
    .ptmod-mw-switch::after {
      content: "";
      position: absolute;
      top: 2px;
      left: 2px;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: #ffffff;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
      transition: transform 140ms ease;
    }
    .ptmod-mw-switch:checked { background: var(--primary, #2563eb); }
    .ptmod-mw-switch:checked::after { transform: translateX(16px); }
    .ptmod-mw-switch:disabled { opacity: 0.5; cursor: default; }
    .ptmod-mw-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .ptmod-mw-btn, a.ptmod-mw-btn {
      appearance: none;
      border: 1px solid var(--border, rgba(127, 127, 127, 0.22));
      border-radius: 8px;
      padding: 6px 11px;
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      text-decoration: none;
      background: var(--secondary, rgba(127, 127, 127, 0.12));
      color: var(--foreground, #1f2328);
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .ptmod-mw-btn.primary {
      background: var(--primary, #2563eb);
      color: #ffffff;
      border-color: transparent;
    }
    .ptmod-mw-btn:disabled { opacity: 0.55; cursor: default; }
    .ptmod-mw-select {
      border: 1px solid var(--border, rgba(127, 127, 127, 0.25));
      border-radius: 8px;
      padding: 5px 8px;
      font: inherit;
      font-size: 12px;
      background: var(--background, #ffffff);
      color: var(--foreground, #1f2328);
      min-width: 150px;
      max-width: 240px;
    }
    .ptmod-mw-link {
      font-size: 12px;
      color: var(--primary, #2563eb);
      overflow-wrap: anywhere;
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .ptmod-mw-qr {
      width: 176px;
      height: 176px;
      background: #ffffff;
      border-radius: 10px;
      padding: 4px;
      border: 1px solid var(--border, rgba(127, 127, 127, 0.2));
    }
    .ptmod-mw-notice {
      padding: 9px 11px;
      border-radius: 8px;
      font-size: 12px;
      line-height: 1.5;
      background: var(--secondary, rgba(127, 127, 127, 0.1));
      color: var(--foreground, #1f2328);
    }
    .ptmod-mw-notice[data-tone="warning"] {
      background: color-mix(in srgb, var(--warning, #f59e0b) 14%, transparent);
    }
    .ptmod-mw-notice[data-tone="error"] {
      background: color-mix(in srgb, var(--error, #dc2626) 14%, transparent);
      color: var(--error, #dc2626);
    }
    .ptmod-mw-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--secondary, rgba(127, 127, 127, 0.14));
      color: var(--muted-foreground, #667085);
    }
  </style>
</head>
<body>
  <div id="app" class="ptmod-mw-stack"></div>
  <script>
    (() => {
      const params = new URLSearchParams(location.search);
      const token = params.get('token') || '';
      const app = document.getElementById('app');
      const state = {
        data: null,
        target: '',
        busy: false,
        error: '',
        certInfo: '',
        copied: '',
        qr: {},
      };

      const el = (tag, props = {}, children = []) => {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(props || {})) {
          if (v === undefined || v === null || v === false) continue;
          if (k === 'className') node.className = v;
          else if (k === 'text') node.textContent = String(v);
          else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
          else if (k === 'checked' || k === 'disabled' || k === 'value') node[k] = v;
          else node.setAttribute(k, String(v));
        }
        for (const child of (Array.isArray(children) ? children : [children])) {
          if (child === undefined || child === null || child === false) continue;
          node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
        }
        return node;
      };

      const api = async (path, options = {}) => {
        const headers = { 'X-Sidecar-Token': token };
        if (options.body !== undefined) headers['Content-Type'] = 'application/json';
        const res = await fetch(path, {
          method: options.method || 'GET',
          headers,
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
        return json;
      };

      const isEn = () => state.data?.language === 'en';
      const t = (zh, en) => (isEn() ? en : zh);

      let loadInFlight = null;
      const load = async ({ force = false } = {}) => {
        if (loadInFlight) {
          if (!force) return loadInFlight;
          await loadInFlight.catch(() => {});
        }
        const task = (async () => {
          try {
            const next = await api('/api/status');
            state.data = next;
            if (!state.target && next?.gateway?.ssh_web?.target) {
              state.target = next.gateway.ssh_web.target;
            }
            render();
          } catch (err) {
            state.error = err.message || t('状态读取失败', 'Failed to load status');
            render();
          } finally {
            if (loadInFlight === task) loadInFlight = null;
          }
        })();
        loadInFlight = task;
        return task;
      };

      const runAction = async (fn) => {
        state.busy = true;
        state.error = '';
        state.certInfo = '';
        state.copied = '';
        render();
        try {
          const result = await fn();
          await load({ force: true });
          return result;
        } catch (err) {
          state.error = err.message || t('操作失败', 'Operation failed');
          render();
          return null;
        } finally {
          state.busy = false;
          render();
        }
      };

      const renderService = (kind, titleText) => {
        const gw = state.data?.gateway || {};
        const item = gw[kind] || {};
        const enabled = item.running === true || item.starting === true;
        const locked = state.busy || gw.available === false || gw.legacyActive === true;
        const hosts = Array.isArray(state.data?.hosts) ? state.data.hosts : [];
        const statusText = item.starting
          ? t('正在连接…', 'Connecting…')
          : item.running
            ? t('运行中', 'Running')
            : t('未开启', 'Disabled');

        const box = el('div', { className: 'ptmod-mw-stack', style: 'gap:8px' });
        const toggle = el('input', {
          type: 'checkbox',
          className: 'ptmod-mw-switch',
          checked: enabled,
          disabled: locked || (kind === 'ssh_web' && !enabled && !state.target),
          'aria-label': titleText,
          onChange: e => {
            const nextVal = e.target.checked;
            state.qr = {};
            void runAction(() => api('/api/gateway/toggle', {
              method: 'POST',
              body: { kind, enabled: nextVal, target: state.target },
            }));
          },
        });
        box.appendChild(el('div', { className: 'ptmod-mw-row' }, [
          el('div', { className: 'ptmod-mw-col' }, [
            el('div', { className: 'ptmod-mw-label', text: titleText }),
            el('div', { className: 'ptmod-mw-desc', text: statusText }),
          ]),
          toggle,
        ]));

        if (kind === 'ssh_web') {
          const allHosts = Array.from(new Set([state.target, ...hosts].filter(Boolean)));
          const select = el('select', {
            className: 'ptmod-mw-select',
            disabled: locked,
            onChange: e => { state.target = e.target.value; state.copied = ''; render(); },
          }, [
            el('option', { value: '', text: t('选择 SSH 主机', 'Choose SSH host') }),
            ...allHosts.map(h => el('option', { value: h, text: h })),
          ]);
          select.value = state.target || '';
          const row = el('div', { className: 'ptmod-mw-actions' }, [select]);
          if (enabled && state.target && state.target !== item.target) {
            row.appendChild(el('button', {
              type: 'button',
              className: 'ptmod-mw-btn',
              disabled: locked,
              text: t('切换主机', 'Switch host'),
              onClick: () => {
                if (!confirm(t('切换主机会短暂断开 SSH 网页，继续？', 'Switching hosts briefly disconnects SSH web access. Continue?'))) return;
                state.qr = {};
                void runAction(() => api('/api/gateway/toggle', {
                  method: 'POST',
                  body: { kind: 'ssh_web', enabled: true, target: state.target },
                }));
              },
            }));
          }
          box.appendChild(row);
        }

        if (item.error) {
          box.appendChild(el('div', { className: 'ptmod-mw-notice', 'data-tone': 'error', text: item.error }));
        }

        if (item.url) {
          box.appendChild(el('a', {
            className: 'ptmod-mw-link',
            href: item.url,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: item.url,
          }));
          box.appendChild(el('div', { className: 'ptmod-mw-actions' }, [
            el('button', {
              type: 'button',
              className: 'ptmod-mw-btn',
              disabled: state.busy,
              text: t('二维码', 'QR code'),
              onClick: () => void runAction(async () => {
                const res = await api('/api/gateway/qr', { method: 'POST', body: { kind } });
                state.qr[kind] = res;
              }),
            }),
            el('button', {
              type: 'button',
              className: 'ptmod-mw-btn',
              disabled: state.busy,
              text: state.copied === kind ? t('已复制', 'Copied') : t('复制链接', 'Copy link'),
              onClick: () => void runAction(async () => {
                await api('/api/gateway/copy', { method: 'POST', body: { kind } });
                state.copied = kind;
              }),
            }),
          ]));
          if (state.qr[kind]?.url === item.url && state.qr[kind]?.dataUrl) {
            box.appendChild(el('img', {
              className: 'ptmod-mw-qr',
              src: state.qr[kind].dataUrl,
              alt: t('手机访问二维码', 'Mobile access QR code'),
            }));
          }
        }
        return box;
      };

      const render = () => {
        app.replaceChildren();
        const data = state.data;
        if (!data) {
          app.appendChild(el('div', { className: 'ptmod-mw-card' }, [
            el('div', { className: 'ptmod-mw-desc', text: state.error || t('正在加载网关状态…', 'Loading gateway status…') }),
          ]));
          return;
        }

        const gw = data.gateway || {};
        const anyRunning = gw.web?.running || gw.ssh_web?.running;
        const anyStarting = gw.web?.starting || gw.ssh_web?.starting;
        const dotState = gw.available === false ? 'error' : anyRunning ? 'running' : anyStarting ? 'starting' : 'idle';

        // 卡片 1：局域网与 SSH 网页访问
        const mainCard = el('section', { className: 'ptmod-mw-card' });
        mainCard.appendChild(el('div', { className: 'ptmod-mw-header' }, [
          el('div', { className: 'ptmod-mw-title-wrap' }, [
            el('span', { className: 'ptmod-mw-dot', 'data-state': dotState }),
            el('h1', { className: 'ptmod-mw-title', text: t('手机与局域网网页访问', 'Mobile & LAN Web Access') }),
          ]),
          el('span', { className: 'ptmod-mw-ver', text: 'v' + (data.version || ${JSON.stringify(version)}) }),
        ]));

        if (gw.available === false) {
          mainCard.appendChild(el('div', { className: 'ptmod-mw-notice', 'data-tone': 'error', text: gw.error || t('网关不可用', 'Gateway unavailable') }));
        }
        if (gw.legacyActive) {
          mainCard.appendChild(el('div', {
            className: 'ptmod-mw-notice',
            'data-tone': 'warning',
            text: t('检测到旧版 AgyHub 正在提供服务，请先退出旧 App 再在此处管理。', 'Legacy AgyHub is currently serving these links. Quit the legacy app before changing settings here.'),
          }));
        }

        mainCard.appendChild(renderService('web', t('本机局域网访问', 'Local LAN access')));
        mainCard.appendChild(el('div', { className: 'ptmod-mw-sep' }));
        mainCard.appendChild(renderService('ssh_web', t('SSH 远端网页访问', 'SSH remote web access')));
        mainCard.appendChild(el('div', { className: 'ptmod-mw-sep' }));

        // 口令与证书
        mainCard.appendChild(el('div', { className: 'ptmod-mw-row' }, [
          el('div', { className: 'ptmod-mw-col' }, [
            el('div', { className: 'ptmod-mw-label', text: t('访问口令', 'Access token') }),
            el('div', { className: 'ptmod-mw-desc', text: t('重新生成后旧链接和登录立即失效。', 'Regenerating invalidates existing links and sessions.') }),
          ]),
          el('button', {
            type: 'button',
            className: 'ptmod-mw-btn',
            disabled: state.busy || !gw.available || gw.legacyActive,
            text: t('重新生成', 'Regenerate'),
            onClick: () => {
              if (!confirm(t('旧链接和登录将失效，确认更换口令？', 'Existing links and sessions will become invalid. Replace token?'))) return;
              state.qr = {};
              void runAction(() => api('/api/gateway/rotate-token', { method: 'POST' }));
            },
          }),
        ]));

        const certBaseUrl = gw.web?.url || gw.ssh_web?.url || '';
        const certDownloadHref = certBaseUrl ? new URL('/__agy/ca.crt', certBaseUrl).href : '';
        const rot = gw.caRotation || null;

        if (rot && gw.available !== false) {
          const rotChildren = [
            el('div', {
              style: 'font-weight:600',
              text: t(
                '根证书已安全更换：请在电脑和手机上移除旧证书，并信任新证书',
                'Root CA rotated: remove the old certificate and trust the new one on desktop & phone',
              ),
            }),
            el('div', {
              style: 'margin-top:4px',
              text: t(
                '检测到旧版根证书缺少 X.509 名称限制（Name Constraints），已自动重新生成 1 年期受限新根证书。',
                'Your previous root CA lacked X.509 Name Constraints and has been replaced with a 1-year scoped root CA.',
              ),
            }),
            rot.oldSha1 && el('div', {
              className: 'ptmod-mw-desc',
              style: 'margin-top:4px;word-break:break-all;color:inherit',
              text: t('旧证书 SHA-1（需移除）：', 'Old CA SHA-1 (remove): ') + rot.oldSha1,
            }),
            rot.newSha1 && el('div', {
              className: 'ptmod-mw-desc',
              style: 'margin-top:2px;word-break:break-all;color:inherit',
              text: t('新证书 SHA-1（需信任）：', 'New CA SHA-1 (trust): ') + rot.newSha1,
            }),
            rot.hasLegacyDir && el('div', {
              className: 'ptmod-mw-desc',
              style: 'margin-top:4px;color:inherit',
              text: t(
                '已跳过旧版 .agy-certs 目录中的无限制证书，建议确认后手动删除该目录中的旧私钥文件。',
                'Skipped legacy unrestricted CA in .agy-certs; please delete the legacy .agy-certs private key files manually.',
              ),
            }),
            el('div', {
              className: 'ptmod-mw-desc',
              style: 'margin-top:6px;color:inherit',
              text: t(
                '清理与重装步骤：macOS 在「钥匙串访问」核对旧 SHA-1 后删除旧 Antigravity Local CA；Windows 在 certmgr.msc 受信任根证书中删除旧条目；iPhone/iPad 在「设置 → 通用 → VPN 与设备管理」删除旧描述文件后重新下载安装并开启完全信任；Android 在「设置 → 安全 → 加密与凭据 → 受信任的凭据（用户）」移除旧证书后再安装新证书。',
                'Steps: macOS delete the old Antigravity Local CA matching the old SHA-1 in Keychain Access; Windows remove it in certmgr.msc (Trusted Root); iPhone/iPad remove the old profile in Settings → General → VPN & Device Management, then download & trust the new CA; Android remove it under Settings → Security → Encryption & credentials → Trusted credentials (User), then install the new CA.',
              ),
            }),
            state.certInfo && el('div', {
              className: 'ptmod-mw-desc',
              style: 'margin-top:6px;font-weight:500;color:inherit',
              text: state.certInfo,
            }),
            el('div', { className: 'ptmod-mw-actions', style: 'margin-top:8px' }, [
              !gw.caTrusted && el('button', {
                type: 'button',
                className: 'ptmod-mw-btn primary',
                disabled: state.busy,
                text: t('安装本机新证书', 'Install new local CA'),
                onClick: () => void runAction(() => api('/api/gateway/trust-cert', { method: 'POST' })),
              }),
              rot.oldSha1 && el('button', {
                type: 'button',
                className: 'ptmod-mw-btn',
                disabled: state.busy,
                text: t('移除本机旧证书', 'Remove old local CA'),
                onClick: () => void runAction(async () => {
                  const res = await api('/api/gateway/remove-old-cert', { method: 'POST' });
                  if (res?.removed) {
                    state.certInfo = t('已从本机信任库移除旧根证书，请继续清理手机端旧证书。', 'Old local CA removed from this machine. Please also remove it on your phone.');
                  } else if (res?.reason === 'not-installed' || res?.reason === 'no-old-cert') {
                    state.certInfo = t('本机信任库未检测到该旧证书（可能已移除），请确认手机端也已更换。', 'Old CA was not found in this machine trust store. Please confirm your phone is updated too.');
                  } else {
                    state.certInfo = t('未能完全自动移除本机旧证书（可能位于系统钥匙串或取消了授权），请按上方 SHA-1 手动删除。', 'Could not automatically remove the old local CA. Please delete it manually using the old SHA-1 above.');
                  }
                }),
              }),
              certDownloadHref && el('a', {
                className: 'ptmod-mw-btn',
                href: certDownloadHref,
                target: '_blank',
                rel: 'noopener noreferrer',
                text: t('下载新证书', 'Download new CA'),
              }),
              el('button', {
                type: 'button',
                className: 'ptmod-mw-btn',
                disabled: state.busy,
                text: t('我已处理', 'Dismiss'),
                onClick: () => void runAction(() => api('/api/gateway/dismiss-cert-notice', { method: 'POST' })),
              }),
            ]),
          ];
          mainCard.appendChild(el('div', { className: 'ptmod-mw-notice', 'data-tone': 'warning' }, rotChildren));
        } else if (gw.caHasNameConstraints === false && gw.available !== false) {
          mainCard.appendChild(el('div', { className: 'ptmod-mw-notice', 'data-tone': 'warning' }, [
            el('div', {
              style: 'font-weight:600',
              text: t(
                '检测到旧版根证书缺少名称限制（Name Constraints）',
                'Legacy root CA without Name Constraints detected',
              ),
            }),
            el('div', {
              style: 'margin-top:4px',
              text: t(
                '开启网页访问或点击下方按钮时将自动重新生成 1 年期受限新根证书；更换后请在电脑和手机上移除旧证书并信任新证书。',
                'Starting web access or clicking below will regenerate a 1-year scoped root CA. Afterward, remove the old CA and trust the new one on desktop & phone.',
              ),
            }),
            el('div', { className: 'ptmod-mw-actions', style: 'margin-top:8px' }, [
              el('button', {
                type: 'button',
                className: 'ptmod-mw-btn primary',
                disabled: state.busy,
                text: t('重新生成并安装新证书', 'Regenerate & install new CA'),
                onClick: () => void runAction(() => api('/api/gateway/trust-cert', { method: 'POST' })),
              }),
            ]),
          ]));
        } else if (!gw.caTrusted && gw.available !== false) {
          const certNotice = el('div', { className: 'ptmod-mw-notice', 'data-tone': 'warning' }, [
            el('div', { text: t('本机尚未信任本地根证书，点击下方按钮一键安装信任（需系统密码或指纹）。', 'This machine has not trusted the local root CA yet.') }),
            el('div', { className: 'ptmod-mw-actions', style: 'margin-top:8px' }, [
              el('button', {
                type: 'button',
                className: 'ptmod-mw-btn primary',
                disabled: state.busy,
                text: t('安装本机证书', 'Install local CA'),
                onClick: () => void runAction(() => api('/api/gateway/trust-cert', { method: 'POST' })),
              }),
              certDownloadHref && el('a', {
                className: 'ptmod-mw-btn',
                href: certDownloadHref,
                target: '_blank',
                rel: 'noopener noreferrer',
                text: t('下载根证书', 'Download CA'),
              }),
            ]),
          ]);
          mainCard.appendChild(certNotice);
        } else {
          const hint = el('div', { className: 'ptmod-mw-desc' }, [
            gw.caTrusted ? t('本机已信任根证书。', 'Local root CA trusted. ') : '',
            t('新手机首次访问：iPhone 下载证书 → 安装描述文件 → 启用证书信任；Android 在安全设置中安装 CA 证书。', 'New phone setup: iPhone download cert → install profile → trust CA; Android install CA cert in Security settings.'),
          ]);
          if (certDownloadHref) {
            hint.appendChild(document.createTextNode(' '));
            hint.appendChild(el('a', {
              className: 'ptmod-mw-link',
              href: certDownloadHref,
              target: '_blank',
              rel: 'noopener noreferrer',
              text: t('下载证书', 'Download CA'),
            }));
          }
          mainCard.appendChild(hint);
        }

        if (state.error) {
          mainCard.appendChild(el('div', { className: 'ptmod-mw-notice', 'data-tone': 'error', text: state.error }));
        }
        app.appendChild(mainCard);

        // 卡片 2：Powertools 只读增强桥接 & 插件偏好
        const settings = data.settings || {};
        const bridge = data.webRuntime?.bridge || {};
        const bridgeLabel = bridge.mode === 'bridged'
          ? t('已只读桥接 Powertools v' + bridge.version, 'Bridged with Powertools v' + bridge.version)
          : bridge.mode === 'disabled'
            ? t('已关闭（纯原生网页模式）', 'Disabled (standalone web mode)')
            : bridge.mode === 'degraded'
              ? t('已降级为原生模式（' + (bridge.reason || '结构不兼容') + '）', 'Degraded to standalone (' + (bridge.reason || 'incompatible') + ')')
              : t('未检测到 Powertools（独立运行中）', 'Powertools not installed (standalone)');

        const optCard = el('section', { className: 'ptmod-mw-card' });
        optCard.appendChild(el('div', { className: 'ptmod-mw-header' }, [
          el('div', { className: 'ptmod-mw-label', text: t('增强与外观', 'Bridge & Appearance') }),
          el('span', { className: 'ptmod-mw-badge', text: bridgeLabel }),
        ]));

        optCard.appendChild(el('div', { className: 'ptmod-mw-row' }, [
          el('div', { className: 'ptmod-mw-col' }, [
            el('div', { className: 'ptmod-mw-label', text: t('桥接 Powertools 网页增强', 'Bridge Powertools web UI') }),
            el('div', { className: 'ptmod-mw-desc', text: t('本机已装官方 Powertools 时，只读注入圆环、统计、搜索与汉化到手机网页（绝不修改 Powertools 文件）。', 'When Agy Powertools is installed, read-only bridges rings, stats, search, and i18n into mobile web.') }),
          ]),
          el('input', {
            type: 'checkbox',
            className: 'ptmod-mw-switch',
            checked: settings.powertoolsBridgeEnabled !== false,
            disabled: state.busy,
            onChange: e => void runAction(() => api('/api/settings', {
              method: 'POST',
              body: { powertoolsBridgeEnabled: e.target.checked },
            })),
          }),
        ]));

        optCard.appendChild(el('div', { className: 'ptmod-mw-row' }, [
          el('div', { className: 'ptmod-mw-col' }, [
            el('div', { className: 'ptmod-mw-label', text: t('左侧栏快捷入口', 'Left sidebar quick button') }),
            el('div', { className: 'ptmod-mw-desc', text: t('在左侧栏 Powertools 下方显示快捷按钮与运行状态绿点（需要本地调试端口）。', 'Shows a quick button with status dot under Powertools in the left sidebar (requires local debug port).') }),
          ]),
          el('input', {
            type: 'checkbox',
            className: 'ptmod-mw-switch',
            checked: settings.sidebarEntryEnabled !== false,
            disabled: state.busy,
            onChange: e => void runAction(() => api('/api/settings', {
              method: 'POST',
              body: { sidebarEntryEnabled: e.target.checked },
            })),
          }),
        ]));

        const langSelect = el('select', {
          className: 'ptmod-mw-select',
          disabled: state.busy,
          onChange: e => void runAction(() => api('/api/settings', {
            method: 'POST',
            body: { language: e.target.value },
          })),
        }, [
          el('option', { value: 'auto', text: t('跟随 Powertools', 'Follow Powertools') }),
          el('option', { value: 'zh-CN', text: '简体中文' }),
          el('option', { value: 'en', text: 'English' }),
        ]);
        langSelect.value = settings.language || 'auto';
        optCard.appendChild(el('div', { className: 'ptmod-mw-row' }, [
          el('div', { className: 'ptmod-mw-label', text: t('面板语言', 'Panel language') }),
          langSelect,
        ]));

        app.appendChild(optCard);
      };

      void load();
      setInterval(() => { if (!state.busy && !loadInFlight) void load(); }, 5000);
    })();
  </script>
</body>
</html>`;
}

export function startSidecarWebUi({
  port = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0),
  token = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '',
  version = '1.0.0',
  getStatus,
  onToggleGateway,
  onGatewayQr,
  onGatewayCopy,
  onRotateToken,
  onTrustCert,
  onRemoveOldCert,
  onDismissCertNotice,
  onUpdateSettings,
  env = process.env,
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return Promise.resolve(Object.assign(async () => {}, { origin: '', token: '' }));
  }
  if (port === 0 && !env.ANTIGRAVITY_SIDECAR_WEB_PORT) {
    // 非宿主拉起模式或未分配端口时，监听随机 127.0.0.1 端口依然可供左侧栏 iframe 复用。
  }
  const preloadJs = findPreloadJs(env);
  const cleanToken = typeof token === 'string' && token.trim() ? token.trim() : '';

  const authorized = (req, url) => {
    if (url.pathname === '/preload.js') return true;
    if (!cleanToken) return false;
    const rawHeader = req.headers['x-sidecar-token'];
    const provided = String((Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) || url.searchParams.get('token') || '');
    const providedBuf = Buffer.from(provided, 'utf8');
    const expectedBuf = Buffer.from(cleanToken, 'utf8');
    if (providedBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(providedBuf, expectedBuf);
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${server.address()?.port || port || 80}`);

    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(preloadJs);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const current = (await getStatus?.()) || {};
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderAuxPaneHtml({ version, language: current.language || 'zh-CN' }));
      return;
    }

    if (!authorized(req, url)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    try {
      if (req.method === 'GET' && url.pathname === '/api/status') {
        const current = (await getStatus?.()) || {};
        sendJson(res, 200, { version, ...current });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/toggle') {
        const body = await readJsonBody(req);
        const result = await onToggleGateway?.(body);
        if (result?.ok === false) { sendJson(res, 400, result); return; }
        sendJson(res, 200, result || { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/qr') {
        const body = await readJsonBody(req);
        const result = await onGatewayQr?.(body);
        if (result?.ok === false) { sendJson(res, 400, result); return; }
        sendJson(res, 200, result || { ok: false });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/copy') {
        const body = await readJsonBody(req);
        const result = await onGatewayCopy?.(body);
        sendJson(res, 200, result || { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/rotate-token') {
        const result = await onRotateToken?.();
        if (result?.ok === false) { sendJson(res, 400, result); return; }
        sendJson(res, 200, result || { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/trust-cert') {
        const result = await onTrustCert?.();
        if (result?.ok === false) { sendJson(res, 400, result); return; }
        sendJson(res, 200, result || { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/remove-old-cert') {
        const result = await onRemoveOldCert?.();
        if (result?.ok === false) { sendJson(res, 400, result); return; }
        sendJson(res, 200, result || { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/dismiss-cert-notice') {
        const result = await onDismissCertNotice?.();
        if (result?.ok === false) { sendJson(res, 400, result); return; }
        sendJson(res, 200, result || { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const saved = await onUpdateSettings?.(body);
        sendJson(res, 200, { ok: true, settings: saved });
        return;
      }
      sendJson(res, 404, { error: 'Not found' });
    } catch (error) {
      sendJson(res, 500, { error: error?.message || 'Internal error' });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const boundPort = server.address().port;
      const close = () => new Promise(done => server.close(() => done()));
      close.origin = `http://127.0.0.1:${boundPort}`;
      close.token = cleanToken;
      resolve(close);
    });
  });
}
