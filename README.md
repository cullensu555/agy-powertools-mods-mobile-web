# agy-powertools-mods-mobile-web

[English](README_EN.md) | 简体中文

独立可运行的 **Antigravity 2.0 局域网手机与网页访问插件**，同时遵循 [Agy Powertools 社区伴生插件规范](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md)。

- **可独立使用**：无需安装 Agy Powertools，即可通过 HTTPS/HTTP2 在同一局域网的手机或电脑浏览器中流畅访问本机 Antigravity 及 SSH 远端开发机。
- **可选只读增强**：若本机同时安装了官方原版 `agy-powertools`，自动以**只读方式**将 Powertools 的上下文圆环、会话统计、全文搜索、汉化与免费思考过程翻译桥接到手机网页端（**零修改官方 Powertools 文件**，官方升级后自动适配，异常时自动降级为原生网页模式）。

---

## 功能特性

- **纯 Node.js HTTPS/HTTP2 网关**：零外部 npm 依赖、零原生二进制分发负担；原生多路复用与流控，支持 Antigravity 前端 6+ 永不结束的流式订阅不断流。
- **本机 + SSH 远端双模式**：
  - 本机访问（默认端口 `8898`）：自动发现本机 Antigravity 上游端口与局域网 IP。
  - SSH 远端访问（默认端口 `8897`）：通过 SSH ControlMaster 隧道转发远端开发机界面，支持在面板中下拉切换主机。
- **口令鉴权 + 扫码即连**：首次带 `?t=<口令>` 访问自动签发 `agygate` Cookie；面板内置二维码生成、一键复制链接与口令重置。
- **本地根证书管理**：自动生成并持久化本地 CA（绝不随意更换），支持 macOS 一键安装信任及手机端 `https://<ip>:<port>/__agy/ca.crt` 证书下载。
- **双 UI 入口**：
  - **右侧原生插件面板（Aux Pane）**：走 Antigravity 官方 `sidecar.json` 协议，不依赖调试端口，永久可用。
  - **左侧栏快捷入口（可选）**：检测到本地调试端口时，在左侧栏 Powertools 下方挂载带状态绿点的快捷按钮（严格标记 `data-agy-ext-root="mobile-web"`，纯 DOM API 渲染）。

---

## 安装与卸载

需要 **Node.js >= 22.13**。

### 安装

```bash
git clone https://github.com/cullensu555/agy-powertools-mods-mobile-web.git
cd agy-powertools-mods-mobile-web
node scripts/install.mjs
```

安装完成后重启 Antigravity，即可在右侧插件面板（**Mobile Web Access**）或左侧栏快捷入口中开启局域网访问。

### 卸载

```bash
node scripts/uninstall.mjs
```

- 卸载会自动停止由本插件启动的网关进程，从 `~/.gemini/config/config.json` 移除注册并删除 `~/.gemini/config/plugins/agy-powertools-mods-mobile-web/`，**不会修改 `agy-powertools` 或其他插件**。
- 默认保留 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/` 与 `~/.agyhub/`（证书与口令）；如需一并清理插件私有数据可加 `--purge-data`。

---

## 安全边界与运行时披露

为满足透明审计与社区伴生插件安全红线，本插件严格遵守以下边界：

1. **绝不修改客户端或 Powertools 本体**：不触碰 `app.asar`、Antigravity 安装目录，也不写入 `~/.gemini/config/plugins/agy-powertools/` 或 Powertools 的 `settings.json`。
2. **读写目录范围**：
   - 读写本插件私有数据：`~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/`（独立设置、网页显示偏好、内部 UDS 配置 `web-host.json` 与临时生成的网页 bundle）。
   - 读写网关配置与证书：`~/.agyhub/`（端口、访问口令、自签名本地根 CA 证书与 PID 记录）。
   - 只读访问（仅当开启 Powertools 桥接且已安装时）：`~/.gemini/config/plugins/agy-powertools/` 与 `~/.gemini/antigravity/plugin_data/agy-powertools/`（仅读非敏感界面设置与价格缓存）。
   - 只读会话解析（仅用于手机端统计与全文搜索）：`~/.gemini/antigravity/` 本地会话日志。
3. **凭据与安全红线**：
   - **绝不读取、导出或接触任何 OAuth / Refresh Token 或 Powertools 系统钥匙串（Keychain）API 密钥**。
   - 手机端思考过程翻译仅走免费通道，不接触用户付费模型凭据。
   - 手机网页端所有 RPC 仅允许经过鉴权的白名单只读接口与显示偏好写入，不暴露 CDP、任意文件读写或命令执行能力。
4. **网络范围**：
   - Sidecar UI 仅监听 `127.0.0.1` 并强制 `X-Sidecar-Token` 常量时间比对鉴权。
   - 局域网 HTTPS/HTTP2 网关仅在用户手动开启后监听本机局域网端口（默认 `8898` / `8897`），所有请求强制口令或 Cookie 鉴权。
   - 插件无任何遥测、无静默远程代码拉取或自动执行。

---

## 开源协议

[MIT](LICENSE)
