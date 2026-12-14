# Architecture, dependencies and packaging

**English** | [中文](./zh/development.md)

## How the proxy works

```
browser :8081 ──► mirror listener ──► real listener 127.0.0.1:<GUI port>
                  │  loopback client: Host header kept as-is
                  │  LAN client: Host/Origin rewritten to the real listener authority
                  │  the real origin in HTML is rewritten to the mirror origin
                  └─ loopback, unauthenticated: 401 → 303 ?token=… cookie exchange
                     LAN, unauthenticated: prompt page (no token is issued)
```

DSH's browser session cookie is bound to an authority (host + port), and the real listener's Host/Origin fence only accepts loopback, its own bind address, or an explicit `trustedHosts` entry. Therefore:

- for loopback requests the mirror **forwards `Host` unchanged**, and the real listener issues/validates the cookie for `127.0.0.1:8081` (any loopback port is accepted);
- for LAN requests `Host`/`Origin` are rewritten to the real listener's own authority so the fence lets them through; the cookie is still issued by the real listener, but the browser stores it for the **LAN host**, with the rewritten authority in its name — later requests match as usual.

LAN requests carry an `x-uipm-remote: lan` marker so desktop-only routes can refuse them.

## Why HTTP/2

The app keeps several long-lived event streams open (presence, plugin events, developer console, notice, restart, …). An HTTP/1.1 browser allows only **six connections per host**, so every other request (model catalog, session list, plugin inventory) queues until one stream ends — the UI then sits on “refreshing the model list…” forever. The TLS listener therefore runs `http2.createSecureServer({ allowHTTP1: true })`: streams multiplex on one connection, while plain HTTP/1.1 and WebSocket upgrades keep working. Proxy-side details: `:`-prefixed pseudo-headers are stripped before forwarding, and HTTP/1 connection-specific response headers (`connection`, `keep-alive`, `transfer-encoding`, `upgrade`, `proxy-connection`) are dropped.

### DSH 0.3 compatibility

- `connection.authenticatedUrl` no longer exists. The launch-token URL now comes from the token provider through the `webserver/entry-url` event; the proxy emits that event and collects the signed URL (the old method is still tried first).
- Webserver routes require an authenticated peer by default; the plugin's own `/ui-port-mirror/*` routes register with `auth: 'anonymous'` and keep their previous loopback/header checks.

## Why the tunnel count is configurable

Every page opens one `/api/remote.mux` WebSocket (DSH multiplexes logical streams inside it). `maxWsTunnels` caps **concurrent LAN upgrades** so a misbehaving or hostile client cannot accumulate tunnels; extra upgrades receive 503. Overlap page/device connections are the only thing it changes.

## Dependency surface

**No third-party dependencies and no other plugins.** Certificates come from Node's built-in `crypto` (no OpenSSL), the client only uses the React in the host module table, and everything else is vendored. Every dependency is **something DSH ships**, resolved by name from the installation (copies in `node_modules` are not used):

| Dependency | Declaration | If it is missing |
|---|---|---|
| Host `webServer` | `export const inject = ['webServer']` | the plugin does not activate at all (the only required injection) |
| Host `connection.authenticatedUrl` | lazily read per request via `ctx.get('connection')`, **deliberately not injected** | proxying still works, but `state.tokenExchange=false` and loopback no longer exchanges a token |
| Client `slots` / `locale` | client `inject: ['slots','locale']` | the client half does not register: no settings page and no sidebar switch (the Host mirror still works) |
| `@deepseek-ai/dsh-client-ui-settings` | `dsh.client.inject` in `package.json` | the client half never enters the page |
| Slots `settings.section` / `settings.section.icon` / `sidebar.footer.action` / `shell.overlay` | four `ctx.slots.inject` calls | only the corresponding control is missing |

Verified on **DSH 0.3.0-rc.2**; `package.json` declares no `engines.dsh`, so check these interfaces and slot names on a major upgrade.

## Packaging and distribution (since 0.2.0)

The artifacts target **agents**: a skill bundle (`SKILL.md` install notes plus the plugin itself); after loading the skill an agent installs it with `plugin_manager install_bundle` as documented.

```powershell
pwsh -File packaging\build.ps1      # add -KeepStage to keep dist\stage for inspection
```

Output goes to `dist\` (gitignored):

| File | Contents |
|---|---|
| `dsh-ui-port-mirror-0.2.0.tgz` | the plugin package; `install_bundle` accepts this path directly (directory installs work too but are recorded as `link:`, which breaks when the directory moves) |
| `dsh-ui-port-mirror-skill-0.2.0.zip` | the skill bundle: `dsh-ui-port-mirror\{SKILL.md, references\{lan-access,verification}.md, plugin\<tgz>}`; unzip into `~/.dsh/skills\` and the agent discovers it (one directory level) |

Sources live in `packaging\skill\` (`SKILL.md` and the references are hand-written; the script drops the tgz into `plugin\`), and the version comes from `package.json`. To upgrade: change the code → bump `version` in `package.json` → rerun the script → commit (`dist\` stays out of git). The test version pinned in `SKILL.md` is **DSH 0.2.2-rc.3**; revisit it on a major upgrade.

## Verification scripts

```sh
node verify.mjs 8081        # loopback end to end: redirect → cookie → index → /api → WebSocket
node verify-gate.mjs        # LAN: HTTP→HTTPS redirect, QR shell, ticket replay, cookie, WSS, revocation
node verify-approval.mjs    # scan → pending → allow → cookie → remember → deny
node verify-ws-cap.mjs      # max WS tunnels: 101 → 503 → release → restore
node verify-tls.mjs         # built-in certificate: parse, verify, real handshake, file mode, cache
node verify-crypto.mjs      # pure-JS AES-CTR / HMAC / HKDF against OpenSSL (foundation of the tunnel design, unused today)
node verify-events.mjs      # SSE push
node verify-client.mjs      # the served bundle contains the settings page, sidebar switch, approval popup and settings icon
node verify-switch.mjs      # switch and port changes, persistence
```

## Repository cover

The repository's social preview (Settings → Social preview) is **not read from a file in the repository**; it must be uploaded once as a 1280×640 PNG/JPEG (≤ 1 MB).

- **English (recommended — a wider GitHub audience)**: `social-preview-en.png`, source `social-preview-en.svg`
- **Chinese**: `social-preview.png`, source `social-preview.svg`

Upload it under repository → **Settings** → **Social preview** → **Edit**. GitHub caches the image, so a replacement can take hours to appear. The image at the top of the README is `cover.svg` (1280×420, also used by the plugin detail page).
