const api = require('../../utils/api')
const cache = require('../../utils/cache')
const ws = require('../../utils/ws')
const util = require('../../utils/util')
const base = require('../../utils/base')

const PREFS_KEY = 'wn_prefs_v1'

const DEFAULT_PREFS = {
  reminder: true,
  dailyTip: false,
  notifySound: true
}

Page({
  data: {
    statusBarHeight: 20,
    loading: true,
    loadingText: '正在加载账户信息…',
    nickName: '记账用户',
    avatarUrl: '',
    totalExpenseText: '0.00',
    totalIncomeText: '0.00',
    recordCount: 0,
    dayCount: 0,
    pendingCount: 0,
    settings: DEFAULT_PREFS
  },

  onLoad() {
    this.setData({
      statusBarHeight: util.getStatusBarHeight(),
      settings: this.loadPrefs()
    })
    this._offWs = ws.onChange(change => {
      if (!this._visible) return
      if (change.scope === 'bill' || change.scope === 'dict') this.loadOverview(false)
      if (change.scope === 'share') this.loadShareInfo()
    })
  },

  onUnload() {
    if (this._offWs) this._offWs()
  },

  onShow() {
    this._visible = true
    base.setTabBarActive(this, 'mine')
    this.applyUser()
    this.loadShareInfo()
    const needLoad = !this._loaded || cache.getVersion('overview') !== this._vOverview
    if (needLoad) {
      this.loadOverview(!this._loaded)
    } else if (this.data.loading) {
      this.setData({ loading: false })
    }
  },

  onHide() {
    this._visible = false
  },

  loadPrefs() {
    try {
      const saved = wx.getStorageSync(PREFS_KEY)
      if (saved && typeof saved === 'object') {
        return Object.assign({}, DEFAULT_PREFS, saved)
      }
    } catch (e) { /* ignore */ }
    return Object.assign({}, DEFAULT_PREFS)
  },

  savePrefs(settings) {
    try { wx.setStorageSync(PREFS_KEY, settings) } catch (e) { /* ignore */ }
  },

  applyUser() {
    const user = cache.getUser()
    if (user) {
      this.setData({
        nickName: user.nickName || '记账用户',
        avatarUrl: user.avatarUrl || ''
      })
    }
  },

  /** 待我审批的共享申请数量，失败不影响主页面 */
  loadShareInfo() {
    return getApp().ensureReady()
      .then(() => api.get('/share/info'))
      .then(res => {
        const pending = (res.incoming || []).filter(item => Number(item.status) === 0).length
        if (pending !== this.data.pendingCount) this.setData({ pendingCount: pending })
      })
      .catch(() => { /* ignore */ })
  },

  goShare() {
    wx.navigateTo({ url: '/pages/share/share' })
  },

  /** 选择本地图片并上传为头像 */
  changeAvatar() {
    if (this._uploading) return
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: res => {
        const file = res.tempFiles && res.tempFiles[0]
        if (!file) return
        const ext = (file.tempFilePath.split('.').pop() || 'jpg').toLowerCase()
        this._uploading = true
        base.showLoading(this, '正在上传头像…')
        wx.getFileSystemManager().readFile({
          filePath: file.tempFilePath,
          encoding: 'base64',
          success: r => {
            api.post('/avatar', { data: r.data, ext })
              .then(out => {
                this._uploading = false
                base.hideLoading(this)
                const user = Object.assign({}, cache.getUser() || {}, { avatarUrl: out.avatarUrl })
                cache.setBootstrap({ user })
                this.setData({ avatarUrl: out.avatarUrl })
                base.toast(this, 'success', '头像已更新')
              })
              .catch(err => {
                this._uploading = false
                base.handleError(this, err, '头像上传失败')
              })
          },
          fail: () => {
            this._uploading = false
            base.hideLoading(this)
            base.toast(this, 'error', '读取图片失败')
          }
        })
      }
    })
  },

  loadOverview(showMask) {
    if (showMask) base.showLoading(this, '正在加载账户信息…')
    const vOverview = cache.getVersion('overview')

    return getApp().ensureReady()
      .then(() => api.get('/overview'))
      .then(res => {
        this._vOverview = vOverview
        this._loaded = true
        const overview = res.overview || {}
        this.setData({
          loading: false,
          totalExpenseText: util.formatMoney(overview.expense),
          totalIncomeText: util.formatMoney(overview.income),
          recordCount: overview.count || 0,
          dayCount: overview.days || 0
        })
      })
      .catch(err => {
        this.setData({ loading: false })
        base.handleError(this, err, '账户信息加载失败')
      })
  },

  toggle(e) {
    const key = e.currentTarget.dataset.key
    const value = e.detail.value
    const settings = Object.assign({}, this.data.settings)
    settings[key] = value
    this.setData({ settings })
    this.savePrefs(settings)

    const labels = {
      reminder: '记账提醒',
      dailyTip: '每日提醒',
      notifySound: '通知声音'
    }
    base.toast(this, 'info', labels[key] + (value ? '已开启' : '已关闭'))
  },

  goDict() {
    wx.navigateTo({ url: '/pages/dict/dict' })
  },

  about() {
    base.toast(this, 'info', 'WalletNote', '云端数据库 · 实时同步 · v2.0.0')
  }
})
