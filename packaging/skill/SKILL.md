---
name: dsh-ui-port-mirror
description: Install, configure, verify, and remove the DSH "UI Port Mirror" plugin (@local/dsh-ui-port-mirror 0.2.0), which serves the running DSH Web GUI again on a second loopback port and, optionally, over self-signed HTTPS to phones and other computers on the same LAN. Use when a DSH profile must expose its GUI on another local port, a phone or laptop must reach the GUI over the local network (QR code or copied link), or an already-installed mirror is misbehaving (port in use, certificate, pairing, firewall).
whenToUse: The task asks to install or hand off this plugin, to reach the DSH Web UI from a phone or another computer on the same LAN, or to diagnose a port-mirror listener, HTTPS certificate, pairing/approval, or firewall failure.
---

# UI Port Mirror

`plugin/` holds a complete, dependency-free DSH plugin package (Host + Client halves). It was built and verified against **DSH 0.2.2-rc.3** on the **desktop** profile (Windows), and installs into any profile whose Host runs the Web GUI (`webServer`).

What it does: the Host keeps its own listener (`127.0.0.1:<GUI port>`); the plugin opens a second one, default `http://127.0.0.1:8081/`, and reverse-proxies every request — static files, `/api`, and the `/api/remote.mux` WebSocket — to the real listener. Unauthenticated loopback navigation is converted into the normal launch-token exchange, so opening the mirror URL logs you in. Setting the bind address to `0.0.0.0` (or a specific local IP) additionally opens a self-signed HTTPS listener, default `8443`, for LAN devices; those devices pair with a one-time QR/link ticket, need approval on the desktop, and may remember themselves.

## Contents

| Path | What it is |
|---|---|
| `SKILL.md` | This file: install, verify, configure, remove. |
| `references/lan-access.md` | Pairing, approval, remembered devices, idle sessions, security boundaries, firewall. |
| `references/verification.md` | Concrete checks with expected responses, including LAN checks from one machine. |
| `plugin/dsh-ui-port-mirror-0.2.0.tgz` | The plugin package to install. Extract with `tar -xzf` to read or to install from a directory. |

The tarball's manifest is `@local/dsh-ui-port-mirror` 0.2.0 (bundle row id `ui-port-mirror`). It carries no npm dependencies: `client.js` requires `react` from the Host's own Client bundle, everything else is vendored under `vendor/`.

## Dependencies

`plugin/` needs nothing else installed: no other DSH plugin, no npm package, no external binary (the certificate is built by `node:crypto`). Everything it uses ships with DSH and is resolved from the installation, never from this package:

| Dependency | Declaration | Without it |
|---|---|---|
| `webServer` Host service | `export const inject = ['webServer']` in `index.js` | the plugin never activates — this is its only required inject |
| `connection.authenticatedUrl` | read lazily through `ctx.get('connection')`, deliberately not injected | the mirror still proxies, but `state.tokenExchange` becomes `false` and an unauthenticated loopback navigation is no longer exchanged for a login token |
| Client services `slots`, `locale` | `inject: ['slots', 'locale']` in the client factory | the Client half cannot register: no Settings section, no sidebar toggle (the Host mirror keeps working) |
| Client package `@deepseek-ai/dsh-client-ui-settings` | `dsh.client.inject` in `package.json` | the Client half is not composed into the page |
| Slots `settings.section`, `sidebar.footer.action`, `shell.overlay` | three `ctx.slots.inject` calls | only that control is absent; the rest is unaffected |
| `react` | `require('react')` from the browser module table | the Client half fails to load |
| DSH version | verified on `0.2.2-rc.3`; the package declares no `engines.dsh` | another release may move any of the above; check the `@deepseek-ai/dsh` version and the checks below before installing, and expect either no mirror or a mirror without its UI |

Do not satisfy these by copying them into the package or by installing another plugin: shipped packages are looked up by name from the DSH installation, so a copy inside the tarball is dead weight, and no local plugin provides `webServer`, `connection`, `slots` or the settings section. On any DSH with the Web GUI, `install_bundle` is the only step.

## Install

1. Resolve this skill's directory (the folder containing this file) and use the **absolute** path of `plugin/dsh-ui-port-mirror-0.2.0.tgz`.
2. Call `plugin_manager` `action: "install_bundle"`, `target: "<absolute path to the tgz>"`. This writes the profile, so it needs Full access or the user's approval — ask rather than hand-editing `package.json` or `cordis.patch.yml` in the profile.
3. Read the result. `application: "applied"` means the new rows are live. Anything else (for example `overridden`, or `warnings` naming pending boot-graph rows) means the plugin is installed but not active yet: restart DSH (`restart_dsh`) and then run the checks below.
4. If installing from a directory instead (tarball not usable, or the source was extracted), point `target` at that extracted directory. A directory install is recorded as a `link:` dependency, so the plugin breaks if the directory is later moved or deleted; prefer the tarball unless the user wants an editable install.
5. Do not start another server and do not copy the package into the profile by hand: the manager performs the pnpm install and the profile bookkeeping.

## Verify

Run these from the machine that runs DSH:

```powershell
Invoke-RestMethod http://127.0.0.1:8081/ui-port-mirror/state | ConvertTo-Json -Depth 4
```

Success looks like `enabled: true`, `listening: true`, `port: 8081`, `host: "127.0.0.1"`, and no `error`/`httpsError`. The same endpoint answers on the real GUI port; the mirror proxies it.

Then confirm what the user sees:

- **Settings → 界面端口镜像** ("UI Port Mirror", order 17) shows the URL, ports, bind address, idle timeout, and the LAN card.
- The sidebar footer, next to Settings, has the mirror toggle (a dot when the sidebar is collapsed). Opening is one click; closing is two (the first click shows "确认关闭？" for 6 s).
- An unauthenticated `http://127.0.0.1:8081/` answers `303` to `/?token=…`, and that URL then sets the DSH cookie and returns the app HTML. `curl -sI http://127.0.0.1:8081/` is enough to see the redirect.
- With `host: 0.0.0.0`, the settings page shows the LAN URL `https://<ip>:8443/` plus a QR code and **复制链接**. A LAN request without a session returns the pairing page (Chinese notice), never a token.
- Host log line `[ui-port-mirror] listening on http://…/ (lan=…, tls=…) -> http://127.0.0.1:<GUI port>` confirms which listeners are open.

`references/verification.md` has the full matrix and what each failure looks like.

## Configure

Settings page changes are persisted and applied immediately (the old listener is released first, then the new one starts). Defaults come from the bundle row in `cordis.patch.yml`; the page writes overrides.

| Key | Default | Accepted values |
|---|---|---|
| `enabled` | `true` | boolean |
| `host` | `127.0.0.1` | IP literal, `localhost`, or `0.0.0.0` for LAN |
| `port` | `8081` | integer 1–65535 (HTTP, loopback only when exposed) |
| `httpsPort` | `8443` | integer 1–65535 (HTTPS, opened only when `host` is not loopback) |
| `idleMinutes` | `15` | integer 1–1440 (LAN session idle timeout) |
| `tlsCertFile` / `tlsKeyFile` | — | absolute paths to a PEM pair; both or neither |

Files it owns (all under `$DSH_HOME`, default `%USERPROFILE%\.dsh`):

- `plugin-data/dsh-ui-port-mirror.json` — the settings above (deleting it restores the bundle defaults).
- `plugin-data/dsh-ui-port-mirror/devices.json` — remembered devices, hashes only.
- `plugin-data/dsh-ui-port-mirror/tls/` — generated self-signed `cert.pem`, `key.pem`, `sans.json`; regenerated when the machine's IPv4 set changes.

## LAN mode

Set `host` to `0.0.0.0` (or one specific NIC address) and apply. Details, including the approval card, remembered devices and session endings, are in `references/lan-access.md`. The short version:

1. HTTP on `port` keeps serving loopback only; every non-loopback request is `308`-redirected to `https://<host>:httpsPort`.
2. The HTTPS listener uses a self-signed certificate generated in-process by `node:crypto` (RSA-2048, X.509 v3, SAN = every local IPv4 plus `127.0.0.1`/`localhost`). No OpenSSL, no external binaries.
3. A device enters through the QR code or **复制链接** — the URL carries `#t=<ticket>` in the fragment (never sent to a server), valid for 120 s, single use.
4. Scanning only *requests* access: the desktop shows a bottom-right "有设备请求连接" card (and the same list in Settings) where the user allows or denies, optionally remembering the device. The sidebar dot turns into a warning color while a request is pending.
5. Idle sessions close after `idleMinutes` without real traffic and without on-page input; **让所有设备失效** revokes every session, ticket and remembered device at once.

## Security boundaries

- A paired LAN device gets **full control of this GUI** until access is revoked. Only use it on a trusted network and say so when handing it over.
- The browser only ever holds the plugin's own `uipm_session`; DSH's `dsh-auth-*` cookie stays inside the proxy process and is attached there.
- The self-signed certificate defends against passive sniffing, not against an active man-in-the-middle who can rewrite traffic.
- Loopback access stays direct — no ticket, no TLS — and the plugin never exposes the GUI beyond the addresses the user explicitly binds.
- Windows Firewall is **not** configured by the plugin. On first LAN use the user may need an administrator rule (see `references/lan-access.md`).

## Help

- Port already in use → `error: port 8081 is already in use; pick another port`; pick another port in Settings.
- HTTPS failures appear as `httpsError` (`HTTPS port … already in use`, `certificate unavailable: …`); the HTTP mirror keeps working.
- LAN unreachable is usually the firewall, or a bind address that removed loopback (`host` set to one specific IP makes `127.0.0.1` unreachable — use `0.0.0.0` to keep both).
- The page's camera scanner needs a secure context, so the self-signed certificate has to be accepted first; without a camera use **复制链接**.

## Remove

1. `plugin_manager` `action: "remove_bundle"`, `target: "@local/dsh-ui-port-mirror"` (needs Full access or approval).
2. Restart DSH so the Client bundle and the sidebar/settings entries disappear; the port is released as soon as the row unloads.
3. `$DSH_HOME/plugin-data/dsh-ui-port-mirror.json` and the `dsh-ui-port-mirror/` directory are intentionally left behind (settings, remembered device hashes, generated certificate). Delete them if the user also wants a clean slate.
