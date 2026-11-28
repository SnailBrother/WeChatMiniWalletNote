const auth = require('./utils/auth')
const api = require('./utils/api')
const cache = require('./utils/cache')
const ws = require('./utils/ws')

App({
  globalData: {
    ready: false
  },

  onLaunch() {
    cache.load()
    this.readyPromise = this.bootstrap()
  },

  /** 登录（自动注册）→ 拉取最新字典 → 建立实时通知连接 */
  bootstrap() {
    return auth.ensureLogin()
      .then(loginData => {
        cache.setBootstrap(loginData)
        // 登录返回的字典仅作首屏缓存，再向服务端确认一次
        return api.get('/bootstrap')
          .then(data => { cache.setBootstrap(data) })
          .catch(() => { /* 网络抖动时继续使用登录返回的字典 */ })
      })
      .then(() => {
        this.globalData.ready = true
        this.readyError = null
        ws.connect()
      })
      .catch(err => {
        this.globalData.ready = false
        this.readyError = err
        // 允许下次进入页面时自动重试
        this.readyPromise = null
        throw err
      })
  },

  ensureReady() {
    if (this.globalData.ready) return Promise.resolve()
    if (!this.readyPromise) this.readyPromise = this.bootstrap()
    return this.readyPromise
  },

  retryBootstrap() {
    cache.resetDirty()
    this.readyPromise = this.bootstrap()
    return this.readyPromise
  }
})
