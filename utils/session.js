const KEY = 'wn_session_v1'

function get() {
  const session = wx.getStorageSync(KEY)
  if (!session || !session.openid || !session.token) return null
  if (session.expiresAt && Date.now() > session.expiresAt - 60 * 1000) return null
  return session
}

function set(session) {
  wx.setStorageSync(KEY, session)
}

function patch(patchData) {
  const current = wx.getStorageSync(KEY) || {}
  wx.setStorageSync(KEY, Object.assign({}, current, patchData))
}

function clear() {
  wx.removeStorageSync(KEY)
}

module.exports = { get, set, patch, clear }
