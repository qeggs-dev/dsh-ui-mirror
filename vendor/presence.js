/**
 * Desensitized activity reporter and disconnect veil for the mirror page.
 *
 * It never looks at what the user typed or clicked: it counts presses and
 * reports only (a) how many presses happened since the last report and (b)
 * whether one happened in the last 1.5 seconds when the Host asks. The Host
 * uses that single boolean to decide whether an idle session may be closed.
 *
 * When the session ends (idle, revoked, mirror restarted) or the stream cannot
 * reconnect, the page is greyed out and says so instead of silently dying.
 */
;(function () {
  'use strict'

  var REASONS = {
    idle: '长时间没有操作，会话已关闭。',
    revoked: '主界面让所有设备失效。',
    restarted: '端口镜像已重新启动。',
    disabled: '端口镜像已关闭。',
  }

  var presses = 0
  var lastInput = 0
  var veil = null
  var veilDetail = null
  var ended = false
  var downTimer = null

  function note() {
    presses += 1
    lastInput = Date.now()
  }

  for (var index = 0; index < 3; index += 1) {
    window.addEventListener(['pointerdown', 'keydown', 'touchstart'][index], note, { passive: true, capture: true })
  }

  function buildVeil() {
    if (veil !== null) return veil
    veil = document.createElement('div')
    veil.setAttribute('data-uipm-disconnected', '')
    veil.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:2147483647',
      'background:rgba(12,14,17,.62)', 'backdrop-filter:grayscale(.85) blur(1.5px)',
      'display:flex', 'align-items:center', 'justify-content:center',
      'font:14px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif',
    ].join(';')
    var card = document.createElement('div')
    card.style.cssText = [
      'max-width:340px', 'padding:22px 26px', 'border-radius:14px',
      'background:#1b1e23', 'color:#e6e8eb', 'text-align:center',
      'box-shadow:0 18px 48px rgba(0,0,0,.45)', 'border:1px solid #2b2f36',
    ].join(';')
    var title = document.createElement('div')
    title.textContent = '连接已断开'
    title.style.cssText = 'font-size:16px;font-weight:600;margin-bottom:6px'
    veilDetail = document.createElement('div')
    veilDetail.style.cssText = 'color:#a8adb6;margin-bottom:16px'
    var button = document.createElement('button')
    button.type = 'button'
    button.textContent = '重新扫码'
    button.style.cssText = [
      'font:inherit', 'color:#e6e8eb', 'background:#23262c', 'border:1px solid #3a3f47',
      'border-radius:8px', 'padding:8px 18px', 'cursor:pointer',
    ].join(';')
    button.addEventListener('click', function () { location.replace('/') })
    card.appendChild(title)
    card.appendChild(veilDetail)
    card.appendChild(button)
    veil.appendChild(card)
    if (document.body === null) return veil
    document.body.appendChild(veil)
    return veil
  }

  function showVeil(reason) {
    ended = true
    buildVeil()
    veilDetail.textContent = reason
    veil.style.display = 'flex'
  }

  function hideVeil() {
    if (veil !== null) veil.style.display = 'none'
  }

  function report(body) {
    return fetch('/__mirror/presence', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    }).catch(function () {})
  }

  // Page errors are the only way to see why a LAN client misbehaves without a
  // console, so forward them in batches; the message body never contains input.
  var errorQueue = []
  var errorTimer = null

  function flushErrors() {
    errorTimer = null
    if (errorQueue.length === 0) return
    var batch = errorQueue.splice(0, 20)
    var payload = JSON.stringify({ errors: batch })
    try {
      if (navigator.sendBeacon !== undefined) {
        navigator.sendBeacon('/__mirror/errors', new Blob([payload], { type: 'application/json' }))
        return
      }
    } catch (error) {
      // Fall through to fetch.
    }
    fetch('/__mirror/errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
      cache: 'no-store',
    }).catch(function () {})
  }

  function recordError(entry) {
    if (errorQueue.length >= 40) return
    errorQueue.push(entry)
    if (errorTimer === null) errorTimer = setTimeout(flushErrors, 2000)
  }

  window.addEventListener('error', function (event) {
    recordError({
      type: 'error',
      message: String(event.message || ''),
      source: String(event.filename || ''),
      line: event.lineno || 0,
      stack: event.error && event.error.stack ? String(event.error.stack).slice(0, 800) : '',
    })
  })
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason
    recordError({
      type: 'rejection',
      message: String(reason && reason.message ? reason.message : reason),
      stack: reason && reason.stack ? String(reason.stack).slice(0, 800) : '',
    })
  })
  window.addEventListener('pagehide', flushErrors)

  // Watch the app's own API traffic: a rejected RPC or a hung request is
  // invisible from the Host otherwise.
  var nativeFetch = window.fetch

  function describeBody(text) {
    var trimmed = String(text || '').slice(0, 300)
    return trimmed
  }

  var RETRY_DELAYS = [400, 900]

  function retryable(error) {
    if (error === null || error === undefined) return false
    var name = String(error.name || '')
    var message = String(error.message || '')
    return name === 'NetworkError' || name === 'TypeError' || /network|failed to fetch|abort/i.test(message)
  }

  function resendable(args) {
    var init = args[1]
    if (!init) return true
    var body = init.body
    return body === undefined || body === null || typeof body === 'string'
  }

  function request(attempt, args) {
    return nativeFetch.apply(window, args).catch(function (error) {
      var first = args[0]
      var url = String(typeof first === 'string' ? first : first && first.url ? first.url : '')
      if (url.indexOf('/api/') !== -1 && attempt < RETRY_DELAYS.length && retryable(error) && resendable(args)) {
        return new Promise(function (resolve) { setTimeout(resolve, RETRY_DELAYS[attempt]) }).then(function () {
          return request(attempt + 1, args)
        })
      }
      throw error
    })
  }

  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : input && input.url ? input.url : ''
      var args = Array.prototype.slice.call(arguments)
      var promise = request(0, args)
      if (url.indexOf('/api/') !== -1) {
        var settled = false
        var timer = setTimeout(function () {
          if (!settled) recordError({ type: 'fetch-hung', message: url + ' did not settle within 10s', source: '', line: 0, stack: '' })
        }, 10000)
        promise.then(function (response) {
          settled = true
          clearTimeout(timer)
          response.clone().text().then(function (text) {
            if (response.status === 401) {
              recordError({ type: 'unauthorized', message: url, source: '', line: 0, stack: '' })
              showVeil('会话已失效，请重新扫码。')
              return
            }
            if (response.status >= 400) {
              recordError({ type: 'fetch', message: url + ' -> ' + response.status + ' ' + describeBody(text), source: '', line: 0, stack: '' })
              return
            }
            try {
              var parsed = JSON.parse(text)
              if (parsed && parsed.result && parsed.result.ok === false) {
                recordError({ type: 'rpc', message: url + ' -> ok:false ' + describeBody(JSON.stringify(parsed.result.error)), source: '', line: 0, stack: '' })
              }
            } catch (error) {
              // Not JSON: nothing to judge.
            }
          }).catch(function () {})
        }).catch(function (error) {
          settled = true
          clearTimeout(timer)
          recordError({ type: 'fetch-error', message: url + ' -> ' + String(error && error.message ? error.message : error), source: '', line: 0, stack: '' })
        })
      }
      return promise
    }
  }

  // Snapshot the WebSocket handshake results the app produced.
  setTimeout(function () {
    try {
      var entries = performance.getEntriesByType('resource')
      var sockets = entries.filter(function (entry) { return entry.name.indexOf('/api/remote.mux') !== -1 })
      if (sockets.length > 0) {
        recordError({ type: 'ws', message: 'entries=' + sockets.length + ' last=' + (sockets[sockets.length - 1].responseStatus || 'n/a'), source: '', line: 0, stack: '' })
      }
    } catch (error) {
      // Ignore.
    }
  }, 6000)

  // Two visible-text snapshots: what the page actually shows 9s and 25s after
  // load, which is the only way to see a phone's rendering from the Host.
  function snapshot(delay) {
    setTimeout(function () {
      try {
        var text = document.body && document.body.innerText ? document.body.innerText : ''
        recordError({
          type: 'snapshot',
          message: String(text).replace(/\s+/g, ' ').slice(0, 1200),
          source: location.pathname + ' | ' + document.title,
          line: 0,
          stack: '',
        })
      } catch (error) {
        // Ignore.
      }
    }, delay)
  }
  snapshot(9000)
  snapshot(25000)

  // The app defers some refreshes (model catalog, session list) to a
  // visibility/focus change. A phone that opens the page straight from the
  // address bar may never see one, which leaves the UI on "refreshing…"
  // until the user switches away and back. Poke the same events once the
  // document is ready; handlers cannot tell a synthetic event from a real one.
  function poke() {
    try {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('pageshow'))
      window.dispatchEvent(new Event('resize'))
      document.dispatchEvent(new Event('visibilitychange'))
    } catch (error) {
      // Ignore.
    }
  }
  function pokeIfStuck(stuckAt) {
    setTimeout(function () {
      var text = document.body && document.body.innerText ? document.body.innerText : ''
      if (text.indexOf('刷新') !== -1 || text.indexOf('加载') !== -1) poke()
    }, stuckAt)
  }
  setTimeout(poke, 1500)
  setTimeout(poke, 4000)
  pokeIfStuck(10000)
  pokeIfStuck(16000)

  // First LAN loads can finish before the client modules have registered their
  // stream handlers, so the mux's first ready frame reaches nobody and every
  // catalog stays on "refreshing". Closing that socket once forces the client's
  // own reconnect, which is exactly what switching away and back does.
  var NativeWebSocket = window.WebSocket
  var muxSockets = []
  if (typeof NativeWebSocket === 'function') {
    var WrappedWebSocket = function (url, protocols) {
      var socket = protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols)
      try {
        if (String(url).indexOf('/api/remote.mux') !== -1) muxSockets.push(socket)
      } catch (error) {
        // Ignore.
      }
      return socket
    }
    WrappedWebSocket.prototype = NativeWebSocket.prototype
    WrappedWebSocket.CONNECTING = 0
    WrappedWebSocket.OPEN = 1
    WrappedWebSocket.CLOSING = 2
    WrappedWebSocket.CLOSED = 3
    window.WebSocket = WrappedWebSocket
  }

  setTimeout(function () {
    try {
      var text = document.body && document.body.innerText ? document.body.innerText : ''
      if (text.indexOf('正在刷新') === -1) return
      var key = 'uipm.ws-bounced'
      if (sessionStorage.getItem(key) === '1') return
      sessionStorage.setItem(key, '1')
      var socket = muxSockets.filter(function (item) { return item.readyState === 1 })[0]
      if (!socket) return
      recordError({ type: 'ws-bounce', message: 'closing the first mux socket so it reconnects', source: location.href, line: 0, stack: '' })
      flushErrors()
      socket.close()
    } catch (error) {
      // Ignore.
    }
  }, 3500)

  var source
  function connect() {
    source = new EventSource('/__mirror/presence')
    source.onopen = function () {
      if (downTimer !== null) { clearTimeout(downTimer); downTimer = null }
      if (!ended) hideVeil()
    }
    source.onmessage = function (event) {
      var data
      try {
        data = JSON.parse(event.data)
      } catch (error) {
        return
      }
      if (data.type === 'probe') {
        report({ probe: data.id, pressed: Date.now() - lastInput < 1500 })
      } else if (data.type === 'closed') {
        if (source) source.close()
        showVeil(REASONS[data.reason] || '会话已结束。')
      }
    }
    source.onerror = function () {
      if (ended || downTimer !== null) return
      downTimer = setTimeout(function () {
        downTimer = null
        if (!ended) showVeil('与主机的连接中断，正在重试…')
      }, 8000)
    }
  }
  connect()

  setInterval(function () {
    if (ended) return
    var count = presses
    presses = 0
    report({ count: count })
  }, 5000)
})()
