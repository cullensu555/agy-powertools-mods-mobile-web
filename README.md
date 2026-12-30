<p align="center">
  <img src="assets/logo.svg" alt="Mobile Web Access Logo" width="76" height="76" />
</p>

<h1 align="center">agy-powertools-mods-mobile-web</h1>

<p align="center">
  <strong>Antigravity 2.0 局域网手机与网页访问插件（支持 Google Enterprise · 本机 + SSH）</strong><br />
  突破官方手机端不支持 Enterprise 账号的限制 · 纯局域网 HTTPS/HTTP2 直连 · 可同步 Agy Powertools 增强 UI · 全屏 PWA
</p>

<p align="center">
  简体中文 | <a href="README_EN.md">English</a>
</p>

---

## 为什么选择本插件？（对比官方手机端）

官方 Antigravity 手机端目前**不支持 Google Enterprise 企业账号**，且依赖云端中继与基础原生界面。本插件通过本地纯 Node.js HTTPS/HTTP2 网关直连你本机或 SSH 远端运行中的 Antigravity，提供以下核心优势：

| 对比维度 | 官方 Antigravity 手机端 | 本插件（Mobile Web Access） |
| --- | --- | --- |
| **Google Enterprise 企业账号** | ❌ 暂不支持 | ✅ **完整支持**（直接复用本机/远端已登录会话，个人/Workspace/Enterprise 均可用） |
| **网络与数据隐私** | 依赖云端中转 | ✅ **纯局域网点对点直连**，数据不出内网、零第三方中转、局域网低延迟 |
| **SSH 远端开发机访问** | 依赖远程支持 | ✅ **原生支持 SSH 隧道转发**（独立 `8897` 端口，面板内一键切换多台开发机） |
| **Powertools UI 增强同步** | ❌ 仅基础原生界面 | ✅ **只读自动同步 Powertools 增强能力**（上下文圆环、用量统计与热力图、全文搜索、汉化、思考块展开与免费思考翻译等） |
| **端侧设备与安装门槛** | 需下载 App（受商店地区/系统限制） | ✅ **全平台浏览器扫码即用**（iPhone / Android / iPad / 局域网电脑），支持装为全屏 PWA |
| **对官方 Powertools 的侵入性** | — | ✅ **可完全独立运行**；搭配官方 Powertools 时零修改本体，自动跟随上游升级 |

---

## 界面预览

### 手机端局域网与 SSH 网页访问（支持安装为全屏 PWA）

<p align="center">
  <img src="docs/images/mobile-preview.png" alt="手机端局域网与 SSH 网页访问界面预览：侧栏与项目列表、对话分支与底栏统计、上下文窗口拆解、用量概览与热力图" width="100%" />
</p>

同一局域网下手机扫码即可直连本机或 SSH 远端 Antigravity：支持侧栏切换项目、实时流式对话、回复分支、底栏 Token/费用统计、上下文窗口拆解、用量概览热力图与免费思考过程翻译；在 Safari / Chrome 中添加到主屏幕即可获得接近原生的全屏 PWA 体验。

---

### 桌面端独立控制面板（Sidecar Aux Pane + 可选左侧栏快捷入口）

<table>
  <tr>
    <th width="38%">左侧栏一键快捷入口</th>
    <th width="62%">独立控制面板（弹窗 / 右侧 Aux Pane）</th>
  </tr>
  <tr>
    <td align="center" valign="middle">
      <img src="docs/images/sidebar-entry.png" alt="左侧栏 Powertools 正下方的网页访问快捷入口与运行状态绿点" width="100%" />
      <p>安装后自动出现在左侧栏 <strong>Powertools</strong> 正下方（未装 Powertools 时挂在「插件」下方），开启网关时右侧亮绿点，悬停可查看已开启端口，点击一次直接弹出控制面板。</p>
    </td>
    <td align="center" valign="middle">
      <img src="docs/images/panel-preview.png" alt="桌面端 Mobile Web Access 独立控制面板预览" width="100%" />
      <p>支持在弹窗或 Antigravity 原生右侧 <strong>Aux Pane</strong> 面板中一键开关本机（<code>8898</code>）与 SSH（<code>8897</code>）网页访问、切换 SSH 主机、展示二维码、复制链接、重置口令与信任本地根证书。</p>
    </td>
  </tr>
</table>

- **右侧原生面板（Aux Pane）**：走 Antigravity 官方 Sidecar 协议，不依赖本地调试端口，随时可用。
- **左侧栏快捷入口（可选）**：当本地调试端口开启时自动挂载（严格标记 `data-agy-ext-root="mobile-web"`，像素级对齐原生导航样式），也可在面板中随时关闭。

---

## 独立使用 vs 搭配官方 Agy Powertools

本插件是**标准 Antigravity 2.0 独立插件**，不强绑定 Powertools，同时完全遵守 [Agy Powertools 社区伴生插件规范](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md)：

| 能力 | 仅安装本插件（独立模式） | 同时安装官方原版 Agy Powertools（只读桥接模式） |
| --- | :---: | :---: |
| Google Enterprise / Workspace / 个人账号全部可用 | ✅ | ✅ |
| 局域网 HTTPS/HTTP2 访问本机 Antigravity | ✅ | ✅ |
| SSH 远端开发机网页转发与主机切换 | ✅ | ✅ |
| 二维码、口令鉴权、Cookie 登录、本地 CA 根证书 | ✅ | ✅ |
| 手机浏览器全屏 PWA 与 6+ 长连接流式不断流 | ✅ | ✅ |
| 手机端上下文拆解圆环、用量统计、热力图与全文搜索 | — | ✅（只读自动桥接） |
| 手机端界面汉化、紧凑排版、思考块展开与免费思考翻译 | — | ✅（只读自动桥接） |
| 修改官方 Powertools 本体或 `settings.json` | 绝不修改 | 绝不修改（官方升级后自动适配，异常自动降级） |

---

## 核心特性

- **完整兼容 Google Enterprise 账号**：直接代理本地客户端和已认证的 SSH 远端会话，不受官方手机端账号类型限制，企业内网开发环境也能用手机随时看进度、发指令。
- **纯 Node.js HTTPS/HTTP2 网关**：零外部 npm 依赖、零原生二进制，原生 HTTP/2 多路复用与流控，彻底避免 HTTP/1.1 六连接槽位占满导致的「能看不能操作」。
- **本机 + SSH 远端双通道**：
  - 本机模式（默认端口 `8898`）：自动发现本机 Antigravity 上游端口、局域网 IP 与 `csrfToken`。
  - SSH 模式（默认端口 `8897`）：通过 SSH ControlMaster 隧道转发远端开发机界面，面板内直接下拉切换主机。
- **Powertools 桌面 UI 偏好与增强同步**：检测到本机已安装官方 Powertools 时，自动只读继承桌面语言、紧凑排版、思考块默认展开等习惯，并把上下文窗口圆环、用量概览热力图、子智能体统计、全文搜索等能力一并带到手机端（网页端单独调整的样式偏好保存在本插件私有目录，绝不反向污染 Powertools 配置）。
- **口令鉴权 + 即时轮换**：首次带 `?t=<口令>` 访问自动签发 `HttpOnly; Secure; SameSite=Lax` 的 `agygate` Cookie，所有口令校验均采用固定耗时比对；在面板点击「重新生成」后旧链接与旧登录立即失效。
- **通用 UI Sidecar 插件同源代理与角标协议（v1.0.3+）**：在已鉴权的同端口路径 `/__agy/sidecars/<id>/` 下为本机运行中的界面插件提供 HTTPS 反向代理（绝不暴露内部端口与秘钥），自动拦截 `sidecar://` 链接并支持移动端全屏抽屉、侧滑返回与 `agy:open-conversation` 会话跳转；在 `sidecar.json` 声明 `show_in_toolbar: true` 的界面插件会自动出现在左侧栏，并可选通过标准 `GET /api/badge` 接口同步未读红圈数字与在线状态。
- **受限本地根证书（CA）与旧证书自动轮换**：新生成的本地根 CA 有效期缩短为 **1 年**，并附带 `critical` X.509 **Name Constraints**（`pathlen:0`，仅允许签发 `localhost`、`.local` 及私网/回环局域网 IP，无法冒充任何公网域名或公网 IP）；复用已有 CA 或旧版 `.agy-certs` 前会自动校验是否带有合规名称限制，若缺少则自动重新生成新根证书，并在面板与 CLI 中明确提示移除旧证书、信任新证书。支持 macOS 一键安装本机信任，手机直接通过 `https://<局域网IP>:<端口>/__agy/ca.crt` 下载安装。

---

## 安装与卸载

前置要求：**Node.js >= 22.13**（无需 `npm install`）。

### 安装

```bash
git clone https://github.com/cullensu555/agy-powertools-mods-mobile-web.git
cd agy-powertools-mods-mobile-web
node scripts/install.mjs
```

安装完成后重启 Antigravity。**安装后网关默认关闭**，不会自动监听 `0.0.0.0`；请打开右侧插件面板 **Mobile Web Access**（或点击左侧栏「网页访问」）手动开启服务。

### 手机首次访问指引

> **⚠️ 安全提示**：访问链接中的 `?t=<口令>` 与二维码等同于当前 Antigravity 会话的完整操作权限——**任何拿到访问链接的人都可以直接操作你的 Antigravity，包括发送指令让智能体读写工作区文件与执行命令**。请仅在可信局域网内使用，切勿将链接或二维码泄露给他人；如怀疑泄露，请立即在面板点击「重新生成」口令，旧链接与旧登录将即刻失效。

1. 在电脑端面板中手动开启 **本机局域网访问**（或 **SSH 远端网页访问**），点击 **二维码** 用手机扫码打开。
2. 若希望浏览器不再提示自签名证书警告（以及将网页添加到主屏幕作为全屏 PWA 使用），可安装本地根证书：
   - **iPhone / iPad（Safari）**：点击面板中的「下载证书」或访问 `https://<IP>:<端口>/__agy/ca.crt` → 允许下载描述文件 → 打开系统「设置 → 通用 → VPN 与设备管理」安装描述文件 → 进入「设置 → 通用 → 关于本机 → 证书信任设置」开启完全信任。
   - **Android**：下载根证书后，在系统「设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书」中选择安装。
   - **安装为桌面 App（PWA）**：信任证书后，在手机浏览器菜单中选择「添加到主屏幕」，即可全屏启动。

### 从旧版本升级（根证书轮换提醒）

- 若你此前安装过旧版（`v1.0.3` 及更早版本或旧版 `.agy-certs` 生成的 10 年期无名称限制 `Antigravity Local CA`），升级后插件在复用前会自动检测该证书是否带有 `critical` Name Constraints；缺少时会自动重新生成 1 年期受限新根证书并重签服务器证书。
- 请按面板提示核对旧/新证书的 **SHA-1 指纹**，在电脑（可点面板「移除本机旧证书」或手动在钥匙串/`certmgr.msc` 删除）和手机（iOS 描述文件 / Android 受信任凭据）上**移除旧证书**，再重新安装并信任新证书。

### 卸载

```bash
node scripts/uninstall.mjs
```

- **先禁拉起再安全停网关**：卸载时先移除 `~/.gemini/config/config.json` 中的插件注册并将 `~/.agyhub/config.json` 的监听开关置为关闭（防止运行中的守护再次拉起），再停止仅由本插件登记的后台网关进程并删除 `~/.gemini/config/plugins/agy-powertools-mods-mobile-web/`，**不会影响 `agy-powertools` 或其他插件**。
- **自动清理本机系统根证书（含历史轮换旧证书）**：卸载时默认尝试从本机系统信任库（macOS 钥匙串 / Windows 用户根存储）移除当前 `Antigravity Local CA` 以及 `ca-rotation.json` 记录的轮换旧根证书（如仅临时重装想保留证书，可加 `--keep-cert`；也可单独运行 `node lib/gateway-cli.mjs untrust-cert`）。
- **如何手动移除电脑与手机上的根证书**（卸载脚本无法远程删除手机上的证书，请一并清理）：
  - **macOS**：打开「钥匙串访问」→ 在「登录」和「系统」钥匙串中搜索 `Antigravity Local CA` → 右键删除。
  - **Windows**：运行 `certmgr.msc` →「受信任的根证书颁发机构 → 证书」→ 删除 `Antigravity Local CA`。
  - **iPhone / iPad**：系统「设置 → 通用 → VPN 与设备管理」→ 删除 `Antigravity Local CA` 描述文件（并检查「设置 → 通用 → 关于本机 → 证书信任设置」）。
  - **Android**：系统「设置 → 安全 → 加密与凭据 → 受信任的凭据 → 用户」→ 找到 `Antigravity Local CA` 并移除。
- 默认保留 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/` 与 `~/.agyhub/`（口令与本地证书文件）；如需一并清除插件私有数据，追加 `--purge-data`。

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
4. **网络与认证范围**：
   - 安装后默认关闭（`web_enabled: false`），仅在用户于面板手动开启后监听局域网 HTTPS/HTTP2 端口；停用插件或关闭 Antigravity 时同步停止由本插件拉起的网关进程（也可随时手动执行 `node lib/gateway-cli.mjs stop` 立即停止）。
   - 所有请求强制固定耗时口令比对或 `HttpOnly; Secure; SameSite=Lax` Cookie 鉴权；转发到本机或 SSH 远端上游前自动剥离网关自身 `agygate` Cookie、URL `?t=` 及 `Referer` 中的 `?t=` 参数，避免口令泄漏给上游；WebSocket 握手先严格校验 `Origin` 与当前 HTTPS 网关同源再改写转发。
   - **高权限提示**：拿到访问链接（含 `?t=<口令>`）或二维码的人可以操作这台电脑上的 Antigravity，包括让智能体执行命令。请妥善保管链接，如怀疑泄露立即点击「重新生成」口令——所有旧链接、旧登录及**已建立的旧 HTTP/2 与 WebSocket 长连接都会立即断开**。
   - 本地根证书有效期为 1 年并启用 `critical` Name Constraints（`pathlen:0`），仅允许签发 `localhost`、`.local` 及私网/回环局域网地址，限制私钥泄露风险。
   - 零遥测，无任何静默远程代码拉取或自动执行。

---

## 开源协议

[MIT](LICENSE)
