<p align="center">
  <img src="assets/logo.svg" alt="Mobile Web Access Logo" width="76" height="76" />
</p>

<h1 align="center">agy-powertools-mods-mobile-web</h1>

<p align="center">
  <strong>Antigravity 2.0 局域网手机与网页访问插件（本机 + SSH）</strong><br />
  纯 Node.js HTTPS/HTTP2 网关 · 扫码直连 · 可装为全屏 PWA · 独立可用，搭配官方 Agy Powertools 自动只读增强
</p>

<p align="center">
  简体中文 | <a href="README_EN.md">English</a>
</p>

---

## 界面预览

### 手机端局域网与 SSH 网页访问（支持安装为全屏 PWA）

<p align="center">
  <img src="docs/images/mobile-preview.png" alt="手机端局域网与 SSH 网页访问界面预览：侧栏与项目列表、对话分支与底栏统计、上下文窗口拆解、用量概览与热力图" width="100%" />
</p>

同一局域网下手机扫码即可直连本机或 SSH 远端 Antigravity：支持侧栏切换项目、实时流式对话、回复分支、底栏 Token/费用统计、上下文窗口拆解、用量概览热力图与免费思考过程翻译；在 Safari / Chrome 中添加到主屏幕即可获得接近原生的全屏 PWA 体验。

---

### 桌面端独立控制面板（Sidecar Aux Pane + 可选左侧栏快捷入口）

<p align="center">
  <img src="docs/images/panel-preview.png" alt="桌面端 Mobile Web Access 独立控制面板预览" width="66%" />
</p>

- **右侧原生面板（Aux Pane）**：走 Antigravity 官方 Sidecar 协议，不依赖本地调试端口，随时一键开关本机访问（默认 `8898`）与 SSH 远端网页访问（默认 `8897`）、切换 SSH 主机、展示二维码、复制链接、重置口令与一键信任本机根证书。
- **左侧栏快捷入口（可选）**：当本地调试端口开启时，在左侧栏 Powertools 下方自动挂载一个带运行状态绿点的「网页访问」按钮（严格标记 `data-agy-ext-root="mobile-web"`），一点即开。

---

## 独立使用 vs 搭配官方 Agy Powertools

本插件是**标准 Antigravity 2.0 独立插件**，不强绑定 Powertools，同时完全遵守 [Agy Powertools 社区伴生插件规范](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md)：

| 能力 | 仅安装本插件（独立模式） | 同时安装官方原版 Agy Powertools（只读桥接模式） |
| --- | :---: | :---: |
| 局域网 HTTPS/HTTP2 访问本机 Antigravity | ✅ | ✅ |
| SSH 远端开发机网页转发与主机切换 | ✅ | ✅ |
| 二维码、口令鉴权、Cookie 登录、本地 CA 根证书 | ✅ | ✅ |
| 手机浏览器全屏 PWA 与 6+ 长连接流式不断流 | ✅ | ✅ |
| 手机端上下文拆解圆环、用量统计、热力图与全文搜索 | — | ✅（只读自动桥接） |
| 手机端界面汉化、紧凑排版与免费思考过程翻译 | — | ✅（只读自动桥接） |
| 修改官方 Powertools 本体或 `settings.json` | 绝不修改 | 绝不修改（官方升级后自动适配，异常自动降级） |

---

## 核心特性

- **纯 Node.js HTTPS/HTTP2 网关**：零外部 npm 依赖、零原生二进制，原生 HTTP/2 多路复用与流控，彻底避免 HTTP/1.1 六连接槽位占满导致的「能看不能操作」。
- **本机 + SSH 远端双通道**：
  - 本机模式（默认端口 `8898`）：自动发现本机 Antigravity 上游端口、局域网 IP 与 `csrfToken`。
  - SSH 模式（默认端口 `8897`）：通过 SSH ControlMaster 隧道转发远端开发机界面，面板内直接下拉切换主机。
- **口令鉴权 + 即时轮换**：首次带 `?t=<口令>` 访问自动签发 `agygate` Cookie；在面板点击「重新生成」后旧链接与旧登录立即失效。
- **持久本地根证书（CA）**：自动生成并长期复用本地根 CA，避免手机反复重装证书；支持 macOS 一键安装本机信任，手机直接通过 `https://<局域网IP>:<端口>/__agy/ca.crt` 下载安装。

---

## 安装与卸载

前置要求：**Node.js >= 22.13**（无需 `npm install`）。

### 安装

```bash
git clone https://github.com/cullensu555/agy-powertools-mods-mobile-web.git
cd agy-powertools-mods-mobile-web
node scripts/install.mjs
```

安装完成后重启 Antigravity，打开右侧插件面板 **Mobile Web Access**（或点击左侧栏「网页访问」）即可开启服务。

### 手机首次访问指引

1. 在电脑端面板中开启 **本机局域网访问**（或 **SSH 远端网页访问**），点击 **二维码** 用手机扫码打开。
2. 若希望浏览器不再提示自签名证书警告（以及将网页添加到主屏幕作为全屏 PWA 使用），可安装本地根证书：
   - **iPhone / iPad（Safari）**：点击面板中的「下载证书」或访问 `https://<IP>:<端口>/__agy/ca.crt` → 允许下载描述文件 → 打开系统「设置 → 通用 → VPN 与设备管理」安装描述文件 → 进入「设置 → 通用 → 关于本机 → 证书信任设置」开启完全信任。
   - **Android**：下载根证书后，在系统「设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书」中选择安装。
   - **安装为桌面 App（PWA）**：信任证书后，在手机浏览器菜单中选择「添加到主屏幕」，即可全屏启动。

### 卸载

```bash
node scripts/uninstall.mjs
```

- 自动安全停止仅由本插件登记的网关进程，从 `~/.gemini/config/config.json` 移除注册并删除 `~/.gemini/config/plugins/agy-powertools-mods-mobile-web/`，**不会影响 `agy-powertools` 或其他插件**。
- 默认保留 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/` 与 `~/.agyhub/`（根证书与口令）；如需一并清除插件私有数据，追加 `--purge-data`。

---

## 开发与测试

```bash
npm test
```

项目内置 120+ 项自动化单元测试（覆盖 HTTPS/HTTP2 多路复用、UDS 安全宿主、证书互斥与复用、只读 Powertools 桥接与降级、安装卸载共存与设置隔离）。

---

## 安全边界与运行时披露

本插件严格遵循社区伴生插件透明披露与安全红线：

1. **绝不修改客户端或 Powertools 本体**：不触碰 `app.asar` 或 Antigravity 安装目录，不写入 `~/.gemini/config/plugins/agy-powertools/` 或 Powertools 的 `settings.json`。
2. **本地读写路径范围**：
   - 本插件私有数据（读写）：`~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/`（独立设置、网页显示偏好、内部 UDS 配置 `web-host.json` 及运行时网页 bundle）。
   - 网关配置与本地根证书（读写）：`~/.agyhub/`（端口、口令、自签名本地 CA 与 PID 状态）。
   - 可选只读桥接（仅在安装官方 Powertools 且开启桥接时）：`~/.gemini/config/plugins/agy-powertools/`、`~/.gemini/antigravity/plugin_data/agy-powertools/`（仅非敏感偏好与价格缓存）及 `~/.gemini/antigravity/` 本地会话日志。
3. **凭据与权限红线**：
   - **绝不读取、导出或接触 OAuth / Refresh Token 或系统钥匙串（Keychain）中的任何 API 密钥**。
   - 手机端思考过程翻译仅走免费通道，不接触用户付费模型凭据；网页端所有 RPC 均经过严格白名单校验，不暴露 CDP、任意文件读写或命令执行接口，并默认锁定 `messageEdit: false` 避免无文件快照误回退。
   - Sidecar UI 仅监听 `127.0.0.1` 并强制 `X-Sidecar-Token` 常量时间校验；所有前端 DOM 均采用纯安全 DOM API 构建（零 `innerHTML` / `eval`）。
4. **网络范围**：
   - 局域网 HTTPS/HTTP2 网关仅在用户手动开启后监听本机局域网端口，所有请求强制口令或 Cookie 鉴权。
   - 零遥测，无任何静默远程代码拉取或自动执行。

---

## 开源协议

[MIT](LICENSE)
