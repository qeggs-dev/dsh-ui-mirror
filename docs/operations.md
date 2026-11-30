# Configuration and troubleshooting

**English** | [中文](./zh/operations.md)

## Settings page

**Settings → UI Port Mirror** contains:

| Field | Meaning |
|---|---|
| Enable | the mirror listener master switch (same as the sidebar switch) |
| Port | the plain HTTP port, loopback only (default 8081) |
| Listen IP | `127.0.0.1`, `localhost`, a concrete local IP, or `0.0.0.0` |
| HTTPS port | the self-signed TLS port, used by LAN clients (default 8443) |
| Max WS tunnels | concurrent LAN WebSocket upgrades (1–64, default 8) |
| Waiting for approval | pending connection claims with Allow / Deny and the remember toggle |

Port and listen-IP changes release the old listener and rebuild it; the other fields apply without a restart. The page and the sidebar share one Host state over the **SSE stream `/ui-port-mirror/events`**, with automatic reconnect (15-second polling only when `EventSource` is unavailable).

## Config keys

State lives in `$DSH_HOME/plugin-data/dsh-ui-port-mirror.json`; the bundle's `cordis.patch.yml` holds the initial values.

| Key | Default | Notes |
|---|---|---|
| `enabled` | `true` | listener on/off |
| `port` | `8081` | HTTP port |
| `httpsPort` | `8443` | HTTPS port |
| `host` | `127.0.0.1` | listen IP |
| `idleMinutes` | `15` | idle session timeout (1–1440) |
| `maxWsTunnels` | `8` | concurrent LAN WebSocket tunnels (1–64); extra upgrades get a 503 |
| `tlsCertFile` / `tlsKeyFile` | empty | optional PEM pair; both or neither, otherwise the plugin errors |

The WebSocket cap only limits **concurrent LAN upgrades**. A single page keeps one mux, so raising it does not make one page faster.

## Troubleshooting

### `GET /ui-port-mirror/traffic`

The proxy keeps the last 80 LAN API requests and WebSocket upgrades in memory: method, path, upstream status, the browser's `Origin` / `Sec-Fetch-Site`, and a flag when an `/api` call came back as HTML (a sign that the upstream cookie was rejected). Read it on the local machine; it clears when the plugin restarts.

### `GET /ui-port-mirror/client-errors`

Errors reported by the injected `presence.js`: `window.onerror`, `unhandledrejection`, failed or hung `/api` fetches, `result.ok === false` RPC answers, and visible-text snapshots at 9 s and 25 s after load. Only the last 50 are kept, and no input contents are ever sent.

### `/__mirror/diag`

An in-page self-test served by the mirror. Open `https://<ip>:8443/__mirror/diag` **after entering the app once** (it needs the session cookie): it runs `settings/describe`, `session/modelCatalog` and `agentPresets/list` from the browser, prints the status codes and the start of each response, and reports whether the mux WebSocket opens.

### “The proxy has not obtained the DSH session yet”

The mirror could not exchange its launch token for a `dsh-auth` cookie. It retries on the next request; if it persists, the Host origin may have moved (the plugin reads `webServer.getOrigin()` per request, so this should self-heal) or the DSH listener is not ready.

### Another device cannot connect

Usually the Windows firewall: allow the ports once from an elevated PowerShell.

```powershell
netsh advfirewall firewall add rule name="DSH UI Port Mirror" dir=in action=allow protocol=TCP localport=8081,8443 profile=private
```

### A port is already in use

The settings page shows the error and the host keeps running; pick another port and press **Apply**.

### Loopback becomes unreachable after binding a concrete IP

That is expected: binding `192.168.x.y` leaves nothing on `127.0.0.1`. Use `0.0.0.0` if you need both.

### LAN lists stay empty or never finish loading

Check `traffic` first: if API calls succeed but the page is stuck, the browser may be hitting a connection limit. The TLS listener uses HTTP/2 for this reason; confirm the browser negotiated it (`nextHopProtocol` is `h2`). If it did not, the certificate warning may not have been accepted on that page.
