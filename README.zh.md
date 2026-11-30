# UI Port Mirror (@local/dsh-ui-port-mirror)

**中文** | [English](./README.md)

![DSH 界面端口镜像](./cover.svg)

在**另一个本机端口**上再提供一份 DeepSeek Harness Web 界面——静态资源、`/api` 请求与 WebSocket 全部透明转发，可选对局域网开放。适合手机、平板或同一局域网里的另一台机器。

## 特点

- **换个端口，还是同一个界面**——`http://127.0.0.1:8081/` 就是桌面 UI；侧边栏开关与设置页控制它。
- **扫码进局域网**——设置页给出局域网地址、二维码与复制链接；票据一次性、120 秒有效。
- **每台设备都要电脑批准**——右下角弹窗显示 IP 与 User-Agent，允许 / 拒绝，可勾选**记住这台设备**，下次自动登录。
- **自签名 TLS，进程内生成**——不依赖 OpenSSL、不调用外部程序、无第三方依赖；也可以自备 `tlsCertFile` / `tlsKeyFile`。
- **为真实浏览器优化**——TLS 监听使用 HTTP/2，应用的多条事件流不再撑爆浏览器「单 host 6 条连接」的上限；WebSocket 升级照常工作。
- **访问边界清晰**——空闲会话自动断开、**让所有设备失效**会清空全部会话与记住的设备、局域网 WS 隧道数量可配置。
- **可诊断**——内存 traffic 日志、局域网页面错误上报、页内自检页。

## 快速开始

1. 启用插件；镜像监听在 `127.0.0.1:8081`，直接打开 <http://127.0.0.1:8081/>。
2. 需要局域网：**设置 → 界面端口镜像** → 监听 IP 填 `0.0.0.0` → **应用**。
3. 用设备扫描二维码，在电脑上点允许，界面即打开。

## 文档

- [局域网访问、审批与空闲处理](./docs/zh/lan-access.md)
- [配置与排障](./docs/zh/operations.md)
- [架构、依赖与打包](./docs/zh/development.md)

English docs: [README.md](./README.md) · [docs](./docs/README.md)

## 要求

DeepSeek Harness Web 界面（在 **DSH 0.2.2-rc.5** 上验证）。无第三方依赖，也不依赖其它插件。

## 许可证

MIT © 2026 Qeggs，见 [LICENSE](./LICENSE)。
