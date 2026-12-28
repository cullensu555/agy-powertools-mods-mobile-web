<p align="center">
  <img src="assets/logo.svg" alt="Mobile Web Access Logo" width="76" height="76" />
</p>

<h1 align="center">agy-powertools-mods-mobile-web</h1>

<p align="center">
  <strong>Standalone Antigravity 2.0 Plugin for LAN Mobile &amp; Browser Access (Google Enterprise Supported · Local &amp; SSH)</strong><br />
  Works with Google Enterprise accounts unsupported by the official mobile app · Direct LAN HTTPS/HTTP2 · Syncs Agy Powertools UI · Full-Screen PWA
</p>

<p align="center">
  <a href="README.md">简体中文</a> | English
</p>

---

## Why Use This Plugin? (vs. Official Antigravity Mobile App)

The official Antigravity mobile app currently **does not support Google Enterprise accounts**, relies on cloud relay, and only provides the stock interface. This plugin runs a pure Node.js HTTPS/HTTP2 gateway directly in front of your local or SSH Antigravity session:

| Feature | Official Antigravity Mobile App | This Plugin (Mobile Web Access) |
| --- | --- | --- |
| **Google Enterprise Accounts** | ❌ Not supported | ✅ **Fully supported** (works with Personal, Workspace &amp; Enterprise sessions already signed in locally/over SSH) |
| **Network &amp; Data Privacy** | Cloud-relayed | ✅ **Direct LAN HTTPS/HTTP2** — traffic stays on your local network with low latency and zero third-party relay |
| **SSH Remote Dev Machines** | Limited to official remote support | ✅ **Built-in SSH tunnel forwarding** (dedicated port `8897` with instant multi-host switching in the panel) |
| **Powertools UI &amp; Preference Sync** | ❌ Stock UI only | ✅ **Read-only sync of Powertools enhancements** (context breakdown rings, usage dashboard &amp; heatmap, transcript search, i18n, auto-expanded thinking &amp; free thinking translation) |
| **Device &amp; App Store Friction** | Requires native app install / store availability | ✅ **Any browser on LAN** (iPhone / Android / iPad / desktop), installable as a full-screen PWA |
| **Coupling with Powertools** | — | ✅ **Works standalone**; zero mutation of official Powertools when installed side-by-side |

---

## Screenshots

### Mobile LAN &amp; SSH Web Access (Installable as a Full-Screen PWA)

<p align="center">
  <img src="docs/images/mobile-preview.png" alt="Mobile LAN and SSH web access screenshots: sidebar & projects, chat & inline stats, context breakdown, usage dashboard & heatmap" width="100%" />
</p>

Scan the QR code from any phone or browser on the same LAN to access local or SSH remote Antigravity sessions: switch projects, stream live conversations, fork responses, inspect context breakdown rings, usage heatmaps, and free thinking translation—or add to your home screen as a full-screen PWA.

---

### Desktop Control Panel (Native Sidecar Aux Pane + Optional Left Sidebar Button)

<table>
  <tr>
    <th width="38%">Left Sidebar Quick Entry</th>
    <th width="62%">Standalone Control Panel (Modal / Sidecar Aux Pane)</th>
  </tr>
  <tr>
    <td align="center" valign="middle">
      <img src="docs/images/sidebar-entry.png" alt="Left sidebar Mobile Web quick button right beneath Powertools with running status dot" width="100%" />
      <p>Mounts right beneath <strong>Powertools</strong> in the left sidebar (or beneath Plugins when running standalone). Shows a green dot only while active—hover to see active ports, click once to open the panel.</p>
    </td>
    <td align="center" valign="middle">
      <img src="docs/images/panel-preview.png" alt="Desktop Mobile Web Access Sidecar panel screenshot" width="100%" />
      <p>Available both in the one-click modal and Antigravity's native right-hand <strong>Aux Pane</strong> to toggle local (<code>8898</code>) &amp; SSH (<code>8897</code>) web access, switch SSH hosts, show QR codes, copy links, rotate tokens, and trust the local CA.</p>
    </td>
  </tr>
</table>

- **Native Sidecar Aux Pane**: Built on Antigravity's official `SIDECAR_UI_ENTRYPOINT_AUX_PANE` protocol—works without any debug port.
- **Optional Left Sidebar Quick Button**: Auto-mounts when the local debug port is enabled (marked with `data-agy-ext-root="mobile-web"` and pixel-aligned to native sidebar items); can be toggled off anytime in the panel.

---

## Standalone vs. With Official Agy Powertools

This is a **standalone Antigravity 2.0 plugin** that does not require Powertools to work, while adhering strictly to the [Agy Powertools Companion Plugin Guide](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md):

| Capability | Standalone (This Plugin Only) | With Official Agy Powertools (Read-Only Bridge) |
| --- | :---: | :---: |
| Google Enterprise / Workspace / Personal accounts | ✅ | ✅ |
| LAN HTTPS/HTTP2 access to local Antigravity | ✅ | ✅ |
| SSH remote web forwarding &amp; host switching | ✅ | ✅ |
| QR code, token auth, Cookie sessions &amp; local CA | ✅ | ✅ |
| Full-screen PWA &amp; 6+ multiplexed streaming connections | ✅ | ✅ |
| Mobile context rings, usage dashboard, heatmap &amp; search | — | ✅ (read-only bridge) |
| Mobile UI localization, compact layout, auto-expand &amp; free thinking translation | — | ✅ (read-only bridge) |
| Mutates official Powertools files or `settings.json` | Never | Never (auto-adapts on upstream updates, falls back gracefully) |

---

## Key Features

- **Full Google Enterprise Compatibility**: Proxies your active local or SSH Antigravity session directly, bypassing official mobile app account-tier restrictions so enterprise developers can monitor and steer tasks from their phones on the LAN.
- **Pure Node.js HTTPS/HTTP2 Gateway**: Zero external npm dependencies and no native binaries; proper HTTP/2 multiplexing and backpressure so long-lived subscriptions never starve interactive actions.
- **Local &amp; SSH Dual Modes**:
  - Local mode (default port `8898`): auto-discovers the local Antigravity upstream port, LAN IP, and `csrfToken`.
  - SSH mode (default port `8897`): forwards remote dev machines via SSH ControlMaster tunnels with instant host switching.
- **Powertools UI &amp; Preference Sync**: When official Agy Powertools is installed, read-only inherits your desktop language, compact layout, and thinking-block preferences, and brings Powertools' context rings, usage heatmap, subagent telemetry, and transcript search straight to your phone (mobile-side tweaks stay isolated in this plugin's own `plugin_data`).
- **Generic UI Sidecar Proxy &amp; Badge Protocol (v1.0.3+)**: Exposes running local UI sidecars over same-origin authenticated HTTPS at `/__agy/sidecars/<id>/` without leaking loopback ports or internal secrets, intercepts `sidecar://` links with responsive full-screen mobile sheets, back-gesture dismissal, and `agy:open-conversation` routing; UI sidecars declaring `show_in_toolbar: true` in `sidecar.json` appear automatically in the sidebar and can optionally serve `GET /api/badge` for live counter badges and status dots.
- **Token Auth &amp; Instant Rotation**: Visiting with `?t=<token>` sets an authenticated `agygate` cookie; rotating the token invalidates all existing links and sessions immediately.
- **Persistent Local Root CA**: Reuses a single local CA across restarts; one-click macOS trust setup plus `/__agy/ca.crt` download for iOS/Android.

---

## Installation &amp; Uninstallation

Requires **Node.js >= 22.13** (no `npm install` needed).

### Install

```bash
git clone https://github.com/cullensu555/agy-powertools-mods-mobile-web.git
cd agy-powertools-mods-mobile-web
node scripts/install.mjs
```

Restart Antigravity and open the **Mobile Web Access** sidecar panel (or click the left sidebar quick button) to enable LAN or SSH web access.

### First-Time Phone Setup

1. Toggle **Local LAN access** (or **SSH remote web access**) in the panel, click **QR code**, and scan with your phone.
2. To remove browser TLS warnings and enable full-screen PWA installation:
   - **iPhone / iPad (Safari)**: Download `/__agy/ca.crt` → install the profile in *Settings → General → VPN & Device Management* → enable full trust in *Settings → General → About → Certificate Trust Settings*.
   - **Android**: Download `/__agy/ca.crt` and install it as a CA certificate under *Settings → Security → Encryption & credentials → Install a certificate → CA certificate*.
   - **Install as PWA**: Once trusted, choose *Add to Home Screen* in your mobile browser.

### Uninstall

```bash
node scripts/uninstall.mjs
```

- Cleanly stops gateway processes registered by this plugin, unregisters it from `~/.gemini/config/config.json`, and removes `~/.gemini/config/plugins/agy-powertools-mods-mobile-web/`. Never touches `agy-powertools` or other plugins.
- Preserves `~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/` and `~/.agyhub/` by default; pass `--purge-data` to remove private plugin data as well.

---

## Testing

```bash
npm test
```

Runs 120+ unit and integration tests covering HTTP/2 multiplexing, UDS RPC isolation, CA generation/reuse, read-only Powertools bridging and fallback, side-by-side install/uninstall, and settings isolation.

---

## Security Scope &amp; Runtime Disclosure

1. **Zero mutation of Antigravity or Powertools**: Never patches `app.asar`, never modifies `~/.gemini/config/plugins/agy-powertools/`, and never writes to Powertools' `settings.json`.
2. **Local paths accessed**:
   - Read/write own data: `~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/` and `~/.agyhub/` (gateway config, persistent local CA, PID state).
   - Read-only (optional bridge when Powertools is installed): `~/.gemini/config/plugins/agy-powertools/`, non-secret settings/pricing metadata in `~/.gemini/antigravity/plugin_data/agy-powertools/`, and local transcripts under `~/.gemini/antigravity/`.
3. **Credential &amp; UI safety red lines**:
   - Never reads, exports, or accesses OAuth/Refresh Tokens or OS keyring entries belonging to Powertools or any other plugin.
   - Mobile thinking translation uses only the free engine; all mobile RPC endpoints are strictly allowlisted and read-only (except isolated display preferences), never exposing CDP, arbitrary file I/O, or shell execution, and `messageEdit` is locked to `false` on mobile web.
   - Sidecar UI binds strictly to `127.0.0.1` with constant-time `X-Sidecar-Token` checks and builds all UI exclusively via safe DOM APIs (zero `innerHTML` / `eval`).
4. **Network scope**:
   - LAN HTTPS/HTTP2 gateway listens only when explicitly enabled by the user and requires token/cookie authentication on every request.
   - Zero telemetry, zero silent remote code fetching or execution.

---

## License

[MIT](LICENSE)
