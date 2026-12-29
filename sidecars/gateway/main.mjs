import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createGatewayController } from '../../lib/gateway-controller.mjs';
import { createGatewaySupervisor } from '../../lib/gateway-supervisor.mjs';
import { createGatewayWebRuntime } from '../../lib/gateway-web-runtime.mjs';
import { pluginPaths } from '../../lib/plugin-paths.mjs';
import { createPluginSettingsStore, createWebSettingsStore } from '../../lib/plugin-settings.mjs';
import { startSidecarWebUi } from '../../lib/sidecar-ui.mjs';
import { createSidebarEntryController } from '../../lib/sidebar-entry.mjs';

const PKG = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const VERSION = PKG.version || '1.0.0';

async function main() {
  const paths = pluginPaths();
  const pluginSettings = createPluginSettingsStore(paths.home);
  const webSettings = createWebSettingsStore({ home: paths.home });

  const gatewayCli = fileURLToPath(new URL('../../lib/gateway-cli.mjs', import.meta.url));
  const controller = createGatewayController({ binary: gatewayCli, home: paths.home });
  let supervisorMutedUntil = 0;
  const supervisor = createGatewaySupervisor({
    controller,
    isManaged: () => Date.now() >= supervisorMutedUntil,
  });

  const webRuntime = createGatewayWebRuntime({
    home: paths.home,
    dataDir: paths.dataDir,
    assetDir: paths.webAssetDir,
    appDataDir: paths.appDataDir,
    powertoolsDataDir: paths.powertoolsDataDir,
    settings: webSettings,
    pluginSettings,
    controller,
  });
  webRuntime.enable();

  let cachedHosts = [];
  const refreshHosts = async () => {
    try {
      const res = await controller({ method: 'gateway.hosts' });
      if (Array.isArray(res?.hosts)) cachedHosts = res.hosts;
    } catch {}
  };
  await refreshHosts();

  const sidecarPort = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0);
  const sidecarToken = (process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '').trim() || randomBytes(24).toString('hex');

  const getStatus = async () => {
    const gateway = await controller({ method: 'gateway.status' }).catch(err => ({
      ok: false,
      available: false,
      error: err?.message || '网关状态查询失败',
    }));
    return {
      version: VERSION,
      language: pluginSettings.resolveLanguage(),
      settings: pluginSettings.get(),
      gateway,
      hosts: cachedHosts,
      webRuntime: webRuntime.status(),
    };
  };

  const closeWebUi = await startSidecarWebUi({
    port: sidecarPort,
    token: sidecarToken,
    version: VERSION,
    getStatus,
    onToggleGateway: async body => {
      // 用户手动开关服务后 10 秒内守护不介入，避免与刚关闭的状态打架。
      supervisorMutedUntil = Date.now() + 10000;
      const res = await controller({
        method: 'gateway.setEnabled',
        kind: body?.kind,
        enabled: body?.enabled,
        target: body?.target,
      });
      void webRuntime.tick().catch(() => {});
      void sidebarEntry.sync().catch(() => {});
      return res;
    },
    onGatewayQr: body => controller({ method: 'gateway.qr', kind: body?.kind }),
    onGatewayCopy: body => controller({ method: 'gateway.copyLink', kind: body?.kind }),
    onRotateToken: async () => {
      const res = await controller({ method: 'gateway.rotateToken' });
      void webRuntime.tick().catch(() => {});
      return res;
    },
    onTrustCert: () => controller({ method: 'gateway.trustCert' }),
    onRemoveOldCert: () => controller({ method: 'gateway.removeOldCert' }),
    onDismissCertNotice: () => controller({ method: 'gateway.dismissCertNotice' }),
    onUpdateSettings: async body => {
      const saved = pluginSettings.set(body || {});
      void webRuntime.tick().catch(() => {});
      void sidebarEntry.sync().catch(() => {});
      return saved;
    },
  });

  const sidebarEntry = createSidebarEntryController({
    getState: async () => {
      const st = await controller({ method: 'gateway.status' }).catch(() => null);
      const lang = pluginSettings.resolveLanguage();
      const activeParts = [];
      if (st?.web?.running) activeParts.push(lang === 'en' ? `Local :${st.web.port}` : `本机 :${st.web.port}`);
      if (st?.ssh_web?.running) activeParts.push(`SSH :${st.ssh_web.port}`);
      const running = activeParts.length > 0;
      const tooltip = running
        ? (lang === 'en' ? `Mobile Web running (${activeParts.join(', ')})` : `网页访问已开启（${activeParts.join('、')}）`)
        : (lang === 'en' ? 'Mobile Web Access (disabled)' : '网页访问（未开启）');
      const panelUrl = closeWebUi.origin && closeWebUi.token
        ? `${closeWebUi.origin}/?token=${encodeURIComponent(closeWebUi.token)}&embed=1`
        : '';
      return {
        enabled: pluginSettings.get().sidebarEntryEnabled !== false,
        panelUrl,
        running,
        tooltip,
        language: lang,
      };
    },
  });

  // 启动后立即巡检一次
  void supervisor.tick().catch(() => {});
  void webRuntime.tick().catch(() => {});
  void sidebarEntry.sync().catch(() => {});

  const gatewayTimer = setInterval(() => { void supervisor.tick().catch(() => {}); }, 10000);
  const runtimeTimer = setInterval(() => { void webRuntime.tick().catch(() => {}); }, 8000);
  const sidebarTimer = setInterval(() => { void sidebarEntry.sync().catch(() => {}); }, 12000);
  const hostsTimer = setInterval(() => { void refreshHosts(); }, 60000);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(gatewayTimer);
    clearInterval(runtimeTimer);
    clearInterval(sidebarTimer);
    clearInterval(hostsTimer);
    supervisor.stop();
    await Promise.allSettled([
      webRuntime.stop(),
      closeWebUi(),
    ]);
    process.exit(0);
  };

  process.on('SIGTERM', () => { void shutdown(); });
  process.on('SIGINT', () => { void shutdown(); });
}

void main().catch(err => {
  console.error('[mobile-web-sidecar]', err?.message || err);
  process.exit(1);
});
