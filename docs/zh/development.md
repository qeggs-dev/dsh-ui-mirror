# 架构、依赖与打包

**中文** | [English](../development.md)

## 代理如何工作

```
浏览器 :8081 ──► 镜像监听器 ──► 真实监听器 127.0.0.1:<GUI 端口>
                 │  回环客户端：原样保留 Host 头
                 │  局域网客户端：Host/Origin 改写成真实监听器 authority
                 │  HTML 里的真实 origin 改写成镜像 origin
                 └─ 回环未登录：401 → 303 ?token=… 换 cookie
                    局域网未登录：返回提示页（不发令牌）
```

DSH 的浏览器会话 cookie 绑定 authority（host + port），而真实监听器的 Host/Origin 栅栏只接受回环、它自己的绑定 IP、或显式 `trustedHosts`。所以：

- 回环访问时镜像**原样转发** `Host`，真实监听器按 `127.0.0.1:8081` 签发/校验 cookie（任意端口的回环 Host 都被接受）。
- 局域网访问时 `Host`/`Origin` 被改写成真实监听器自己的 authority，让栅栏放行；cookie 仍由真实监听器签发，浏览器按**局域网主机**存储它，名字里带的是改写后的 authority —— 后续请求照常命中。

局域网请求带 `x-uipm-remote: lan` 标记，让仅限桌面的路由可以拒绝它们。

## 为什么用 HTTP/2

应用会同时挂多条长连接（presence、插件事件、开发者控制台、通知、重启……）。HTTP/1.1 浏览器单 host 只有 **6 条连接**，其余请求（模型目录、会话列表、插件清单）必须排队到某条流结束，UI 就会永久停在「正在刷新模型列表…」。所以 TLS 监听使用 `http2.createSecureServer({ allowHTTP1: true })`：事件流在一条连接上多路复用，同时保留普通 HTTP/1.1 与 WebSocket 升级。代理侧细节：转发前剥掉 `:` 开头的伪头，响应侧丢弃 HTTP/1 专有头（`connection`、`keep-alive`、`transfer-encoding`、`upgrade`、`proxy-connection`）。

### DSH 0.3 兼容

- `connection.authenticatedUrl` 已不存在。launch-token URL 现在由 token provider 通过 `webserver/entry-url` 事件提供；代理会触发该事件并收集带签名的 URL（旧方法仍会先尝试）。
- WebServer 路由现在默认要求已认证的 peer；插件自己的 `/ui-port-mirror/*` 路由以 `auth: 'anonymous'` 注册，并保留原有的回环/请求头检查。

## 为什么隧道数可配置

每个页面只开一条 `/api/remote.mux` WebSocket（逻辑流在内部多路复用）。`maxWsTunnels` 限制**同时存在的局域网升级**，避免异常或恶意客户端不断堆积隧道；超出返回 503。它影响的只是多页面/多设备并发。

## 依赖面

**没有第三方依赖，也不依赖其它插件。** 证书由 Node 内置 `crypto` 生成（不调 OpenSSL），客户端只用宿主模块表里的 React，其余都在包里 vendored。它用到的全是 **DSH 自带的东西**，按名字从安装里解析（`node_modules` 里的副本不会被使用）：

| 依赖 | 声明方式 | 缺了会怎样 |
|---|---|---|
| Host `webServer` | `export const inject = ['webServer']` | 插件根本不激活（唯一必需注入） |
| Host `connection.authenticatedUrl` | 按请求惰性 `ctx.get('connection')`，**故意不注入** | 仍能反代，但 `state.tokenExchange=false`，回环未登录不再换 token |
| Client `slots` / `locale` | 客户端 `inject: ['slots','locale']` | 客户端半不注册：没有设置页与侧边栏开关（Host 镜像仍工作） |
| `@deepseek-ai/dsh-client-ui-settings` | `package.json` 的 `dsh.client.inject` | 客户端半不进入页面 |
| 槽位 `settings.section` / `settings.section.icon` / `sidebar.footer.action` / `shell.overlay` | 四次 `ctx.slots.inject` | 只缺对应控件，其余不受影响 |

在 **DSH 0.3.0-rc.2** 上验证；`package.json` 没有声明 `engines.dsh`，所以换大版本时先核对这些接口与槽位名。

## 打包与分发（0.2.0 起）

产物面向 **Agent**：一个 skill bundle（`SKILL.md` 安装说明 + 插件本体），Agent 载入 skill 后按文档用 `plugin_manager install_bundle` 安装。

```powershell
pwsh -File packaging\build.ps1      # 加 -KeepStage 保留 dist\stage 供检查
```

产出到 `dist\`（已 gitignore）：

| 文件 | 内容 |
|---|---|
| `dsh-ui-port-mirror-0.2.0.tgz` | 安装包本体，`install_bundle` 的 `target` 可直接给这个路径（目录安装也支持，但会记成 `link:`，目录搬走就断） |
| `dsh-ui-port-mirror-skill-0.2.0.zip` | skill bundle：`dsh-ui-port-mirror\{SKILL.md, references\{lan-access,verification}.md, plugin\<tgz>}`；解压进 `~/.dsh/skills\` 即可被 agent 发现（目录包，深度一层） |

打包源在 `packaging\skill\`（SKILL.md 与 references 是手写文件，`plugin\` 里的 tgz 由脚本放入），版本号取自 `package.json`。升级插件时：改代码 → 改 `package.json` 的 `version` → 重跑脚本 → 提交（`dist\` 不进 git）。SKILL.md 里写死的测试版本是 **DSH 0.2.2-rc.3**，换大版本要回来复核。

## 验收脚本

```sh
node verify.mjs 8081        # 回环完整链路：跳转 → cookie → 首页 → /api → WebSocket
node verify-gate.mjs        # 局域网：HTTP→HTTPS 跳转、扫码壳页、票据重放、cookie、WSS、吊销
node verify-approval.mjs    # 扫码 → 待批准 → 允许 → 拿 cookie → 记住设备 → 拒绝
node verify-ws-cap.mjs      # 最大 WS 隧道数：101 → 503 → 释放 → 恢复
node verify-tls.mjs         # 内置证书生成：解析、验签、真实握手、文件模式、缓存
node verify-crypto.mjs      # 纯 JS AES-CTR / HMAC / HKDF 与 OpenSSL 对拍（隧道方案的地基，当前未启用）
node verify-events.mjs      # SSE 推送
node verify-client.mjs      # 服务端 bundle 含设置页、侧边栏开关、审批弹窗与设置图标
node verify-switch.mjs      # 开关与端口切换、持久化
```

## 仓库封面

仓库的社交预览图（Settings → Social preview）**不会读取仓库里的文件**，需要手动上传一次：1280×640、≤1 MB 的 PNG/JPEG。

- **英文版（推荐，GitHub 受众更广）**：`social-preview-en.png`，源文件 `social-preview-en.svg`
- **中文版**：`social-preview.png`，源文件 `social-preview.svg`

上传步骤：仓库页 → **Settings** → **Social preview** → **Edit** → 选择上面的 PNG → 保存。GitHub 会缓存这张图，替换后可能数小时才刷新。README 顶部展示的是 `cover.svg`（1280×420，插件详情页也会用它）。
