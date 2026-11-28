const config = require('./config')
const session = require('./session')
const auth = require('./auth')

let reloginPromise = null

function buildError(body, statusCode) {
  const err = new Error((body && body.error) || '网络请求失败')
  err.code = body && body.code
  err.statusCode = statusCode
  return err
}

function relogin() {
  if (!reloginPromise) {
    reloginPromise = auth.login()
    reloginPromise.then(() => { reloginPromise = null }).catch(() => { reloginPromise = null })
  }
  return reloginPromise
}

function send(path, options, sess) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: config.API_BASE + path,
      method: options.method || 'GET',
      data: options.data || {},
      timeout: config.REQUEST_TIMEOUT,
      header: {
        'content-type': 'application/json',
        'x-openid': sess ? sess.openid : '',
        'x-token': sess ? sess.token : ''
      },
      success(res) {
        const body = res.data || {}
        if (res.statusCode >= 200 && res.statusCode < 300 && body.success !== false) {
          resolve(body)
          return
        }
        reject(buildError(body, res.statusCode))
      },
      fail() {
        reject(buildError({ error: '网络连接失败，请检查网络' }, 0))
      }
    })
  })
}

function request(path, options) {
  const opts = options || {}
  const current = session.get()
  return send(path, opts, current).catch(err => {
    const tokenIssue = err.statusCode === 401 &&
      ['TOKEN_INVALID', 'TOKEN_EXPIRED', 'TOKEN_MISMATCH', 'NO_TOKEN'].indexOf(err.code) >= 0
    // 数据库账号丢失时也重新走一次登录（登录会自动注册）
    const notRegistered = err.statusCode === 403 && err.code === 'NOT_REGISTERED'
    if ((!tokenIssue && !notRegistered) || opts._retried) throw err

    const retryOptions = Object.assign({}, opts, { _retried: true })
    return relogin().then(() => request(path, retryOptions))
  })
}

module.exports = {
  get: (path, data) => request(path, { method: 'GET', data }),
  post: (path, data) => request(path, { method: 'POST', data }),
  put: (path, data) => request(path, { method: 'PUT', data }),
  del: (path) => request(path, { method: 'DELETE' }),
  request
}
