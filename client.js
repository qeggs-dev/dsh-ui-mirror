/**
 * Client half: the Settings page for the UI port mirror. It flips the mirror
 * on/off, sets the port, and reports what the listener is doing, using host
 * theme tokens only and `/ui-port-mirror/...` on the current origin. Loaded
 * lazily by the Harness module loader; nothing is fetched until the page opens.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-ui-port-mirror',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const STATE_URL = '/ui-port-mirror/state'
    const TOKEN_URL = '/ui-port-mirror/token'
    const CONFIG_URL = '/ui-port-mirror/config'
    const EVENTS_URL = '/ui-port-mirror/events'
    const TOKEN_HEADER = 'x-dsh-ui-port-mirror'

    const EN = {
      sectionLabel: 'UI port mirror', title: 'UI port mirror',
      intro: 'Serves the same DSH interface on another local port. The link opens directly in a browser, and changes apply immediately with no restart.',
      enableLabel: 'Enable mirror', enabled: 'Enabled', stopped: 'Stopped',
      confirmStop: 'Click the switch again to stop the mirror',
      cancel: 'Cancel',
      portLabel: 'Port', applyBtn: 'Apply', saving: 'Saving…',
      hostLabel: 'Listen IP',
      httpsPortLabel: 'HTTPS port',
      wsTunnelsLabel: 'Max WS tunnels',
      wsTunnelsHint: 'Concurrent LAN WebSocket tunnels',
      tunnelsInvalid: 'Enter a whole number from 1 to 64',
      portsHint: 'HTTP port serves this machine only; LAN devices are redirected to the HTTPS port (self-signed certificate — accept the warning once).',
      copyLink: 'Copy link',
      linkCopied: 'Link copied',
      certNote: 'Self-signed certificate: the first visit warns once; choose to continue.',
      hostInvalid: 'The listen IP must be an IP address or localhost.',
      lanLabel: 'LAN address (HTTPS)',
      qrTitle: 'Scan to connect',
      qrHint: 'Each QR code is a one-time ticket (120 s). Scanning it in a session is the whole login.',
      qrAlt: 'QR code with a one-time access ticket',
      qrRefresh: 'New QR',
      revoke: 'Invalidate all devices',
      sessions: (options) => `${String(options.count)} active session(s)`,
      devices: (options) => `${String(options.count)} remembered device(s)`,
      pendingTitle: 'Waiting for approval',
      requestTitle: 'A device wants to connect',
      rememberDevice: 'Remember this device',
      approve: 'Allow',
      deny: 'Deny',
      lanLinkLabel: 'LAN link (with login token)',
      copy: 'Copy', copied: 'Copied',
      exposureWarn: 'Any device on the network that reaches this port sees the login page only; access requires scanning the one-time QR above. Invalidate all devices to close every session at once.',
      loading: 'Reading state…', loadFailed: 'Could not read state', saveFailed: 'Could not save',
      retry: 'Retry', listening: 'Listening on', open: 'Open', notListening: 'Not listening',
      portInvalid: 'The port must be an integer from 1 to 65535.',
      tokenMissing: 'No submit token was returned. Try again.',
      shortLabel: 'Port mirror', onShort: 'On', offShort: 'Off', confirmShort: 'Stop?',
      pendingShort: 'pending',
      qrHoverTitle: 'Scan to open on your phone',
      footer: 'The port binds to the loopback address only; it is released as soon as the plugin stops or is disabled.',
    }

    const ZH = {
      sectionLabel: '界面端口镜像', title: '界面端口镜像',
      intro: '在另一个本机端口上再提供同一套 DSH 界面；链接可直接在浏览器打开，改动立即生效、无需重启。',
      enableLabel: '启用镜像', enabled: '已启用', stopped: '已停止',
      confirmStop: '再点一次开关确认关闭镜像',
      cancel: '取消',
      portLabel: '端口', applyBtn: '应用', saving: '保存中…',
      hostLabel: '监听 IP',
      httpsPortLabel: 'HTTPS 端口',
      wsTunnelsLabel: '最大 WS 隧道数',
      wsTunnelsHint: '局域网 WebSocket 并发隧道',
      tunnelsInvalid: '请输入 1 到 64 之间的整数',
      portsHint: 'HTTP 端口只服务本机；局域网设备会被自动跳到 HTTPS 端口（自签名证书，首次需点“继续访问”）。',
      copyLink: '复制链接',
      linkCopied: '链接已复制',
      certNote: '自签名证书：首次打开会提示“不安全”，选择继续访问即可。',
      hostInvalid: '监听 IP 必须是 IP 地址或 localhost。',
      lanLabel: '局域网地址（HTTPS）',
      qrTitle: '扫码连接',
      qrHint: '每张二维码是一次性票据（120 秒），在会话里扫一次就等于完成登录。',
      qrAlt: '含一次性访问票据的二维码',
      qrRefresh: '刷新二维码',
      revoke: '让所有设备失效',
      sessions: (options) => `当前 ${String(options.count)} 个会话`,
      devices: (options) => `已记住 ${String(options.count)} 台设备`,
      pendingTitle: '等待确认的设备',
      requestTitle: '有设备请求连接',
      rememberDevice: '记住这台设备',
      approve: '允许',
      deny: '拒绝',
      lanLinkLabel: '局域网链接（含登录令牌）',
      copy: '复制', copied: '已复制',
      exposureWarn: '同网段的设备打开这个端口只会看到扫码页；必须扫上面的一次性二维码才能进入。要一次性关掉所有设备，点「让所有设备失效」。',
      loading: '正在读取状态…', loadFailed: '读取失败', saveFailed: '保存失败',
      retry: '重试', listening: '正在监听', open: '打开', notListening: '未监听',
      portInvalid: '端口需要是 1–65535 之间的整数。',
      tokenMissing: '没有拿到提交令牌，请重试。',
      shortLabel: '端口镜像', onShort: '开', offShort: '关', confirmShort: '确认关闭？',
      pendingShort: '待确认',
      qrHoverTitle: '扫码在手机上打开',
      footer: '端口只绑定在本机回环地址；插件停止或被禁用时端口立即释放。',
    }

    function detectLanguage() {
      try {
        return (navigator.language || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'en'
      }
    }

    /** @param {any} ctx */
    function makeTranslator(ctx) {
      let bound = null
      try {
        ctx?.locale?.register('uiPortMirror', 'en', EN)
        ctx?.locale?.register('uiPortMirror', 'zh', ZH)
        bound = ctx?.locale?.bind('uiPortMirror') ?? null
      } catch {
        bound = null
      }
      const fallback = detectLanguage() === 'zh' ? ZH : EN
      return (key, options) => {
        try {
          const value = bound?.(key)
          if (typeof value === 'string' && value !== '' && value !== key) return value
        } catch {
          // Fall through to the local dictionary.
        }
        const value = fallback[key]
        return typeof value === 'function' ? value(options ?? {}) : (value ?? key)
      }
    }

    const palette = {
      text: 'var(--dsw-alias-label-primary)', secondary: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l1)', strongBorder: 'var(--dsw-alias-border-l2)',
      base: 'var(--dsw-alias-bg-base)', surface: 'var(--dsw-alias-bg-layer-1)', surface2: 'var(--dsw-alias-bg-layer-2)',
      brand: 'var(--dsw-alias-brand-primary)', success: 'var(--dsw-alias-state-success-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)', error: 'var(--dsw-alias-state-error-primary)',
    }

    const styles = {
      page: { display: 'flex', flexDirection: 'column', gap: '14px', padding: '4px 0 24px' },
      heading: { margin: 0, fontSize: '15px', fontWeight: 600, color: palette.text },
      intro: { margin: 0, fontSize: '13px', lineHeight: 1.6, color: palette.secondary },
      label: { fontSize: '13px', color: palette.text },
      hint: { fontSize: '12px', color: palette.secondary },
      portLabel: { fontSize: '12px', color: palette.secondary },
      footer: { fontSize: '12px', lineHeight: 1.6, color: palette.secondary },
      url: { fontSize: '12px', color: palette.secondary, overflowWrap: 'anywhere' },
      link: { fontSize: '12px', color: palette.brand, textDecoration: 'underline' },
      errorText: { fontSize: '12px', lineHeight: 1.5, color: palette.error, overflowWrap: 'anywhere' },
      switchRow: { display: 'flex', alignItems: 'center', gap: '12px' },
      stack: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
      controlRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' },
      statusLine: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: palette.secondary },
      statusRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', fontSize: '12px' },
      bannerText: { flex: 1, minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
      panel: {
        display: 'flex', flexDirection: 'column', gap: '12px', padding: '12px 14px',
        border: `1px solid ${palette.border}`, borderRadius: '10px', background: palette.surface,
      },
      status: {
        display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 12px',
        border: `1px solid ${palette.border}`, borderRadius: '8px', background: palette.base,
      },
      banner: {
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', padding: '8px 10px',
        border: `1px solid ${palette.error}`, borderRadius: '8px', fontSize: '12px', color: palette.error,
      },
      input: {
        width: '84px', font: 'inherit', fontSize: '12px', color: palette.text, background: palette.surface2,
        border: `1px solid ${palette.border}`, borderRadius: '6px', padding: '4px 6px',
      },
      primary: {
        font: 'inherit', fontSize: '12px', fontWeight: 600, color: palette.brand, background: palette.surface2,
        border: `1px solid ${palette.brand}`, borderRadius: '6px', padding: '4px 12px',
      },
      quiet: {
        font: 'inherit', fontSize: '12px', color: palette.secondary, background: 'transparent',
        border: `1px solid ${palette.strongBorder}`, borderRadius: '6px', padding: '3px 10px', cursor: 'pointer',
      },
      danger: {
        font: 'inherit', fontSize: '12px', color: palette.error, background: 'transparent',
        border: `1px solid ${palette.error}`, borderRadius: '6px', padding: '3px 10px', cursor: 'pointer',
      },
      qrBox: {
        display: 'flex', gap: '14px', alignItems: 'flex-start', padding: '10px 12px',
        border: `1px solid ${palette.border}`, borderRadius: '8px', background: palette.base,
      },
      pendingRow: {
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px',
        padding: '10px 0', borderTop: `1px solid ${palette.border}`,
      },
      requestCard: {
        position: 'fixed', right: '18px', bottom: '18px', zIndex: 2147483500,
        width: '360px', maxWidth: 'calc(100vw - 36px)', padding: '12px 14px',
        display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '12px',
        background: palette.surface, border: `1px solid ${palette.strongBorder}`,
        boxShadow: '0 16px 40px rgba(0,0,0,.35)', pointerEvents: 'auto',
      },
      requestTitle: { fontSize: '13px', fontWeight: 600, color: palette.text },
      requestRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' },
      switch: {
        position: 'relative', width: '34px', height: '20px', flex: 'none', padding: 0,
        border: `1px solid ${palette.border}`, borderRadius: '10px', background: palette.surface2,
      },
      knob: (on) => ({
        position: 'absolute', top: '2px', left: on ? '16px' : '2px', width: '14px', height: '14px',
        borderRadius: '7px', background: on ? palette.brand : palette.strongBorder, transition: 'left 120ms ease',
      }),
      dot: (color) => ({ width: '6px', height: '6px', flex: 'none', borderRadius: '6px', background: color }),
    }

    function messageOf(error) {
      const text = String(error?.message ?? error ?? '').trim()
      return text === '' ? 'unknown error' : text
    }

    function detailOf(payload, response) {
      return typeof payload?.error === 'string' && payload.error !== '' ? payload.error : `HTTP ${response.status}`
    }

    function looksLikeState(value) {
      return Boolean(value) && typeof value === 'object' && typeof value.enabled === 'boolean'
    }

    async function readJson(response) {
      const text = await response.text()
      if (text === '') return {}
      try {
        return JSON.parse(text)
      } catch {
        throw new Error(`unexpected response (HTTP ${response.status})`)
      }
    }

    async function fetchState() {
      const response = await fetch(STATE_URL, { cache: 'no-store' })
      const payload = await readJson(response)
      if (!response.ok) throw new Error(detailOf(payload, response))
      if (!looksLikeState(payload)) throw new Error(`HTTP ${response.status}`)
      return payload
    }

    /**
     * Subscribe to the Host's state stream. EventSource carries the same-origin
     * session cookie, so the stream needs no token; when it is unavailable or
     * keeps failing, fall back to a slow poll so the switch never goes stale.
     * @param onState - called with every state snapshot the Host publishes.
     * @returns the unsubscribe function.
     */
    function watchState(onState) {
      const emit = (value) => {
        if (looksLikeState(value)) onState(value)
      }
      if (typeof EventSource !== 'function') {
        const interval = setInterval(() => void fetchState().then(emit, () => {}), 15000)
        return () => clearInterval(interval)
      }
      const source = new EventSource(EVENTS_URL)
      let poll = null
      const pollNow = () => {
        if (poll !== null) return
        poll = setInterval(() => void fetchState().then(emit, () => {}), 15000)
      }
      source.onmessage = (event) => {
        try {
          emit(JSON.parse(event.data))
        } catch {
          // A malformed frame is replaced by the next snapshot.
        }
      }
      source.onopen = () => {
        if (poll !== null) {
          clearInterval(poll)
          poll = null
        }
      }
      source.onerror = pollNow
      return () => {
        source.close()
        if (poll !== null) clearInterval(poll)
      }
    }

    function MirrorSwitch({ checked, disabled, pending, label, onChange }) {
      return h(
        'button',
        {
          type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, title: label,
          disabled, onClick: () => onChange(!checked),
          style: {
            ...styles.switch,
            borderColor: pending ? palette.warn : palette.border,
            opacity: disabled ? 0.55 : 1,
            cursor: disabled ? 'not-allowed' : 'pointer',
          },
        },
        h('span', { style: pending ? { ...styles.knob(checked), background: palette.warn } : styles.knob(checked) }),
      )
    }

    /**
     * Sidebar-foot toggle: the same switch as the Settings page, always one
     * click away. Off keeps the two-step confirmation, on is immediate; a 15 s
     * refresh keeps it honest when the Settings page changed the mirror.
     */
    function FooterToggle({ t, wide }) {
      const [state, setState] = useState(null)
      const [pending, setPending] = useState(false)
      const [busy, setBusy] = useState(false)
      const alive = useRef(true)
      const tokenRef = useRef('')
      const timer = useRef(null)
      const popRef = useRef(null)
      const buttonRef = useRef(null)
      const hoverTimer = useRef(null)

      /** Drop the hover QR popup, if one is open. */
      const hideQr = () => {
        if (popRef.current !== null) {
          popRef.current.remove()
          popRef.current = null
        }
      }

      /** Cancel a pending hover (pointer left before the dwell finished). */
      const cancelQr = () => {
        if (hoverTimer.current !== null) {
          clearTimeout(hoverTimer.current)
          hoverTimer.current = null
        }
        hideQr()
      }

      /**
       * Show the current one-time QR beside the button. It is appended to
       * <body> so no sidebar overflow or transform can clip it.
       */
      const showQr = () => {
        hideQr()
        if (state?.listening !== true || state?.exposed !== true) return
        const anchor = buttonRef.current
        if (anchor === null) return
        const rect = anchor.getBoundingClientRect()
        const box = document.createElement('div')
        box.setAttribute('data-uipm-qr-pop', '')
        box.style.cssText = [
          'position:fixed',
          `left:${String(Math.round(rect.right + 10))}px`,
          `bottom:${String(Math.round(window.innerHeight - rect.top + 10))}px`,
          'z-index:2147483600',
          'padding:10px',
          'border-radius:10px',
          'background:#1b1e23',
          'border:1px solid #2b2f36',
          'box-shadow:0 12px 32px rgba(0,0,0,.35)',
          'display:flex',
          'flex-direction:column',
          'gap:6px',
          'align-items:center',
          'pointer-events:none',
        ].join(';')
        const image = document.createElement('img')
        image.src = `/ui-port-mirror/qr.svg?v=${String(Date.now())}`
        image.width = 168
        image.height = 168
        image.alt = t('qrAlt')
        image.style.cssText = 'display:block;background:#fff;padding:6px;border-radius:8px'
        const caption = document.createElement('div')
        caption.textContent = t('qrHoverTitle')
        caption.style.cssText = 'font:12px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#c8ccd2'
        box.appendChild(image)
        box.appendChild(caption)
        document.body.appendChild(box)
        popRef.current = box
      }

      /**
       * Dwell for one second before showing the QR. Brushing past the button
       * must not mint tickets, and a stuck pointer must not either.
       */
      const scheduleQr = () => {
        cancelQr()
        hoverTimer.current = setTimeout(() => {
          hoverTimer.current = null
          showQr()
        }, 1000)
      }

      useEffect(() => {
        alive.current = true
        const stop = watchState((next) => {
          if (alive.current) setState(next)
        })
        void fetchState().then((next) => {
          if (alive.current) setState(next)
        }, () => {})
        return () => {
          alive.current = false
          stop()
          if (timer.current !== null) clearTimeout(timer.current)
          timer.current = null
          cancelQr()
        }
      }, [])

      const enabled = state?.enabled === true
      const listening = state?.listening === true

      const post = async (patch) => {
        setBusy(true)
        try {
          let token = tokenRef.current
          if (token === '') {
            const tokenResponse = await fetch(TOKEN_URL, { cache: 'no-store' })
            const payload = await readJson(tokenResponse)
            token = typeof payload?.token === 'string' ? payload.token : ''
            if (token === '') throw new Error('no token')
            tokenRef.current = token
          }
          const response = await fetch(CONFIG_URL, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json', [TOKEN_HEADER]: token },
            body: JSON.stringify(patch),
          })
          const payload = await readJson(response)
          if (!response.ok) {
            if (response.status === 401 || response.status === 403) tokenRef.current = ''
            throw new Error(detailOf(payload, response))
          }
          if (alive.current) setState(payload)
        } catch {
          // Stopping through this very page closes the socket; the refresh
          // timer above settles the final state either way.
          setTimeout(() => {
            if (alive.current) void fetchState().then((next) => { if (alive.current) setState(next) }, () => {})
          }, 700)
        } finally {
          if (alive.current) setBusy(false)
        }
      }

      const click = () => {
        if (busy) return
        if (enabled !== true) {
          if (timer.current !== null) clearTimeout(timer.current)
          timer.current = null
          setPending(false)
          void post({ enabled: true })
          return
        }
        if (pending !== true) {
          setPending(true)
          if (timer.current !== null) clearTimeout(timer.current)
          timer.current = setTimeout(() => {
            timer.current = null
            if (alive.current) setPending(false)
          }, 6000)
          return
        }
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = null
        setPending(false)
        void post({ enabled: false })
      }

      const pendingCount = state?.guard?.pending ?? 0
      const title = pending
        ? t('confirmStop')
        : `${t('shortLabel')} · ${enabled ? t('enabled') : t('stopped')}${pendingCount > 0 ? ` · ${t('pendingShort')} ${String(pendingCount)}` : ''}`
      const label = pending
        ? t('confirmShort')
        : wide
          ? `${t('shortLabel')} · ${enabled ? t('onShort') : t('offShort')}`
          : `${t('shortLabel')} · ${enabled ? t('onShort') : t('offShort')}`

      return h(
        'button',
        {
          type: 'button',
          title,
          ref: buttonRef,
          'aria-label': `${t('shortLabel')}: ${enabled ? t('enabled') : t('stopped')}`,
          'aria-pressed': enabled,
          onClick: click,
          onMouseEnter: scheduleQr,
          onMouseLeave: cancelQr,
          onBlur: cancelQr,
          disabled: busy,
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: wide ? 'flex-start' : 'center',
            gap: '8px',
            width: wide ? '100%' : '32px',
            height: '30px',
            padding: wide ? '0 8px' : 0,
            margin: 0,
            background: pending ? 'transparent' : 'transparent',
            border: `1px solid ${pending ? palette.warn : 'transparent'}`,
            borderRadius: '7px',
            color: pending ? palette.warn : palette.secondary,
            font: 'inherit',
            fontSize: '12px',
            lineHeight: '18px',
            cursor: busy ? 'not-allowed' : 'pointer',
            opacity: busy ? 0.6 : 1,
          },
        },
        h('span', {
          style: styles.dot(pending || pendingCount > 0 ? palette.warn : listening ? palette.success : palette.strongBorder),
        }),
        wide ? h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label) : null,
      )
    }

    /** Settings nav glyph: a screen with a scanning target, unlike the shared gear. */
    function MirrorIcon({ size }) {
      const edge = typeof size === 'number' && size > 0 ? size : 16
      return h('svg', {
        width: edge, height: edge, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('rect', { x: 2.5, y: 4, width: 19, height: 12.5, rx: 2 }),
        h('path', { d: 'M8 20h8' }),
        h('path', { d: 'M12 16.5V20' }),
        h('rect', { x: 6.5, y: 7.2, width: 3.4, height: 3.4, rx: 0.6 }),
        h('rect', { x: 14.1, y: 7.2, width: 3.4, height: 3.4, rx: 0.6 }),
        h('path', { d: 'M6.5 13.9h3.4' }),
        h('path', { d: 'M14.1 13.9h3.4' }),
        h('path', { d: 'M11.9 7.2v3.4' }),
      )
    }

    /**
     * Frame-wide popup for a device that scanned a QR and is waiting for the
     * desktop to allow it. Polls the Host directly so it works without the
     * settings panel being open.
     */
    function PendingApproval({ t }) {
      const [claims, setClaims] = useState([])
      const [remember, setRemember] = useState(true)
      const [busy, setBusy] = useState(false)
      const alive = useRef(true)
      const tokenRef = useRef('')

      useEffect(() => {
        alive.current = true
        const refresh = async () => {
          try {
            const response = await fetch('/ui-port-mirror/pending', { cache: 'no-store' })
            if (!response.ok) return
            const payload = await readJson(response)
            if (alive.current && Array.isArray(payload.pending)) setClaims(payload.pending)
          } catch {
            // The next tick retries.
          }
        }
        void refresh()
        const timer = setInterval(() => {
          void refresh()
        }, 2000)
        return () => {
          alive.current = false
          clearInterval(timer)
        }
      }, [])

      const decide = async (id, approve) => {
        if (busy) return
        setBusy(true)
        try {
          let token = tokenRef.current
          if (token === '') {
            const response = await fetch(TOKEN_URL, { cache: 'no-store' })
            const payload = await readJson(response)
            token = typeof payload?.token === 'string' ? payload.token : ''
            if (token === '') throw new Error('no token')
            tokenRef.current = token
          }
          const response = await fetch('/ui-port-mirror/pending', {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json', [TOKEN_HEADER]: token },
            body: JSON.stringify({ id, approve, remember }),
          })
          if (response.status === 403) tokenRef.current = ''
          if (alive.current) setClaims((current) => current.filter((item) => item.id !== id))
        } catch {
          // A failed decision simply leaves the claim for the next poll.
        } finally {
          if (alive.current) setBusy(false)
        }
      }

      if (typeof window !== 'undefined' && window.__UIPM_LAN === true) return null
      if (claims.length === 0) return null
      return h('div', { style: styles.requestCard },
        h('div', { style: styles.requestTitle }, t('requestTitle')),
        claims.map((item) => h('div', { key: item.id, style: styles.requestRow },
          h('div', { style: styles.stack },
            h('span', { style: styles.label }, item.ip || '?'),
            h('span', { style: styles.hint }, String(item.userAgent || '').slice(0, 70))),
          h('label', { style: styles.hint },
            h('input', {
              type: 'checkbox',
              checked: remember,
              onChange: (event) => setRemember(event.target.checked),
              style: { marginRight: '6px' },
            }),
            t('rememberDevice')),
          h('button', {
            type: 'button',
            disabled: busy,
            onClick: () => void decide(item.id, true),
            style: { ...styles.primary, cursor: 'pointer', opacity: busy ? 0.6 : 1 },
          }, t('approve')),
          h('button', {
            type: 'button',
            disabled: busy,
            onClick: () => void decide(item.id, false),
            style: { ...styles.danger, opacity: busy ? 0.6 : 1 },
          }, t('deny')))))
    }

    class Boundary extends React.Component {
      state = { error: null }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        // Keep the console useful without taking the settings panel down.
        // eslint-disable-next-line no-console
        console.error('[ui-port-mirror] settings page failed', error)
      }

      render() {
        if (this.state.error) {
          return h('div', { style: styles.errorText }, String(this.state.error.message ?? this.state.error))
        }
        return this.props.children
      }
    }

    function SettingsPage({ t }) {
      const [state, setState] = useState(null)
      const [portDraft, setPortDraft] = useState('')
      const [hostDraft, setHostDraft] = useState('')
      const [httpsDraft, setHttpsDraft] = useState('')
      const [copied, setCopied] = useState(false)
      const [loadError, setLoadError] = useState('')
      const [saveError, setSaveError] = useState('')
      const [busy, setBusy] = useState(false)
      const [pendingOff, setPendingOff] = useState(false)
      const [qrTick, setQrTick] = useState(0)
      const [pendingClaims, setPendingClaims] = useState([])
      const [deviceCount, setDeviceCount] = useState(0)
      const [rememberDevice, setRememberDevice] = useState(true)
      const alive = useRef(true)
      const busyRef = useRef(false)
      const tokenRef = useRef('')
      const pendingTimer = useRef(null)

      const load = async () => {
        setLoadError('')
        try {
          const next = await fetchState()
          if (alive.current) setState(next)
        } catch (error) {
          if (alive.current) setLoadError(messageOf(error))
        }
      }

      useEffect(() => {
        alive.current = true
        void load()
        return () => {
          alive.current = false
          if (pendingTimer.current !== null) clearTimeout(pendingTimer.current)
          pendingTimer.current = null
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      // The footer switch and this page drive the same Host state; the stream
      // keeps whichever one the user touched last visible in both.
      useEffect(() => watchState((next) => {
        if (alive.current) setState(next)
      }), [])

      const refreshPending = async () => {
        try {
          const response = await fetch('/ui-port-mirror/pending', { cache: 'no-store' })
          const payload = await readJson(response)
          if (!alive.current || !response.ok) return
          if (Array.isArray(payload.pending)) setPendingClaims(payload.pending)
          if (typeof payload.devices === 'number') setDeviceCount(payload.devices)
        } catch {
          // Keep the previous list; the next tick retries.
        }
      }

      useEffect(() => {
        void refreshPending()
        const timer = setInterval(() => {
          void refreshPending()
        }, 2000)
        return () => clearInterval(timer)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      const decide = (id, approve) => {
        void postSettings('/ui-port-mirror/pending', () => {
          void refreshPending()
        }, { id, approve, remember: rememberDevice })
      }

      // Keep the shown QR alive: tickets expire after 120 s, so re-request the
      // image periodically; the endpoint only mints a new ticket when the old
      // one expired or was redeemed.
      useEffect(() => {
        const timer = setInterval(() => {
          if (alive.current) setQrTick((value) => value + 1)
        }, 30000)
        return () => clearInterval(timer)
      }, [])

      const statePort = typeof state?.port === 'number' ? state.port : null
      useEffect(() => {
        if (statePort !== null) setPortDraft(String(statePort))
      }, [statePort])

      const stateHost = typeof state?.host === 'string' ? state.host : null
      useEffect(() => {
        if (stateHost !== null) setHostDraft(stateHost)
      }, [stateHost])

      const stateHttps = typeof state?.httpsPort === 'number' ? state.httpsPort : null
      useEffect(() => {
        if (stateHttps !== null) setHttpsDraft(String(stateHttps))
      }, [stateHttps])

      const stateTunnels = typeof state?.ws?.max === 'number' ? state.ws.max : null
      const [tunnelDraft, setTunnelDraft] = useState('')
      useEffect(() => {
        if (stateTunnels !== null) setTunnelDraft(String(stateTunnels))
      }, [stateTunnels])
      const commitTunnels = () => {
        const value = Number(tunnelDraft)
        if (!Number.isInteger(value) || value < 1 || value > 64) {
          setSaveError(t('tunnelsInvalid'))
          return
        }
        void apply({ maxWsTunnels: value })
      }

      // The token is fetched lazily: reading the page never asks for write
      // credentials. A rejected token is dropped so the next attempt refreshes it.
      const apply = async (patch) => {
        if (busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setSaveError('')
        try {
          let token = tokenRef.current
          if (!token) {
            const tokenResponse = await fetch(TOKEN_URL, { cache: 'no-store' })
            if (!tokenResponse.ok) throw new Error(`HTTP ${tokenResponse.status}`)
            const tokenPayload = await readJson(tokenResponse)
            token = typeof tokenPayload?.token === 'string' ? tokenPayload.token : ''
            if (token === '') throw new Error(t('tokenMissing'))
            tokenRef.current = token
          }
          if (!alive.current) return
          const response = await fetch(CONFIG_URL, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json', [TOKEN_HEADER]: token },
            body: JSON.stringify(patch),
          })
          const payload = await readJson(response)
          if (!response.ok) {
            if (response.status === 401 || response.status === 403) tokenRef.current = ''
            throw new Error(detailOf(payload, response))
          }
          if (!alive.current) return
          if (looksLikeState(payload)) setState(payload)
          try {
            const fresh = await fetchState()
            if (alive.current) setState(fresh)
          } catch {
            // The POST answer already updated the page; a failed refetch is not fatal.
          }
        } catch (error) {
          if (!alive.current) return
          // When this page is open through the mirror, stopping the mirror (or
          // moving its port) closes the socket that carries this very request,
          // so a network error can still mean the change landed. Give the host
          // a moment, then trust the state endpoint over the broken response.
          try {
            await new Promise((resolve) => setTimeout(resolve, 600))
            const fresh = await fetchState()
            if (!alive.current) return
            setState(fresh)
            const settled = Object.entries(patch).every(([key, value]) => fresh[key] === value)
            if (settled) {
              setSaveError('')
              return
            }
          } catch {
            // The host is unreachable for real; report the original failure.
          }
          if (alive.current) setSaveError(`${t('saveFailed')}: ${messageOf(error)}`)
        } finally {
          busyRef.current = false
          if (alive.current) setBusy(false)
        }
      }

      const commitPort = () => {
        if (busyRef.current) return
        const raw = portDraft.trim()
        const value = Number(raw)
        if (raw === '' || !Number.isInteger(value) || value < 1 || value > 65535) {
          setSaveError(t('portInvalid'))
          return
        }
        void apply({ port: value })
      }

      const commitHost = () => {
        if (busyRef.current) return
        const raw = hostDraft.trim()
        if (raw === '' || /[\s/]/.test(raw) || (raw !== 'localhost' && raw.includes('.') === false && raw.includes(':') === false)) {
          setSaveError(t('hostInvalid'))
          return
        }
        void apply({ host: raw })
      }

      const commitHttps = () => {
        if (busyRef.current) return
        const value = Number(httpsDraft.trim())
        if (!Number.isInteger(value) || value < 1 || value > 65535) {
          setSaveError(t('portInvalid'))
          return
        }
        void apply({ httpsPort: value })
      }

      /** POST one settings-only action with the page token, then refresh state. */
      const postSettings = async (path, after, body) => {
        if (busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setSaveError('')
        try {
          let token = tokenRef.current
          if (token === '') {
            const tokenResponse = await fetch(TOKEN_URL, { cache: 'no-store' })
            const tokenPayload = await readJson(tokenResponse)
            token = typeof tokenPayload?.token === 'string' ? tokenPayload.token : ''
            if (token === '') throw new Error(t('tokenMissing'))
            tokenRef.current = token
          }
          const response = await fetch(path, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json', [TOKEN_HEADER]: token },
            body: JSON.stringify(body ?? {}),
          })
          const payload = await readJson(response)
          if (!response.ok) {
            if (response.status === 401 || response.status === 403) tokenRef.current = ''
            throw new Error(detailOf(payload, response))
          }
          if (alive.current) {
            if (looksLikeState(payload)) setState(payload)
            after?.()
            void fetchState().then((next) => {
              if (alive.current) setState(next)
            }, () => {})
          }
        } catch (error) {
          if (alive.current) setSaveError(`${t('saveFailed')}: ${messageOf(error)}`)
        } finally {
          busyRef.current = false
          if (alive.current) setBusy(false)
        }
      }

      const cancelStop = () => {
        if (pendingTimer.current !== null) clearTimeout(pendingTimer.current)
        pendingTimer.current = null
        setPendingOff(false)
      }

      // Turning the server off is the destructive direction, so it is a
      // deliberate two-step: the first click arms the switch for 6 seconds
      // (and can be cancelled), the second click within that window stops the
      // mirror. Turning it back on is immediate.
      const toggleServer = (next) => {
        if (busyRef.current) return
        if (next) {
          cancelStop()
          void apply({ enabled: true })
          return
        }
        if (pendingOff !== true) {
          setPendingOff(true)
          if (pendingTimer.current !== null) clearTimeout(pendingTimer.current)
          pendingTimer.current = setTimeout(() => {
            pendingTimer.current = null
            if (alive.current) setPendingOff(false)
          }, 6000)
          return
        }
        cancelStop()
        void apply({ enabled: false })
      }

      const enabled = state?.enabled === true
      const listening = state?.listening === true
      const urlText = statePort === null ? '' : `http://127.0.0.1:${statePort}/`
      const openUrl = typeof state?.url === 'string' && state.url !== '' ? state.url : urlText

      const banner = loadError
        ? h('div', { style: styles.banner },
            h('span', { style: styles.bannerText }, `${t('loadFailed')}: ${loadError}`),
            h('button', { type: 'button', onClick: () => void load(), style: styles.quiet }, t('retry')))
        : null

      const panel = state
        ? h('div', { style: styles.panel },
            h('div', { style: styles.switchRow },
              h(MirrorSwitch, {
                checked: enabled, disabled: busy, pending: pendingOff, label: t('enableLabel'),
                onChange: toggleServer,
              }),
              h('div', { style: styles.stack },
                h('span', { style: styles.label }, t('enableLabel')),
                h('span', { style: styles.statusLine },
                  h('span', { style: styles.dot(enabled ? palette.success : palette.strongBorder) }),
                  enabled ? t('enabled') : t('stopped')),
                pendingOff
                  ? h('span', { style: { ...styles.statusLine, color: palette.warn } },
                      t('confirmStop'),
                      h('button', {
                        type: 'button',
                        onClick: cancelStop,
                        style: { ...styles.quiet, marginLeft: '6px', padding: '1px 8px' },
                      }, t('cancel')))
                  : null)),
            h('div', { style: styles.controlRow },
              h('span', { style: styles.portLabel }, t('portLabel')),
              h('input', {
                type: 'text', inputMode: 'numeric', value: portDraft, disabled: busy,
                placeholder: '8081', 'aria-label': t('portLabel'),
                onChange: (event) => setPortDraft(event.target.value.replace(/[^0-9]/g, '').slice(0, 5)),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitPort()
                  }
                },
                style: { ...styles.input, opacity: busy ? 0.6 : 1 },
              }),
              h('button', {
                type: 'button', onClick: commitPort, disabled: busy,
                style: { ...styles.primary, opacity: busy ? 0.55 : 1, cursor: busy ? 'not-allowed' : 'pointer' },
              }, t('applyBtn')),
              busy ? h('span', { style: styles.hint }, t('saving')) : null),
            h('div', { style: styles.controlRow },
              h('span', { style: styles.portLabel }, t('hostLabel')),
              h('input', {
                type: 'text', value: hostDraft, disabled: busy,
                placeholder: '127.0.0.1', 'aria-label': t('hostLabel'),
                onChange: (event) => setHostDraft(event.target.value.trim()),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitHost()
                  }
                },
                style: { ...styles.input, width: '132px', opacity: busy ? 0.6 : 1 },
              }),
              h('button', {
                type: 'button', onClick: commitHost, disabled: busy,
                style: { ...styles.quiet, padding: '4px 10px', opacity: busy ? 0.55 : 1 },
              }, t('applyBtn')),
              h('span', { style: styles.hint }, '127.0.0.1 · 0.0.0.0 · 192.168.x.x'),
              h('span', { style: styles.portLabel, marginLeft: '8px' }, t('httpsPortLabel')),
              h('input', {
                type: 'text', inputMode: 'numeric', value: httpsDraft, disabled: busy,
                placeholder: '8443', 'aria-label': t('httpsPortLabel'),
                onChange: (event) => setHttpsDraft(event.target.value.replace(/[^0-9]/g, '').slice(0, 5)),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitHttps()
                  }
                },
                style: { ...styles.input, width: '70px', opacity: busy ? 0.6 : 1 },
              }),
              h('button', {
                type: 'button', onClick: commitHttps, disabled: busy,
                style: { ...styles.quiet, padding: '4px 10px', opacity: busy ? 0.55 : 1 },
              }, t('applyBtn'))),
            h('div', { style: styles.controlRow },
              h('span', { style: styles.portLabel }, t('wsTunnelsLabel')),
              h('input', {
                type: 'text', inputMode: 'numeric', value: tunnelDraft, disabled: busy,
                placeholder: '8', 'aria-label': t('wsTunnelsLabel'),
                onChange: (event) => setTunnelDraft(event.target.value.replace(/[^0-9]/g, '').slice(0, 2)),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitTunnels()
                  }
                },
                style: { ...styles.input, width: '60px', opacity: busy ? 0.6 : 1 },
              }),
              h('button', {
                type: 'button', onClick: commitTunnels, disabled: busy,
                style: { ...styles.quiet, padding: '4px 10px', opacity: busy ? 0.55 : 1 },
              }, t('applyBtn')),
              h('span', { style: styles.hint }, t('wsTunnelsHint') + ' · ' + String(state?.ws?.active ?? 0) + ' / ' + String(state?.ws?.max ?? 8))),
            h('div', { style: styles.hint }, t('portsHint')))
        : null

      const copyPairLink = async () => {
        try {
          const response = await fetch('/ui-port-mirror/pair-link', { cache: 'no-store' })
          const payload = await readJson(response)
          if (!response.ok || typeof payload?.url !== 'string') throw new Error(detailOf(payload, response))
          try {
            await navigator.clipboard.writeText(payload.url)
          } catch {
            const area = document.createElement('textarea')
            area.value = payload.url
            area.style.position = 'fixed'
            area.style.opacity = '0'
            document.body.appendChild(area)
            area.select()
            document.execCommand('copy')
            area.remove()
          }
          setCopied(true)
          setTimeout(() => {
            if (alive.current) setCopied(false)
          }, 1500)
        } catch (error) {
          if (alive.current) setSaveError(`${t('saveFailed')}: ${messageOf(error)}`)
        }
      }

      const copyText = async (text) => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(true)
          setTimeout(() => {
            if (alive.current) setCopied(false)
          }, 1500)
        } catch {
          setSaveError('复制失败，请手动选中链接')
        }
      }

      const statusBlock = state
        ? h('div', { style: styles.status },
            h('div', { style: styles.statusRow },
              h('span', { style: styles.dot(listening ? palette.success : palette.warn) }),
              h('span', { style: listening ? styles.label : styles.hint },
                listening ? t('listening') : t('notListening')),
              listening && urlText !== '' ? h('code', { style: styles.url }, urlText) : null,
              listening && openUrl !== ''
                ? h('a', { href: openUrl, target: '_blank', rel: 'noreferrer', style: styles.link }, t('open'))
                : null),
            typeof state.lanUrl === 'string' && state.lanUrl !== ''
              ? h('div', { style: styles.statusRow },
                  h('span', { style: styles.portLabel }, t('lanLabel')),
                  h('code', { style: styles.url }, state.lanUrl))
              : null,
            state.exposed === true && state.listening === true
              ? h('div', { style: styles.qrBox },
                  h('img', {
                    src: `/ui-port-mirror/qr.svg?v=${String(state.guard?.ticketExpiresAt ?? 0)}-${String(qrTick)}`,
                    alt: t('qrAlt'),
                    width: 172,
                    height: 172,
                    style: { flex: 'none', background: '#fff', borderRadius: '8px', padding: '6px', imageRendering: 'pixelated' },
                  }),
                  h('div', { style: styles.stack },
                    h('span', { style: styles.label }, t('qrTitle')),
                    h('span', { style: styles.hint }, t('qrHint')),
                    h('div', { style: styles.controlRow },
                      h('button', {
                        type: 'button',
                        disabled: busy,
                        onClick: () => { setQrTick((value) => value + 1); void postSettings('/ui-port-mirror/ticket') },
                        style: { ...styles.quiet, padding: '3px 10px', opacity: busy ? 0.55 : 1 },
                      }, t('qrRefresh')),
                      h('button', {
                        type: 'button',
                        disabled: busy,
                        onClick: () => void copyPairLink(),
                        style: { ...styles.quiet, padding: '3px 10px', opacity: busy ? 0.55 : 1 },
                      }, copied ? t('linkCopied') : t('copyLink')),
                      h('button', {
                        type: 'button',
                        disabled: busy,
                        onClick: () => void postSettings('/ui-port-mirror/revoke', () => setQrTick((value) => value + 1)),
                        style: { ...styles.danger, opacity: busy ? 0.55 : 1 },
                      }, t('revoke'))),
                    h('span', { style: styles.hint }, t('sessions', { count: state.guard?.sessions ?? 0 })),
                    h('span', { style: styles.hint }, t('devices', { count: state.guard?.devices ?? 0 })),
                    h('span', { style: styles.hint }, t('certNote'))))
              : null,
            state.exposed === true
              ? h('div', { style: { ...styles.errorText, color: palette.warn } }, t('exposureWarn'))
              : null,
            !listening && typeof state.error === 'string' && state.error !== ''
              ? h('div', { style: styles.errorText }, state.error)
              : null)
        : null

      const pendingBlock = state?.exposed === true && pendingClaims.length > 0
        ? h('div', { style: styles.panel },
            h('span', { style: styles.label }, t('pendingTitle')),
            pendingClaims.map((item) => h('div', { key: item.id, style: styles.pendingRow },
              h('div', { style: styles.stack },
                h('span', { style: styles.label }, item.ip || '?'),
                h('span', { style: styles.hint }, String(item.userAgent || '').slice(0, 90)),
                h('span', { style: styles.hint }, new Date(item.createdAt).toLocaleTimeString())),
              h('label', { style: styles.hint },
                h('input', {
                  type: 'checkbox',
                  checked: rememberDevice,
                  onChange: (event) => setRememberDevice(event.target.checked),
                  style: { marginRight: '6px' },
                }),
                t('rememberDevice')),
              h('button', {
                type: 'button',
                onClick: () => decide(item.id, true),
                style: { ...styles.primary, cursor: 'pointer' },
              }, t('approve')),
              h('button', {
                type: 'button',
                onClick: () => decide(item.id, false),
                style: styles.danger,
              }, t('deny')))))
        : null

      return h('div', { style: styles.page },
        h('h2', { style: styles.heading }, t('title')),
        h('p', { style: styles.intro }, t('intro')),
        banner,
        !state && !loadError ? h('div', { style: styles.footer }, t('loading')) : null,
        panel,
        pendingBlock,
        statusBlock,
        saveError ? h('div', { style: styles.errorText }, saveError) : null,
        h('div', { style: styles.footer }, t('footer')))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = makeTranslator(ctx)
        const Page = (ownerProps) => h(Boundary, null, h(SettingsPage, { ...ownerProps, t }))
        const Toggle = (ownerProps) => h(FooterToggle, { ...ownerProps, t })
        const Request = (ownerProps) => h(PendingApproval, { ...ownerProps, t })
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            { name: 'shell.overlay', id: 'ui-port-mirror-request', order: 30, label: () => t('requestTitle') },
            Request,
          ),
        )
        ctx.slots.inject('sidebar.footer.action', () =>
          ctx.slots.register(
            { name: 'sidebar.footer.action', id: 'ui-port-mirror', order: 10, label: () => t('shortLabel') },
            Toggle,
          ),
        )
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'ui-port-mirror', order: 17, label: () => t('sectionLabel') },
            Page,
          ),
        )
        // A distinct nav glyph: the default settings icon is shared by every
        // section without its own, and this one reads as "screen + pairing".
        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register(
            { name: 'settings.section.icon', id: 'ui-port-mirror', order: 17, label: () => t('sectionLabel') },
            MirrorIcon,
          ),
        )
      },
    }
  },
})


