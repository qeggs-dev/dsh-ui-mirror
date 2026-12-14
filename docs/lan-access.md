# LAN access, approval and idle handling

**English** | [中文](./zh/lan-access.md)

## Listen IP and ports

“Listen IP” accepts `127.0.0.1`, `localhost`, one concrete local IP, or the wildcard `0.0.0.0`.

1. Set the listen IP to `0.0.0.0` (or the concrete `192.168.x.y`) and press **Apply**.
2. The plugin opens two ports: **HTTP (default 8081, loopback only; LAN clients get a 308 redirect to HTTPS)** and **HTTPS (default 8443, self-signed certificate)**. The certificate **needs no OpenSSL or any external program**: Node's built-in `crypto` generates the RSA key, and `tls-cert.mjs` assembles an X.509 v3 certificate (SAN = every local IPv4 plus `127.0.0.1` and `localhost`, plus `DNS:localhost`) as DER and signs it. It is re-issued when the IP set changes.
   - Bring your own certificate: configure `tlsCertFile` / `tlsKeyFile` (both or neither; absolute paths or relative to the process cwd). The plugin then **stops generating** and only reads and validates the PEM pair; supplying just one is an error.

## Tickets, QR codes and three ways in

The settings page shows the **LAN address (`https://…:8443/`)**, a **QR code**, and a **Copy link** button. The link carries a ticket: `https://<ip>:8443/#t=<ticket>` — a URL fragment, so it never reaches HTTP requests or the Referer, **valid for 120 seconds and single use**.

1. **System camera** — point the phone's camera at the QR code (it opens the `#t=` link).
2. **In-page scanner** — open `https://<ip>:8443/` on the device; the page **automatically tries to open the camera** and paints the live preview (it does not scan silently), with “Open camera / Stop” controls. When the code is small or far away, **double-tap the preview to zoom 3×** (digital zoom; decoding also runs on the zoomed centre), and double-tap again to return to 1×. It unlocks automatically once aligned (built-in jsQR decoder).
3. **Copy link** — without a camera, send `https://…/#t=…` to the target device.

Notes:

- The first visit warns about the untrusted (self-signed) certificate; choose to continue. After that everything is real TLS: the page, `/api` and the WebSocket. The camera also requires accepting the certificate first (`getUserMedia` only exists in a secure context).
- Each QR code works once; **Refresh QR** invalidates the old ticket immediately.
- LAN devices that open the HTTP port are redirected to HTTPS.
- **Revoke all devices** clears every session, invalidates unused tickets, forgets every remembered device, issues a new QR code and disconnects connected devices at once.

## The desktop approves each scan

Scanning or pasting the link only **asks to connect**:

1. The device shows “Scanned — waiting for confirmation on the computer…” and polls every 1.5 seconds.
2. The desktop **pops up an “A device wants to connect” card in the bottom-right corner** (the settings page does not have to be open) with the IP, User-Agent and time, a **Remember this device** checkbox (on by default), and **Allow / Deny**. The same list appears under **Settings → UI Port Mirror → Waiting for approval**; the sidebar dot turns amber while a request waits.
3. Only after approval does the device receive `uipm_session`; a denial or 120 seconds without an answer expires the claim and the device must scan again.

**How remembering works**: on approval the server creates a 32-byte `secret` and stores only `sha256(secret + ':' + approvedAt)` in `%DSH_HOME%\plugin-data\dsh-ui-port-mirror\devices.json`; `{secret, at}` is handed to the device once and kept in its `localStorage`. The next visit to `https://<ip>:8443/` **tries that `{secret, at}` first** and enters on success; only a failure (revoked via **Revoke all devices**, browser storage cleared, another device) falls back to the scanner. Stopping/restarting the mirror or changing its port, listen IP or certificate invalidates live sessions and unused tickets but keeps remembered devices, so reopening the page signs them back in. **Revoke all devices** is the one action that forgets them.

## Idle disconnect and desensitised activity

LAN pages (only the ones behind the gate) get `presence.js`, which does three things:

- every 5 seconds it reports how many presses happened in that window — only a count, never key contents, coordinates or text;
- when the server probes, it answers only “was there a press in the last 1.5 seconds” (a boolean);
- it batches page errors (`window.onerror`, `unhandledrejection`) and failed or hung `/api` requests back to the Host for troubleshooting, without any input contents.

Every 20 seconds the server sweeps sessions: when both *last real request* and *last reported input* are older than `idleMinutes` (15 by default), it probes the page first:

- “I'm pressing” → keep the session;
- no answer, or “no”, and still no requests → **close the session**; the page receives `closed` and returns to the scanner;
- any real non-control traffic (`/api`, static assets, …) refreshes `lastSeen`, so it is never considered idle.

The presence SSE stream and its report POSTs **never** refresh `lastSeen`, so a tab that only keeps a heartbeat alive still times out.

**Disconnect state**: when a session ends (idle, revoked, mirror stopped or restarted) or the presence stream cannot reconnect within 8 seconds, the page is covered by a grey veil that says **“Disconnected”**, states the reason, and offers **Scan again**.

## Switch semantics

Turning the mirror off, turning it back on, changing the port or changing the listen IP **invalidates every session and unused ticket**: old cookies return to the scanner, old QR codes stop working. It **does not forget remembered devices**. The sidebar switch turns on with one click and off in two (the first click becomes “Confirm stop?” and can be undone within 6 seconds).
