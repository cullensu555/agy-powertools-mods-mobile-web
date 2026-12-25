// 左侧栏快捷入口注入（可选）：
//
// 设计与合规约束：
//   1. 严格遵循 COMPANION_PLUGINS.md：所有注入根节点标记 data-agy-ext-root="mobile-web"，
//      全局样式与类名前缀 .ptmod-mw-*，零 innerHTML / eval，纯 DOM API 构建。
//   2. 精准挂载在左侧栏导航区 [data-testid="sidebar-navigation-items"] 内：
//      - 优先紧跟在 [data-agy-powertools-root="management"]（Powertools 入口）正下方；
//      - 未装 Powertools 时，紧跟在原生 a[href="/customizations"]（插件）或 a[href="/automations"] 正下方；
//      - 绝不使用宽泛的 nav 兜底，避免误挂到页面顶部标签栏。
//   3. 方案 A（极简原生风）：仅在网关开启时右侧亮小绿点并附带悬停端口详情，关闭时隐藏圆点；
//      像素级复用同级导航项的 paddingLeft / gap / height / fontSize / fontWeight / color。

import { CdpClient } from './gateway-cdp.mjs';

export function buildSidebarEntryScript({ enabled, panelUrl, running, tooltip = '', language = 'zh-CN' }) {
  const payload = JSON.stringify({
    enabled: Boolean(enabled),
    panelUrl: String(panelUrl || ''),
    running: Boolean(running),
    tooltip: String(tooltip || ''),
    label: language === 'en' ? 'Mobile Web' : '网页访问',
    title: language === 'en' ? 'Mobile & LAN Web Access' : '手机与局域网网页访问',
    closeLabel: language === 'en' ? 'Close' : '关闭',
  });
  return `(() => {
    const cfg = ${payload};
    globalThis.__ptmodMobileWebCfg = cfg;
    const ROOT_ID = 'ptmod-mobile-web-sidebar-entry';
    const MODAL_ID = 'ptmod-mobile-web-modal';
    const STYLE_ID = 'ptmod-mobile-web-style';
    const ENTRY_VER = '2';
    const SVG_NS = 'http://www.w3.org/2000/svg';

    const removeAll = () => {
      document.getElementById(ROOT_ID)?.remove();
      document.getElementById(MODAL_ID)?.remove();
    };

    if (!cfg.enabled || !cfg.panelUrl) {
      removeAll();
      return 'removed';
    }

    const resolveTarget = () => {
      const ptRoot = document.querySelector('[data-agy-powertools-root="management"]');
      if (ptRoot && ptRoot.parentElement) {
        return { parent: ptRoot.parentElement, after: ptRoot };
      }
      const navSel = '[data-testid="sidebar-navigation-items"]';
      const customLink = document.querySelector('a[href="/customizations"], a[href="/automations"]');
      const navContainer = customLink?.closest?.(navSel) || document.querySelector(navSel);
      if (customLink && navContainer) {
        let anchor = customLink;
        while (anchor.parentElement && anchor.parentElement !== navContainer) {
          anchor = anchor.parentElement;
        }
        if (anchor.parentElement === navContainer) {
          return { parent: navContainer, after: anchor };
        }
      }
      if (navContainer) {
        return { parent: navContainer, after: null };
      }
      return null;
    };

    const target = resolveTarget();
    if (!target) {
      document.getElementById(ROOT_ID)?.remove();
      return 'no-sidebar';
    }

    const styleCss = [
      '.ptmod-mw-side-wrap{display:block;width:100%}',
      '.ptmod-mw-side-btn{display:flex;align-items:center;gap:8px;width:100%;height:32px;padding:0 8px;border:0;border-radius:8px;background:transparent;color:var(--secondary-foreground,var(--foreground));font:inherit;font-size:13px;font-weight:var(--agy-fw-normal,400);cursor:pointer;text-align:left;box-sizing:border-box;transition:background-color 150ms ease}',
      '.ptmod-mw-side-btn:hover{background:var(--sidebar-muted,var(--secondary,rgba(127,127,127,0.12)))}',
      '.ptmod-mw-side-icon{width:16px;height:16px;flex:none;display:inline-flex;align-items:center;justify-content:center;color:currentColor;opacity:.85}',
      '.ptmod-mw-side-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ptmod-mw-side-dot{width:7px;height:7px;border-radius:50%;margin-left:auto;background:var(--success,#16a34a);flex:none}',
      '.ptmod-mw-side-dot[data-running="false"]{display:none}',
      '.ptmod-mw-backdrop{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;padding:16px}',
      '.ptmod-mw-dialog{width:min(560px,100%);height:min(700px,90vh);border-radius:14px;border:1px solid var(--border,rgba(127,127,127,0.25));background:var(--background,#fafafa);color:var(--foreground,#1f2328);box-shadow:0 18px 48px rgba(0,0,0,0.32);display:flex;flex-direction:column;overflow:hidden}',
      '.ptmod-mw-dialog-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--border,rgba(127,127,127,0.2));font-size:13px;font-weight:600}',
      '.ptmod-mw-dialog-close{appearance:none;border:0;border-radius:6px;padding:4px 9px;background:var(--secondary,rgba(127,127,127,0.14));color:var(--foreground);font:inherit;font-size:12px;cursor:pointer}',
      '.ptmod-mw-dialog-frame{width:100%;flex:1;border:0;background:transparent}',
    ].join('');
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      (document.head || document.documentElement)?.appendChild(styleEl);
    }
    if (styleEl.textContent !== styleCss) styleEl.textContent = styleCss;

    const createPhoneSvg = () => {
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '15');
      svg.setAttribute('height', '15');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.75');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', '6');
      rect.setAttribute('y', '2.5');
      rect.setAttribute('width', '12');
      rect.setAttribute('height', '19');
      rect.setAttribute('rx', '2.5');
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', '10.5');
      line.setAttribute('y1', '18');
      line.setAttribute('x2', '13.5');
      line.setAttribute('y2', '18');
      svg.appendChild(rect);
      svg.appendChild(line);
      return svg;
    };

    const syncNativeMetrics = (btn, iconWrap) => {
      const refLink =
        target.parent.querySelector('[data-agy-powertools-root="management"] a, [data-agy-powertools-root="management"] button') ||
        target.parent.querySelector('a[href="/customizations"], a[href="/automations"]');
      if (!refLink) return;
      const refRect = refLink.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      if (refRect.width <= 0 || btnRect.width <= 0) return;
      const cs = getComputedStyle(refLink);

      // 精确测量参照项的图标左边缘与文字左边缘，确保与 Powertools / 插件完全垂直成一条直线。
      const refIcon = refLink.querySelector('svg,[role="img"],i,span[class*="material"]');
      const iconRect = refIcon?.getBoundingClientRect();
      let labelLeft = NaN;
      const walker = document.createTreeWalker(refLink, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (refIcon?.contains(node) || !node.nodeValue?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const r = range.getBoundingClientRect();
        if (r.width > 0) { labelLeft = r.left; break; }
      }

      if (refRect.height >= 24 && refRect.height <= 48) btn.style.height = refRect.height + 'px';
      if (iconRect && iconRect.width >= 10 && iconRect.width <= 28) {
        const padLeft = Math.max(0, Math.round((iconRect.left - btnRect.left) * 10) / 10);
        btn.style.paddingLeft = padLeft + 'px';
        iconWrap.style.width = Math.round(iconRect.width) + 'px';
        if (Number.isFinite(labelLeft)) {
          const gap = Math.max(0, Math.round((labelLeft - iconRect.right) * 10) / 10);
          if (gap <= 28) btn.style.gap = gap + 'px';
        }
      } else if (cs.paddingLeft) {
        btn.style.paddingLeft = cs.paddingLeft;
      }
      if (cs.paddingRight) btn.style.paddingRight = cs.paddingRight;
      if (cs.fontSize) btn.style.fontSize = cs.fontSize;
      if (cs.fontWeight) btn.style.fontWeight = cs.fontWeight;
      if (cs.lineHeight) btn.style.lineHeight = cs.lineHeight;
      if (cs.color) btn.style.color = cs.color;
    };

    const openModal = () => {
      const liveCfg = globalThis.__ptmodMobileWebCfg || cfg;
      const existing = document.getElementById(MODAL_ID);
      if (existing) { existing.remove(); return; }
      const backdrop = document.createElement('div');
      backdrop.id = MODAL_ID;
      backdrop.setAttribute('data-agy-ext-root', 'mobile-web-modal');
      backdrop.className = 'ptmod-mw-backdrop';
      const closeModal = () => {
        document.removeEventListener('keydown', onKeyDown);
        backdrop.remove();
      };
      const onKeyDown = e => { if (e.key === 'Escape') closeModal(); };
      document.addEventListener('keydown', onKeyDown);
      backdrop.addEventListener('click', e => { if (e.target === backdrop) closeModal(); });

      const dialog = document.createElement('div');
      dialog.className = 'ptmod-mw-dialog';
      const head = document.createElement('div');
      head.className = 'ptmod-mw-dialog-head';
      const title = document.createElement('span');
      title.textContent = liveCfg.title;
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ptmod-mw-dialog-close';
      closeBtn.textContent = liveCfg.closeLabel;
      closeBtn.addEventListener('click', closeModal);
      head.appendChild(title);
      head.appendChild(closeBtn);

      const frame = document.createElement('iframe');
      frame.className = 'ptmod-mw-dialog-frame';
      frame.src = liveCfg.panelUrl;
      frame.title = liveCfg.title;

      dialog.appendChild(head);
      dialog.appendChild(frame);
      backdrop.appendChild(dialog);
      document.body.appendChild(backdrop);
    };

    let wrap = document.getElementById(ROOT_ID);
    const expectedNext = target.after ? target.after.nextSibling : null;
    if (wrap && (wrap.dataset.ptmodVer !== ENTRY_VER || wrap.parentElement !== target.parent || (target.after && wrap.previousSibling !== target.after))) {
      wrap.remove();
      wrap = null;
    }

    if (!wrap) {
      wrap = document.createElement('span');
      wrap.id = ROOT_ID;
      wrap.dataset.ptmodVer = ENTRY_VER;
      wrap.className = 'ptmod-mw-side-wrap';
      wrap.setAttribute('data-agy-ext-root', 'mobile-web');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ptmod-mw-side-btn';
      if (cfg.tooltip) btn.title = cfg.tooltip;

      const icon = document.createElement('span');
      icon.className = 'ptmod-mw-side-icon';
      icon.appendChild(createPhoneSvg());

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
      wrap.appendChild(btn);

      if (target.after) {
        target.parent.insertBefore(wrap, expectedNext);
      } else {
        target.parent.appendChild(wrap);
      }
      syncNativeMetrics(btn, icon);
      return 'mounted';
    }

    const btn = wrap.querySelector('.ptmod-mw-side-btn');
    const icon = wrap.querySelector('.ptmod-mw-side-icon');
    if (btn && icon) {
      if (cfg.tooltip) btn.title = cfg.tooltip;
      else btn.removeAttribute('title');
      syncNativeMetrics(btn, icon);
    }
    const labelEl = wrap.querySelector('.ptmod-mw-side-label');
    if (labelEl) labelEl.textContent = cfg.label;
    const dotEl = wrap.querySelector('.ptmod-mw-side-dot');
    if (dotEl) dotEl.setAttribute('data-running', String(cfg.running));
    const openFrame = document.querySelector('#' + MODAL_ID + ' iframe');
    if (openFrame && openFrame.src !== cfg.panelUrl) openFrame.src = cfg.panelUrl;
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
