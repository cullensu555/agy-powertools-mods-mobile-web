// 左侧栏快捷入口注入（可选）：
//
// 设计与合规约束：
//   1. 严格遵循 COMPANION_PLUGINS.md：所有注入根节点标记 data-agy-ext-root="mobile-web"，
//      全局样式与类名前缀 .ptmod-mw-*，零 innerHTML / eval，纯 DOM API 构建。
//   2. 优先挂载在左侧栏 Powertools 入口正下方；若未安装 Powertools，则挂在左侧栏底部操作区。
//   3. 点击后打开原生风格居中弹窗，内嵌本插件的本地鉴权 Sidecar 面板（iframe），代码零重复。
//   4. 仅在存在本地调试端口且 sidebarEntryEnabled 为 true 时生效；否则静默跳过，绝不弹窗打扰。

import { CdpClient } from './gateway-cdp.mjs';

export function buildSidebarEntryScript({ enabled, panelUrl, running, language = 'zh-CN' }) {
  const payload = JSON.stringify({
    enabled: Boolean(enabled),
    panelUrl: String(panelUrl || ''),
    running: Boolean(running),
    label: language === 'en' ? 'Mobile Web' : '网页访问',
    title: language === 'en' ? 'Mobile & LAN Web Access' : '手机与局域网网页访问',
    closeLabel: language === 'en' ? 'Close' : '关闭',
  });
  return `(() => {
    const cfg = ${payload};
    const ROOT_ID = 'ptmod-mobile-web-sidebar-entry';
    const MODAL_ID = 'ptmod-mobile-web-modal';
    const STYLE_ID = 'ptmod-mobile-web-style';

    const removeAll = () => {
      document.getElementById(ROOT_ID)?.remove();
      document.getElementById(MODAL_ID)?.remove();
    };

    if (!cfg.enabled || !cfg.panelUrl) {
      removeAll();
      return 'removed';
    }

    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = [
        '.ptmod-mw-side-btn{display:flex;align-items:center;gap:8px;width:calc(100% - 16px);margin:2px 8px;padding:6px 10px;border:0;border-radius:8px;background:transparent;color:var(--foreground);font:inherit;font-size:13px;font-weight:var(--agy-fw-medium,500);cursor:pointer;text-align:left;transition:background-color 120ms ease}',
        '.ptmod-mw-side-btn:hover{background:var(--secondary,rgba(127,127,127,0.12))}',
        '.ptmod-mw-side-dot{width:7px;height:7px;border-radius:50%;margin-left:auto;background:var(--muted-foreground,#98a2b3);opacity:.45;flex:none}',
        '.ptmod-mw-side-dot[data-running="true"]{background:var(--success,#16a34a);opacity:1}',
        '.ptmod-mw-backdrop{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;padding:16px}',
        '.ptmod-mw-dialog{width:min(540px,100%);height:min(680px,90vh);border-radius:14px;border:1px solid var(--border,rgba(127,127,127,0.25));background:var(--background,#fafafa);color:var(--foreground,#1f2328);box-shadow:0 18px 48px rgba(0,0,0,0.32);display:flex;flex-direction:column;overflow:hidden}',
        '.ptmod-mw-dialog-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--border,rgba(127,127,127,0.2));font-size:13px;font-weight:600}',
        '.ptmod-mw-dialog-close{appearance:none;border:0;border-radius:6px;padding:4px 9px;background:var(--secondary,rgba(127,127,127,0.14));color:var(--foreground);font:inherit;font-size:12px;cursor:pointer}',
        '.ptmod-mw-dialog-frame{width:100%;flex:1;border:0;background:transparent}',
      ].join('');
      (document.head || document.documentElement)?.appendChild(style);
    }

    const openModal = () => {
      const existing = document.getElementById(MODAL_ID);
      if (existing) { existing.remove(); return; }
      const backdrop = document.createElement('div');
      backdrop.id = MODAL_ID;
      backdrop.setAttribute('data-agy-ext-root', 'mobile-web-modal');
      backdrop.className = 'ptmod-mw-backdrop';
      backdrop.addEventListener('click', e => { if (e.target === backdrop) backdrop.remove(); });

      const dialog = document.createElement('div');
      dialog.className = 'ptmod-mw-dialog';
      const head = document.createElement('div');
      head.className = 'ptmod-mw-dialog-head';
      const title = document.createElement('span');
      title.textContent = cfg.title;
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ptmod-mw-dialog-close';
      closeBtn.textContent = cfg.closeLabel;
      closeBtn.addEventListener('click', () => backdrop.remove());
      head.appendChild(title);
      head.appendChild(closeBtn);

      const frame = document.createElement('iframe');
      frame.className = 'ptmod-mw-dialog-frame';
      frame.src = cfg.panelUrl;
      frame.title = cfg.title;

      dialog.appendChild(head);
      dialog.appendChild(frame);
      backdrop.appendChild(dialog);
      document.body.appendChild(backdrop);
    };

    let btn = document.getElementById(ROOT_ID);
    if (!btn) {
      // 优先紧贴 Powertools 左侧栏入口下方；未装 Powertools 时回退到左侧栏底部容器。
      const ptEntry = document.querySelector('[data-testid="agy-nav-button"],[data-agy-powertools-root="nav"]');
      const sidebar = ptEntry?.parentElement || document.querySelector('aside,[data-testid="sidebar"],nav');
      if (!sidebar) return 'no-sidebar';

      btn = document.createElement('button');
      btn.id = ROOT_ID;
      btn.type = 'button';
      btn.setAttribute('data-agy-ext-root', 'mobile-web');
      btn.className = 'ptmod-mw-side-btn';

      const icon = document.createElement('span');
      icon.textContent = '📱';
      const label = document.createElement('span');
      label.className = 'ptmod-mw-side-label';
      label.textContent = cfg.label;
      const dot = document.createElement('span');
      dot.className = 'ptmod-mw-side-dot';
      dot.setAttribute('data-running', String(cfg.running));

      btn.appendChild(icon);
      btn.appendChild(label);
      btn.appendChild(dot);
      btn.addEventListener('click', openModal);

      if (ptEntry && ptEntry.parentElement) {
        ptEntry.insertAdjacentElement('afterend', btn);
      } else {
        sidebar.appendChild(btn);
      }
      return 'mounted';
    }

    const labelEl = btn.querySelector('.ptmod-mw-side-label');
    if (labelEl) labelEl.textContent = cfg.label;
    const dotEl = btn.querySelector('.ptmod-mw-side-dot');
    if (dotEl) dotEl.setAttribute('data-running', String(cfg.running));
    return 'updated';
  })();`;
}

/**
 * 定期将快捷入口同步到桌面 Antigravity 主窗口（若存在本地调试端口）。
 * 失败静默吞掉，绝不阻塞网关与 Aux Pane 主功能。
 */
export function createSidebarEntryController({ getState }) {
  let busy = false;
  return {
    async sync() {
      if (busy) return { ok: false, reason: 'busy' };
      busy = true;
      let client;
      try {
        client = await CdpClient.connect();
        const pages = await client.listPages();
        if (!pages.length) return { ok: false, reason: 'no-page' };
        const st = await getState();
        const expr = buildSidebarEntryScript(st);
        let applied = 0;
        for (const page of pages) {
          let sid;
          try {
            sid = await client.attach(page.id);
            await client.eval(sid, expr);
            applied++;
          } catch {
            // 单窗口失败不影响其他窗口。
          } finally {
            if (sid) await client.detach(sid);
          }
        }
        return { ok: true, count: applied };
      } catch {
        return { ok: false, reason: 'cdp-unavailable' };
      } finally {
        try { client?.close(); } catch {}
        busy = false;
      }
    },
  };
}
