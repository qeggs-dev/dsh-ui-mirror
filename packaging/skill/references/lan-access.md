# LAN access: pairing, approval, sessions, firewall

Everything here applies only when `host` is not loopback (`0.0.0.0` or a specific local IPv4). With the default `127.0.0.1` the mirror is a plain loopback proxy and none of the gate exists.

## Two listeners

| Listener | Serves | Notes |
|---|---|---|
| HTTP, `port` (8081) | loopback only | Any non-loopback request is `308`-redirected to `https://<host>:httpsPort`. |
| HTTPS, `httpsPort` (8443) | loopback and LAN | Self-signed certificate; loopback over HTTPS takes the same direct path as loopback HTTP. |

The LAN URL shown in Settings is picked from real NICs: virtual adapters (Hyper-V, VMware, VirtualBox, WSL, Docker, Tailscale, ZeroTier, …) are excluded, then `192.168.*` is preferred over `10.*` over `172.*`. If the user's phone cannot reach the shown address, ask which subnet the phone is on instead of guessing another interface.

## Entering: ticket, then approval

1. **Ticket** — the QR code, **复制链接**, and `/ui-port-mirror/pair-link` all produce `https://<ip>:<httpsPort>/#t=<ticket>`. Fragment only: it is never sent in an HTTP request or `Referer`. Lifetime 120 s, single use, the server stores only its SHA-256.
2. **Claim** — the page posts the ticket to `/__mirror/unlock`. That creates a *pending claim* (IP, User-Agent, timestamp, 120 s lifetime); it does **not** hand out a cookie. Wrong, expired, replayed or rate-limited attempts get a 700 ms delay and per-IP limiting (8 failures per minute).
3. **Desktop approval** — the Host shows a bottom-right "有设备请求连接" card with the IP and User-Agent plus a "记住这台设备" checkbox (checked by default), and the same list appears in **设置 → 界面端口镜像 → 等待确认的设备**. The sidebar dot turns a warning color while something is pending. The device polls `/__mirror/pending?id=…` every 1.5 s and only after approval receives `set-cookie: uipm_session` (plus, when remembered, its one-time remember material).
4. **Deny / timeout** — the device stays on the pairing page; after 120 s the claim is gone and it must rescan.

The approval card lives in a `shell.overlay` slot that is click-through by default; the card itself sets `pointer-events: auto`, which is why its buttons work while the overlay does not block the app.

## Sessions

- `uipm_session`: HttpOnly, SameSite=Lax, `Secure` on TLS, 2 h. Its value is `id.expiresAt.HMAC(secret, …)`, so the proxy can validate without a lookup table.
- The proxy holds DSH's own `dsh-auth-*` cookie: on the first authenticated LAN request it completes the launch-token exchange itself and attaches that cookie to upstream requests, stripping whatever the browser sent.
- Sessions end on: idle timeout, **让所有设备失效**, disabling the mirror, re-enabling it, changing `port`/`httpsPort`/`host`/`httpsPort`/certificate files, or the Host process restarting (all sessions and tickets are in memory). Existing devices fall back to the pairing page.

## Remembered devices

Approving with **记住这台设备** (the default) makes the server generate a 32-byte secret. Only `sha256(secret + ":" + approvedAt)` reaches `devices.json`; `{secret, at}` is handed to the device once and kept in `localStorage` under `uipm.remember`.

On a later visit the device first posts `{secret, at}` to `/__mirror/remember`; success goes straight into the app, failure clears the stored value and returns to pairing. **让所有设备失效** forgets every record. The settings page shows how many devices are remembered but has no per-device removal — the only revocation is "all devices".

## Idle sessions and presence

LAN pages get `vendor/presence.js` injected. It reports only *counts*: how many `pointerdown`/`keydown`/`touchstart` events happened in the last 5 s (every 5 s, as a number) and, on request, a boolean "was anything pressed in the last 1.5 s". No keys, coordinates or text ever leave the device.

Every 20 s the server checks each session. When both the last real request and the last reported input are older than `idleMinutes`, it probes the page; a page that does not answer, or answers "not pressing", is closed. Presence traffic specifically does **not** refresh the session clock, so a tab left open with only its heartbeat still expires; ordinary `/api` and asset traffic does refresh it.

Closed sessions make the page go grey with "连接已断开" and the reason (idle / revoked / restarted / disabled) plus a "重新扫码" button. The same veil appears when the presence stream cannot reconnect for 8 s.

## Privacy and security boundaries

- Only the gate's own session cookie reaches a LAN browser; DSH's bearer cookie stays in the proxy.
- The certificate's private key and the ticket hashes live under `$DSH_HOME/plugin-data/dsh-ui-port-mirror/`; treat that directory as sensitive.
- Pairing grants **full control** of the GUI on that device. Approval is the decision point — do not approve devices the user did not ask for, and do not widen the bind address without being asked.
- `host: 0.0.0.0` on an untrusted network (hotel, café, public Wi-Fi) exposes the GUI; say so and prefer a specific LAN address when the user only needs one network.

## Windows Firewall

The plugin never adds a rule. If a phone on the same subnet cannot connect, first check the firewall: the desktop app usually has no inbound rule for these ports. Ask the user to allow it from an administrator terminal, adapting ports to the current settings:

```powershell
netsh advfirewall firewall add rule name="DSH UI Port Mirror" dir=in action=allow protocol=TCP localport=8081,8443 profile=private
```

The same limitation means "LAN works" cannot be confirmed from a machine where the rule is missing: an unauthenticated request from the same host to its own LAN IP does exercise the gate code path, but it does not prove another device can reach the port.
