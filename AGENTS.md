# AGENTS.md

给在 `agy-powertools-mods-mobile-web` 仓库工作的 AI agent 和贡献者看的工作规则。用户文档见 [README.md](README.md)。

> 本仓库是公开的。只写项目规则，绝不写入任何本机路径、用户名、主机名、局域网 IP、SSH 别名、访问口令、token 或凭据。

## 项目定位

独立可运行的 **Antigravity 2.0 局域网手机与网页访问插件**（本机 `8898` + SSH 远端 `8897`，支持 Google Enterprise 账号），同时遵循 Agy Powertools 社区伴生插件规范：
- **零外部 npm 依赖**：纯 Node.js `>= 22.13` 标准库 + 内置 `lib/vendor/qrcode.cjs`。
- **可独立运行**：未安装 Agy Powertools 时提供完整的 HTTPS/HTTP2 局域网与 SSH 网页访问。
- **可选只读桥接**：检测到平级目录 `~/.gemini/config/plugins/agy-powertools/` 时，通过 `lib/powertools-bridge.mjs` 只读加载官方 Powertools 并预挂载 `globalThis.__agyPowertoolsHost`，零修改官方源码；上游结构变化时自动降级为原生网页模式。

## 常用命令

```bash
npm test                                    # 运行全量单元测试（tests/*.test.mjs）
node scripts/install.mjs                    # 安装/同步到 ~/.gemini/config/plugins/agy-powertools-mods-mobile-web/
node scripts/uninstall.mjs                  # 安全卸载（保留数据；加 --purge-data 清理私有数据）
for f in lib/*.mjs scripts/*.mjs sidecars/gateway/main.mjs gateway/assets/*.js; do node --check "$f"; done
```

- 版本号需在三处保持一致：`package.json`、`plugin.json`、`sidecars/gateway/sidecar.json`（`AGY_MOBILE_WEB_VERSION`）。
- 同步本机后如需不重启 Antigravity 即热生效，可通过 `lsof -d cwd` 精确匹配 `agy-powertools-mods-mobile-web/sidecars/gateway` 的 PID 发送 `SIGTERM`，Antigravity 会按 `restart_policy: "always"` 自动拉起新版 Sidecar。

## 必须遵守的硬性约束

### 伴生插件安全与共存红线
1. **绝不修改 `app.asar`、Antigravity 安装目录或 `~/.gemini/config/plugins/agy-powertools/` 内的任何文件**，也绝不写入 Powertools 的 `settings.json`。
2. **数据严格隔离**：本插件设置、网页显示偏好、`web-host.json` 与运行时 `web/powertools-*.js` 均保存在 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-mobile-web/`；网关端口、口令与持久根 CA 保存在 `~/.agyhub/`（合规 CA 不得随意更换，但旧 CA 缺少 Name Constraints / 过期 / 密钥不配对时必须自动轮换）。
3. **凭据红线**：绝不读取或接触 OAuth / Refresh Token 或系统钥匙串中属于 Powertools 的 API Key；手机端思考过程翻译仅走免费引擎。
4. **纯 DOM UI**：`lib/sidecar-ui.mjs` 与 `lib/sidebar-entry.mjs` 禁止使用 `innerHTML`、`outerHTML`、`insertAdjacentHTML` 或 `eval`；注入 DOM 根节点必须标记 `data-agy-ext-root="mobile-web"`，类名前缀 `.ptmod-mw-*`。
5. **实时配置不滞留旧闭包**：`sidebar-entry.mjs` 打开弹窗必须读取最新 `globalThis.__ptmodMobileWebCfg.panelUrl`，避免 Sidecar 重启换端口后弹窗白屏。

### 网关与安全边界（上游安全评审确立，严禁退化）
6. 浏览器侧必须 **HTTPS + HTTP/2**（前端会同时维持 6+ 条永不结束的流式订阅），发送侧须做好背压流控。
7. **安装后默认关闭监听**：全新安装的默认配置必须保持 `web_enabled: false`（不得自动监听 `0.0.0.0`），必须由用户在面板手动开启；已有显式 `web_enabled: true` 配置升级加载时仍正常保留。
8. **Cookie 与口令鉴权红线**：`agygate` Cookie 必须携带 `HttpOnly; Secure; SameSite=Lax`；所有口令比对（Cookie / `?t=` / `X-Sidecar-Token`）必须采用定长归一化 + `crypto.timingSafeEqual` 固定耗时比对。
9. **受限本地根 CA 与旧证书轮换**：
   - 新生成的根 CA 有效期严格限制为 **1 年（365 天）**，必须携带 `basicConstraints = critical, CA:TRUE, pathlen:0` 与 `nameConstraints = critical`（仅允许 `localhost`、`.local`、回环及私网局域网段），服务器证书 SAN 必须过滤公网 IP。
   - **复用前强制校验（含已有 `~/.agyhub/certs/agy-ca.crt` 与旧版 `.agy-certs`）**：必须通过 `caHasNameConstraints()`（校验 `CA:TRUE` + `critical` OID `2.5.29.30` + 非空且仅限本地/私网的 `permittedSubtrees`）、未过期及 `caMatchesKey()`；不合规的旧 CA 绝不可复用或复制，必须自动重新生成并重签服务器证书，且在 `certs/ca-rotation.json`（`0600`）仅保存公开指纹（**严禁保留旧私钥**），通过 Aux Pane / CLI / 安装脚本 / 手机端指纹隔离引导提示用户在电脑和手机上移除旧证书、信任新证书。
   - **热替换同步**：`serverHandle.updateCert()` 必须同步更新 `ctx.caPem`；`gateway.reconcile` 与 `scripts/install.mjs` 检测到 `ca_has_name_constraints === false` 时需安全重启仅由本插件登记的自有网关进程（绝不触碰旧版 AgyHub App）。
10. **系统信任库精确 SHA-1 校验与卸载清理**：
    - Windows `isTrusted()` / `isCaTrusted()` 必须按当前 CA 的精确 **SHA-1** 校验 `certutil`，绝不能按通用名 `Antigravity Local CA` 校验（避免被旧同名 CA 骗过）。
    - 卸载（`scripts/uninstall.mjs`）默认按精确 SHA-1 自动尝试移除本机系统信任库中的本地根 CA（支持 `--keep-cert`），并始终打印 macOS / Windows / iOS / Android 手动清理指引；按旧 SHA-1 清理旧证书（`untrust-cert --old|--sha1`）仅由用户显式触发，绝不在后台启动时静默弹钥匙串密码框。
11. **README 高权限风险披露**：中英文 README 必须保留明确安全提示，写明访问链接（`?t=<口令>`）与二维码等同于当前 Antigravity 会话操作权限（包括让智能体读写文件与执行命令），以及旧版升级根证书轮换与卸载移除步骤。
12. Sidecar UI 仅监听 `127.0.0.1` 并强制常量时间比对 `X-Sidecar-Token`；手机网页 RPC（`/__agy/powertools/rpc`）严格白名单校验、通过权限 `0600` 的 UDS 转发，网页端强制 `messageEdit: false`。
13. 不影响用户本机正在使用的 `8898` / `8897` 端口：所有网关测试一律在临时 `HOME` 和随机/非默认端口下执行。

### 提交前敏感信息自查（默认必做）
每次 `git commit` 前必须运行并确认无真实敏感命中：

```bash
git diff --cached -U0 | grep -nE '/Users/|172\.|192\.168|10\.[0-9]+\.|token=|csrf|Cookie:|BEGIN .*PRIVATE|@[a-z0-9-]+\.(com|cn)'
```

提交作者统一使用：`AgyHub <agyhub@users.noreply.github.com>`。
