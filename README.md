# UI Port Mirror (@local/dsh-ui-port-mirror)

![DSH 界面端口镜像](./cover.svg)

在**另一个本机端口**上再提供一份 DSH Web 界面（静态资源、`/api` 请求、`/api/remote.mux` WebSocket 全部透明转发），可选对局域网开放。

## 用法

1. 插件安装后默认在 `127.0.0.1:8081` 监听，可直接打开 <http://127.0.0.1:8081/>。
2. **侧边栏底部、设置按钮旁**有常驻开关（圆点 + 「端口镜像 · 开/关」；侧边栏收起时只剩圆点）：开启单击即时；关闭需要两步（首点变成「确认关闭？」6 秒内可撤销，再点才停）。**鼠标在它上面停留 1 秒**（镜像已开启且已暴露到局域网）才弹出当前二维码——划过去不会生成票据，手机直接扫即可。
3. **设置 → 界面端口镜像** 里有端口、**监听 IP**、开关，改动立即生效（会先释放旧监听器再重建）。
4. 设置页与侧边栏共用 Host 的同一份状态，经 **SSE 事件流 `/ui-port-mirror/events`** 实时同步（不是轮询）；流断开自动重连，`EventSource` 不可用才退回 15 秒轮询。
5. 状态保存在 `$DSH_HOME/plugin-data/dsh-ui-port-mirror.json`；bundle 的 `cordis.patch.yml` 里是初始值。

## 监听 IP 与局域网访问

「监听 IP」接受 `127.0.0.1`、`localhost`、本机某个具体 IP，或通配 `0.0.0.0`。

要让同一局域网里的手机/别的电脑访问：

1. 监听 IP 填 `0.0.0.0`（或直接填 `192.168.x.y`），点「应用」。
2. 插件会同时开两个端口：**HTTP（默认 8081，只服务回环，局域网访问一律 308 跳到 HTTPS）** 和 **HTTPS（默认 8443，自签名证书）**。证书**不需要 OpenSSL 或任何外部程序**：由 Node 内置 `crypto` 生成 RSA 密钥，X.509 v3（SAN 覆盖本机所有 IPv4 + `127.0.0.1` + `localhost`，另有 `DNS:localhost`）在 `tls-cert.mjs` 里直接拼 DER 并签名；IP 变化会自动重签。
   - 想用自己的证书：配置 `tlsCertFile` / `tlsKeyFile`（必须同时给，绝对路径或相对进程 cwd），此时**不再生成**，只读取并校验 PEM；两个里只给一个会直接报错。
3. 设置页显示 **局域网地址（https://…:8443/）**、一张**二维码**，以及**「复制链接」**按钮。链接里的票据是：`https://<ip>:8443/#t=<ticket>`（fragment，不进 HTTP 请求与 Referer），**120 秒有效、用过即废**。
4. 三种进入方式：
   - **系统相机扫码**：手机相机直接扫描电脑屏幕上的二维码（会打开带 `#t=` 的链接）；
   - **页面内扫码**：先在设备上打开 `https://<ip>:8443/`，页面会**自动尝试打开摄像头**并把实时画面铺在页面上（不是静默识别），也提供「打开摄像头扫描 / 停止」按钮；二维码小或距离远时**双击画面放大到 3×**（数字变焦，解码也按放大后的中心区域做），再双击回到 1×。对准后自动解锁（内置 jsQR 解码）；
   - **复制链接**：没有摄像头时，点设置页的「复制链接」把 `https://…/#t=…` 发到目标设备打开。
5. 手机第一次打开会提示证书不受信任（自签名）——选择「继续访问」即可；之后就是真正的 TLS：页面、`/api`、WebSocket 全在加密通道里。摄像头也要求先接受证书（`getUserMedia` 只在安全上下文可用）。
6. 每张二维码只能扫一次；「刷新二维码」立刻作废旧票据。局域网设备打开 HTTP 端口会被自动跳到 HTTPS。
7. **「让所有设备失效」**：清空所有会话、作废未用票据、**忘掉所有已记住的设备**、签发新二维码；已连接的设备立即失效。
8. 如果别的设备连不上，通常是 Windows 防火墙：本机没有该应用的入站规则，用管理员 PowerShell 放行一次：
   ```powershell
   netsh advfirewall firewall add rule name="DSH UI Port Mirror" dir=in action=allow protocol=TCP localport=8081,8443 profile=private
   ```

> ⚠️ 扫码后等于把**这个界面的完整控制权**交给那台设备（直到你点「让所有设备失效」）。只在可信局域网使用。

### 扫码之后需要电脑确认（可选记住设备）

扫描或粘贴链接只是**提出连接**，不会直接进入：

1. 手机端显示「已扫码，等待电脑上确认…」，每 1.5 秒轮询一次结果；
2. 电脑上会**在右下角弹出「有设备请求连接」卡片**（不依赖设置页是否打开），显示 IP、User-Agent、时间，勾选「记住这台设备」（默认勾选）后点 **允许 / 拒绝**；同样的列表也在 **设置 → 界面端口镜像 → 等待确认的设备** 里；侧边栏开关的圆点会变成警告色提示有待确认；
3. 允许后设备才拿到 `uipm_session`；被拒绝或 120 秒没确认就过期，需要重新扫码。

**记住设备的原理**：批准时服务端生成 32 字节 `secret`，只把 `sha256(secret + ':' + 批准时间)` 存进 `%DSH_HOME%\plugin-data\dsh-ui-port-mirror\devices.json`，并把 `{secret, at}` 一次性交给设备存进 `localStorage`。下次打开 `https://<ip>:8443/` 会**先用上次的 `{secret, at}` 尝试登录**，成功就直接进界面；失败（被吊销、镜像重开、清过浏览器存储、换设备）才回到扫码页。设置页能看到已记住的设备数量，`让所有设备失效` 会一并忘掉它们。

### 空闲断开与脱敏活跃度

局域网页面（只有经过闸门的那些）会被注入 `presence.js`，它只做两件事：

- 每 5 秒上报「这 5 秒内按了几下」——**只有计数，没有按键内容、没有坐标、没有输入文本**；
- 收到服务端的 probe 时，只回答「最近 1.5 秒内有没有按过」（布尔值）。

服务端每 20 秒扫一次会话：`最后真实请求` 与 `最后上报输入` 都超过 `idleMinutes`（默认 15 分钟，可在插件配置里改）时，先向页面发 probe：

- 页面回答「正在按」→ 不关；
- 没回答或回答「没有」且期间仍无请求 → **关闭会话**，页面收到 `closed` 事件后跳回扫码页；
- 只要还有真实的非控制帧流量（`/api`、静态资源等请求都会刷新 `lastSeen`），就不会被判定为空闲。

presence 的 SSE 与上报 POST 都**不会**刷新 `lastSeen`，所以只挂着心跳的标签页仍然会超时。

**断开表现**：会话被关（空闲 / 被「让所有设备失效」/ 镜像关停或重启）或 presence 流 8 秒连不回来时，页面会被盖上一层灰（`grayscale` + 半透明遮罩），中间显示「**连接已断开**」和具体原因，附一个「重新扫码」按钮；不会再出现页面静默失效、点哪都没反应的情况。

开关口径：**关闭端口镜像、重新打开、改端口或改监听 IP 都会作废所有会话与未用票据**（旧 cookie 回到扫码页，旧二维码失效）。

### 局域网排障（traffic 日志）

代理会在内存里保留最近 80 条局域网 API 请求与 WebSocket 升级（方法、路径、上游状态、浏览器 `Origin` / `Sec-Fetch-Site`），本机 `GET /ui-port-mirror/traffic` 可读；重启插件即清空。

### 凭据与传输边界
- 局域网浏览器只持有本插件的 `uipm_session`（HttpOnly / SameSite=Lax / Secure / 2 小时）；**DSH 自己的 `dsh-auth-*` Cookie 只存在于代理进程内**，由代理在首次局域网请求时用 launch token 换得并代为附加。
- 票据只在二维码/复制链接里出现，服务端只存它的 SHA-256；重放、过期、错票据都会被拒，失败有 700 ms 延迟与按 IP 限速。
- 回环访问完全直通，不需要票据；局域网走 HTTPS，所以 WS 也天然是密文（`wss://`）。
- 自签名证书只能防被动嗅探与误连——它不适合对抗能主动改你流量的人（那种情况下浏览器会警告被绕过的前提不成立）。



## 工作方式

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

## 注意

- 端口被占用时设置页显示错误，插件不会中断宿主；换个端口再点「应用」。
- 插件禁用/卸载、或关掉开关，会立刻释放该端口。
- 监听 IP 填具体网卡地址时，`127.0.0.1` 将不再可达（没有绑定回环）；想两者都要就填 `0.0.0.0`。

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

## 依赖

**没有第三方依赖，也不依赖其它插件。** 证书由 Node 内置 `crypto` 生成（不调 OpenSSL），客户端只用宿主模块表里的 React，其余都在包里 vendored。它用到的全是 **DSH 自带的东西**，按名字从安装里解析（`node_modules` 里的副本不会被使用）：

| 依赖 | 声明方式 | 缺了会怎样 |
|---|---|---|
| Host `webServer` | `export const inject = ['webServer']` | 插件根本不激活（唯一必需注入） |
| Host `connection.authenticatedUrl` | 按请求惰性 `ctx.get('connection')`，**故意不注入** | 仍能反代，但 `state.tokenExchange=false`，回环未登录不再换 token |
| Client `slots` / `locale` | 客户端 `inject: ['slots','locale']` | 客户端半不注册：没有设置页与侧边栏开关（Host 镜像仍工作） |
| `@deepseek-ai/dsh-client-ui-settings` | `package.json` 的 `dsh.client.inject` | 客户端半不进入页面 |
| 槽位 `settings.section` / `sidebar.footer.action` / `shell.overlay` | 三次 `ctx.slots.inject` | 只缺对应控件，其余不受影响 |

在 **DSH 0.2.2-rc.3** 上验证；`package.json` 没有声明 `engines.dsh`，所以换大版本时先核对这些接口与槽位名。

## 验收

```sh
node verify.mjs 8081        # 回环完整链路：跳转 → cookie → 首页 → /api → WebSocket
node verify-gate.mjs        # 局域网：HTTP→HTTPS 跳转、扫码壳页、票据重放、Secure cookie、WSS、吊销
node verify-crypto.mjs      # 纯 JS AES-CTR / HMAC / HKDF 与 OpenSSL 对拍（隧道方案的地基，当前未启用）
node verify-events.mjs      # SSE 推送
node verify-client.mjs      # 服务端 bundle 含设置页与侧边栏开关
node verify-switch.mjs      # 开关与端口切换、持久化
```

## GitHub 仓库封面

仓库的社交预览图（Settings → Social preview）**不会读取仓库里的文件**，需要手动上传一次：1280×640、≤1 MB 的 PNG/JPEG。

- **英文版（推荐，GitHub 受众更广）**：`social-preview-en.png`，源文件 `social-preview-en.svg`
- **中文版**：`social-preview.png`，源文件 `social-preview.svg`

上传步骤：仓库页 → **Settings** → **Social preview** → **Edit** → 选择上面的 PNG → 保存。GitHub 会缓存这张图，替换后可能数小时才刷新。README 顶部展示的是 `cover.svg`（1280×420，插件详情页也会用它）。
