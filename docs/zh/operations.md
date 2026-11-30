# 配置与排障

**中文** | [English](../operations.md)

## 设置页

**设置 → 界面端口镜像** 包含：

| 字段 | 含义 |
|---|---|
| 启用 | 镜像监听器总开关（与侧边栏开关同一个） |
| 端口 | 明文 HTTP 端口，只服务回环（默认 8081） |
| 监听 IP | `127.0.0.1`、`localhost`、具体本机 IP 或 `0.0.0.0` |
| HTTPS 端口 | 自签名 TLS 端口，局域网设备走它（默认 8443） |
| 最大 WS 隧道数 | 局域网 WebSocket 并发升级上限（1–64，默认 8） |
| 等待确认的设备 | 待批准的连接：允许 / 拒绝 + 记住开关 |

改端口或监听 IP 会先释放旧监听器再重建；其余字段即时生效。设置页与侧边栏共用 Host 的同一份状态，经 **SSE `/ui-port-mirror/events`** 同步，断线自动重连（只有 `EventSource` 不可用才退回 15 秒轮询）。

## 配置项

状态保存在 `$DSH_HOME/plugin-data/dsh-ui-port-mirror.json`；bundle 的 `cordis.patch.yml` 里是初始值。

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 监听开关 |
| `port` | `8081` | HTTP 端口 |
| `httpsPort` | `8443` | HTTPS 端口 |
| `host` | `127.0.0.1` | 监听 IP |
| `idleMinutes` | `15` | 空闲超时（1–1440） |
| `maxWsTunnels` | `8` | 局域网 WS 并发隧道上限（1–64），超出返回 503 |
| `tlsCertFile` / `tlsKeyFile` | 空 | 可选 PEM 对；必须成对，否则报错 |

WebSocket 上限只限制**同时存在的局域网升级**。单个页面只有一条 mux，调大不会让单页更快。

## 排障

### `GET /ui-port-mirror/traffic`

代理在内存里保留最近 80 条局域网 API 请求与 WebSocket 升级：方法、路径、上游状态、浏览器 `Origin` / `Sec-Fetch-Site`，以及 `/api` 却返回 HTML 的标记（说明上游 cookie 被拒）。本机可读，重启插件清空。

### `GET /ui-port-mirror/client-errors`

注入脚本上报的页面错误：`window.onerror`、`unhandledrejection`、失败或挂起的 `/api` 请求、`result.ok === false` 的 RPC、以及加载后 9 秒 / 25 秒的可见文字快照。只保留最近 50 条，且从不包含输入内容。

### `/__mirror/diag`

镜像自带的页内自检页。**先进入应用一次**（需要会话 Cookie）再打开 `https://<ip>:8443/__mirror/diag`：它会在浏览器里真实调用 `settings/describe`、`session/modelCatalog`、`agentPresets/list`，打印状态码和响应开头，并报告 mux WebSocket 是否打开。

### 「代理还没拿到 DSH 会话，请稍后重试」

镜像没能用 launch token 换到 `dsh-auth` Cookie。下一次请求会自动重试；若持续出现，通常是宿主 origin 变了（插件现在每次请求都重新读取 `webServer.getOrigin()`，正常应自愈）或宿主监听器还没就绪。

### 别的设备连不上

通常是 Windows 防火墙：用管理员 PowerShell 放行一次。

```powershell
netsh advfirewall firewall add rule name="DSH UI Port Mirror" dir=in action=allow protocol=TCP localport=8081,8443 profile=private
```

### 端口被占用

设置页显示错误，插件不会中断宿主；换个端口再点「应用」。

### 绑定具体 IP 后回环不可达

属预期：绑定 `192.168.x.y` 后 `127.0.0.1` 上没有监听。两者都要就填 `0.0.0.0`。

### 局域网里列表一直空、加载不完

先看 `traffic`：如果 API 调用都成功但页面卡住，多半是浏览器的连接数限制。TLS 监听因此使用 HTTP/2；确认浏览器确实协商到了（`nextHopProtocol` 为 `h2`），否则可能是该页面的证书警告没有被接受。
