# agy-powertools-mods-mobile-web

English | [简体中文](README.md)

A standalone **Antigravity 2.0 plugin for LAN mobile & browser access** (local & SSH) over HTTPS/HTTP2, built in full compliance with the [Agy Powertools Companion Plugin Guide](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md).

- **Works standalone**: No Agy Powertools installation required to access local and SSH Antigravity sessions from phones or browsers on the same LAN.
- **Optional read-only Powertools bridge**: When official `agy-powertools` is installed side-by-side, this plugin read-only bridges context rings, usage stats, transcript search, host UI localization, and free thinking translation into mobile web sessions—**without modifying any Powertools files**, automatically falling back to standalone web mode if upstream internals change.

---

## Features

- **Pure Node.js HTTPS/HTTP2 Gateway**: Zero external npm dependencies and no platform-specific binaries; handles Antigravity's long-lived streaming subscriptions with proper HTTP/2 multiplexing and flow control.
- **Local & SSH Remote Access**:
  - Local access (default port `8898`): auto-discovers the local Antigravity upstream port and LAN IP.
  - SSH remote access (default port `8897`): forwards remote Antigravity web sessions via SSH ControlMaster tunnels with host switching in the panel.
- **Token Auth & QR Code**: First visit with `?t=<token>` sets an authenticated `agygate` cookie; built-in QR code generation, one-click link copy, and token rotation.
- **Local Root CA Management**: Generates and reuses a persistent local root CA, supports macOS one-click local trust, and serves `/__agy/ca.crt` for iOS/Android onboarding.
- **Dual UI Entrypoints**:
  - **Native Sidecar Aux Pane**: Standard Antigravity `SIDECAR_UI_ENTRYPOINT_AUX_PANE` panel; requires no debug port.
  - **Optional Left Sidebar Quick Button**: When a local debug port is available, mounts a pure-DOM button marked with `data-agy-ext-root="mobile-web"` under the Powertools entry.

---

## Installation & Uninstallation

Requires **Node.js >= 22.13**.

### Install

```bash
git clone https://github.com/cullensu555/agy-powertools-mods-mobile-web.git
cd agy-powertools-mods-mobile-web
node scripts/install.mjs
```

Restart Antigravity to load the **Mobile Web Access** sidecar panel.

### Uninstall

```bash
node scripts/uninstall.mjs
```

- Stops gateway processes owned by this plugin, removes its registration from `~/.gemini/config/config.json`, and deletes `~/.gemini/config/plugins/agy-powertools-mods-mobile-web/`. Never touches `agy-powertools` or other plugins.
- Keeps `~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/` and `~/.agyhub/` by default; pass `--purge-data` to remove plugin data as well.

---

## Security Scope & Runtime Disclosure

1. **Zero mutation of Antigravity or Powertools**: Never patches `app.asar`, never modifies `~/.gemini/config/plugins/agy-powertools/`, and never writes to Powertools' `settings.json`.
2. **Local paths accessed**:
   - Read/write own data: `~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/` and `~/.agyhub/` (gateway config, local CA, PID state).
   - Read-only (optional bridge): `~/.gemini/config/plugins/agy-powertools/` and non-secret metadata in `~/.gemini/antigravity/plugin_data/agy-powertools/`.
   - Read-only transcripts (for bridged mobile stats/search): `~/.gemini/antigravity/`.
3. **Credential red lines**:
   - Never reads, exports, or touches OAuth/Refresh Tokens or OS keyring entries belonging to Powertools or any other plugin.
   - Mobile thinking translation uses only the free engine and never accesses paid provider API keys.
   - Mobile web RPC is strictly allowlisted to read-only telemetry/search and isolated display preferences; CDP, arbitrary filesystem access, and command execution are never exposed.
4. **Network scope**:
   - Sidecar UI binds strictly to `127.0.0.1` with constant-time `X-Sidecar-Token` verification.
   - LAN HTTPS/HTTP2 gateway listens only when explicitly enabled by the user and requires token/cookie authentication on every request.
   - Zero telemetry, zero silent remote code fetching or execution.

---

## License

[MIT](LICENSE)
