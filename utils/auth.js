const config = require('./config')
const session = require('./session')

function rawLoginRequest(code) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: config.API_BASE + '/login',
      method: 'POST',
      data: { code },
      timeout: config.REQUEST_TIMEOUT,
      header: { 'content-type': 'application/json' },
      success(res) {
        const body = res.data || {}
        if (res.statusCode >= 200 && res.statusCode < 300 && body.success) {
          resolve(body)
          return
        }
        const err = new Error(body.error || '登录失败')
        err.code = body.code
        err.statusCode = res.statusCode
        reject(err)
      },
      fail() {
        const err = new Error('网络连接失败，请检查网络')
        err.statusCode = 0
        reject(err)
      }
    })
  })
}

let pendingLogin = null

/** 微信登录：后端据此自动注册账号并返回令牌 + 默认字典 */
function login() {
  if (pendingLogin) return pendingLogin

  pendingLogin = new Promise((resolve, reject) => {
    wx.login({
      success(res) {
        if (!res.code) {
          reject(new Error('获取微信登录凭证失败'))
          return
        }
        rawLoginRequest(res.code).then(body => {
          const s = {
            openid: body.openid,
            token: body.token,
            expiresAt: body.expiresAt || (Date.now() + 7 * 24 * 60 * 60 * 1000),
            user: body.user
          }
          session.set(s)
          resolve(body)
        }).catch(reject)
      },
      fail() {
        reject(new Error('微信登录失败，请稍后重试'))
      }
    })
  })

  pendingLogin.then(() => { pendingLogin = null }).catch(() => { pendingLogin = null })
  return pendingLogin
}

function ensureLogin() {
  const current = session.get()
  if (current) {
    return Promise.resolve({
      openid: current.openid,
      token: current.token,
      expiresAt: current.expiresAt,
      user: current.user
    })
  }
  return login()
}

module.exports = { login, ensureLogin }
