# Verification

Checks that need nothing but the machine running DSH. Replace `8081`/`8443` if the profile uses other ports, and read the ports from `state` first when they may have been changed in the UI.

## 1. The plugin is mounted and listening

```powershell
Invoke-RestMethod http://127.0.0.1:8081/ui-port-mirror/state | ConvertTo-Json -Depth 4
```

Expected keys and values:

| Field | Expected |
|---|---|
| `enabled` | `true` |
| `listening` | `true` |
| `port` / `httpsPort` | `8081` / `8443` (or the profile's values) |
| `host` | `127.0.0.1` by default |
| `url` | `http://127.0.0.1:8081/` |
| `error` / `httpsError` | absent |
| `tls` | `false` on a loopback-only bind, `true` once `host` is exposed |
| `tlsSource` | `generated` (or `files` when `tlsCertFile`/`tlsKeyFile` are set) |
| `guard` | present only once the LAN gate exists (`sessions`, `pending`, `devices`, `ticketExpiresAt`) |
| `tokenExchange` | `true` — `false` means the Host's `connection` service could not be read, and loopback logins would stop working |

The same endpoint answers on the real GUI port. A `404` means the plugin's Host row never applied (row id `ui-port-mirror`); check `plugin_manager` `list_bundles` for the row, then restart.

## 2. Loopback login exchange

```powershell
curl.exe -sI http://127.0.0.1:8081/
```

Expected: `HTTP/1.1 303` with a `location` carrying `?token=…`, then the app HTML (`200`) when that URL is followed with a cookie jar. A `200` immediately means a DSH cookie was already present; a `401` with no redirect means `tokenExchange` is false — report it rather than working around it.

## 3. What the user sees

- **Settings** has a "界面端口镜像" section (order 17) with URL, ports, bind address, idle minutes, LAN card, QR code and **复制链接**.
- The **sidebar footer**, next to Settings, carries the toggle; hovering it for 1 s while the mirror is exposed pops the current QR code, and closing needs the second click.
- **No extra browser tab or server is required**: the mirror URL is the same app.

Live registration can be inspected without the UI through `cordis_inspect_query` on the Client slots (`settings.section`, `sidebar.footer.action`, `shell.overlay`); an occupant for `ui-port-mirror`/`ui-port-mirror-request` shows the Client half loaded.

## 4. LAN path from one machine

With `host: 0.0.0.0`, request the machine's own LAN address (not `127.0.0.1`) so the request arrives from a non-loopback address and the gate runs:

```powershell
# find the address the plugin picked (same selection rule as the settings page)
(Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -like '192.168.*' -or $_.IPAddress -like '10.*' }).IPAddress
```

- Plain HTTP to that IP and port: expect `308` to `https://<ip>:8443/<path>`.
- HTTPS without a session (self-signed, so skip verification): expect the pairing/shell page (`200`), never a `?token=` redirect — a token in that response would mean a leak.
- `/ui-port-mirror/ticket`, `/pair-link`, `/qr.svg`, `/revoke` are loopback-only and answer `403` when reached through the mirror from a LAN address.
- A ticket obtained from settings, then used twice, must succeed once and be refused the second time.
- After **让所有设备失效**, the old session cookie returns to the shell page and previously remembered devices fail `/__mirror/remember`.

## 5. Lifecycle expectations

- Toggling the mirror off releases the port immediately (`Test-NetConnection 127.0.0.1 -Port 8081` fails); toggling on restores it.
- Changing the port, bind address or certificate restarts the listeners and revokes sessions and tickets.
- Disabling or removing the plugin row releases the port without a restart; the Client entries only disappear after the bundle unloads/restarts.
- A port already taken is reported as `error: port … is already in use` and must not crash the Host.

## What this does not prove

- That a *different* device can reach the port: that needs the Windows firewall rule and a real second device.
- That the user's browser renders the settings/QR as intended: `capture_screen`/screenshots are the only evidence for that.
- Anything on another DSH release: the package was verified on 0.2.2-rc.3; a different version may have moved `webServer`, `connection`, or the slot names, and the plugin would then stay idle (it logs `the web listener has no origin yet` and serves nothing).
