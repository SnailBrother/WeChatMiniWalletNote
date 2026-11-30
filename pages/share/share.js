const api = require('../../utils/api')
const ws = require('../../utils/ws')
const util = require('../../utils/util')
const base = require('../../utils/base')

const STATUS_TEXT = { 0: '待审批', 1: '已通过', 2: '已拒绝' }

Page({
  data: {
    statusBarHeight: 20,
    loading: true,
    loadingText: '正在加载共享信息…',
    myCode: '',
    form: { code: '', message: '' },
    pending: [],
    outgoing: [],
    owners: []
  },

  onLoad() {
    this.setData({ statusBarHeight: util.getStatusBarHeight() })
    this._offWs = ws.onChange(change => {
      if (!this._visible) return
      if (change.scope === 'share') this.load(false)
    })
  },

  onShow() {
    this._visible = true
    this.load(true)
  },

  onHide() {
    this._visible = false
  },

  onUnload() {
    if (this._offWs) this._offWs()
  },

  load(showMask) {
    if (showMask) base.showLoading(this, '正在加载共享信息…')
    return getApp().ensureReady()
      .then(() => api.get('/share/info'))
      .then(res => {
        const incoming = (res.incoming || []).map(decorate)
        const outgoing = (res.outgoing || []).map(decorate)
        this.setData({
          loading: false,
          myCode: formatCode(res.code),
          pending: incoming.filter(item => item.status === 0),
          outgoing,
          owners: res.owners || []
        })
      })
      .catch(err => {
        this.setData({ loading: false })
        base.handleError(this, err, '共享信息加载失败')
      })
  },

  onCodeInput(e) {
    this.setData({ 'form.code': e.detail.value })
  },

  onMessageInput(e) {
    this.setData({ 'form.message': e.detail.value })
  },

  copyCode() {
    if (!this.data.myCode) return
    wx.setClipboardData({
      data: this.data.myCode,
      success: () => base.toast(this, 'success', '账本号已复制')
    })
  },

  submit() {
    if (this._submitting) return
    const code = String(this.data.form.code || '').trim()
    if (!/^\d+$/.test(code) || Number(code) <= 0) {
      base.toast(this, 'info', '请输入正确的账本号')
      return
    }
    this._submitting = true
    api.post('/share/requests', { ownerCode: Number(code), message: this.data.form.message })
      .then(() => {
        this._submitting = false
        this.setData({ 'form.code': '', 'form.message': '' })
        base.toast(this, 'success', '申请已发送')
        this.load(false)
      })
      .catch(err => {
        this._submitting = false
        base.handleError(this, err, '申请失败')
      })
  },

  handle(e) {
    const id = e.currentTarget.dataset.id
    const action = e.currentTarget.dataset.action
    if (!id || (action !== 'approve' && action !== 'reject')) return

    const run = () => api.post('/share/requests/' + id + '/' + action)
      .then(() => {
        base.toast(this, 'success', action === 'approve' ? '已同意' : '已拒绝')
        this.load(false)
      })
      .catch(err => base.handleError(this, err, '操作失败'))

    if (action === 'reject') {
      base.confirm(this, {
        title: '拒绝该申请？',
        desc: '拒绝后对方不能查看你的账单',
        confirmText: '拒绝',
        danger: true
      }).then(ok => { if (ok) run() })
    } else {
      run()
    }
  },

  goBack() {
    wx.navigateBack()
  }
})

function decorate(item) {
  return Object.assign({}, item, { statusText: STATUS_TEXT[item.status] || '未知' })
}

/** 账本号展示成 6 位，不足补 0；后端按数字解析，补 0 不影响 */
function formatCode(code) {
  const text = String(code == null ? '' : code)
  return text.length >= 6 ? text : ('000000' + text).slice(-6)
}
