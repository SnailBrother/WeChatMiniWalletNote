const config = require('./config')
const session = require('./session')
const cache = require('./cache')

let socket = null
let listeners = []
let reconnectTimer = null
let heartbeatTimer = null
let attempts = 0
let manualClosed = false
let connecting = false

function onChange(fn) {
  listeners.push(fn)
  return function unsubscribe() {
    listeners = listeners.filter(item => item !== fn)
  }
}

function emit(change) {
  listeners.slice().forEach(fn => {
    try { fn(change) } catch (e) { /* ignore */ }
  })
}

function clearHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
}

function startHeartbeat(task) {
  clearHeartbeat()
  heartbeatTimer = setInterval(() => {
    try { task.send({ data: JSON.stringify({ type: 'ping' }) }) } catch (e) { /* ignore */ }
  }, 25000)
}

function cleanup() {
  clearHeartbeat()
  socket = null
  connecting = false
}

function scheduleReconnect() {
  if (reconnectTimer || manualClosed) return
  attempts += 1
  const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(attempts, 5)))
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connect()
  }, delay)
}

function connect() {
  const sess = session.get()
  if (!sess || socket || connecting) return

  connecting = true
  manualClosed = false

  const task = wx.connectSocket({ url: config.WS_URL })
  if (!task) {
    connecting = false
    scheduleReconnect()
    return
  }
  socket = task

  task.onOpen(() => {
    connecting = false
    attempts = 0
    try {
      task.send({
        data: JSON.stringify({
          type: 'wallet:join',
          data: { openid: sess.openid, token: sess.token }
        })
      })
    } catch (e) { /* ignore */ }
    startHeartbeat(task)
  })

  task.onMessage(res => {
    let msg = null
    try { msg = JSON.parse(res.data) } catch (e) { return }
    if (!msg || msg.type !== 'wallet:changed') return
    const data = msg.data || {}
    const scope = data.scope || 'bill'
    cache.markDirty(scope)
    emit({ scope, action: data.action || 'update' })
  })

  task.onClose(() => {
    cleanup()
    scheduleReconnect()
  })

  task.onError(() => {
    cleanup()
    scheduleReconnect()
  })
}

function disconnect() {
  manualClosed = true
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  clearHeartbeat()
  const task = socket
  socket = null
  connecting = false
  if (task) {
    try { task.close() } catch (e) { /* ignore */ }
  }
}

module.exports = { connect, disconnect, onChange }
