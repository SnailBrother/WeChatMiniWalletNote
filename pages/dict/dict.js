const api = require('../../utils/api')
const cache = require('../../utils/cache')
const util = require('../../utils/util')
const base = require('../../utils/base')

const KIND_LABEL = { category: '分类', payment: '支付方式' }

Page({
  data: {
    statusBarHeight: 20,
    loading: true,
    loadingText: '正在加载设置…',
    kind: 'category',
    direction: 1,
    list: [],
    icons: [],
    sheet: {
      visible: false,
      mode: 'create',
      id: 0,
      name: '',
      iconId: 1,
      status: 1
    }
  },

  onLoad() {
    this.setData({ statusBarHeight: util.getStatusBarHeight() })
    this.load(true)
  },

  onShow() {
    if (this._loaded && cache.getVersion('dict') !== this._vDict) this.load(false)
  },

  getPath() {
    return this.data.kind === 'category' ? '/categories' : '/payment-methods'
  },

  buildIcons(kind) {
    const baseUrl = cache.getIconBase(kind)
    const count = cache.getIconCount(kind)
    const icons = []
    for (let i = 1; i <= count; i++) {
      icons.push({ id: i, url: baseUrl + i + '.png' })
    }
    return icons
  },

  load(showMask) {
    if (showMask) base.showLoading(this, '正在加载设置…')
    const direction = this.data.direction
    const vDict = cache.getVersion('dict')

    return getApp().ensureReady()
      .then(() => api.get(this.getPath()))
      .then(res => {
        const all = res.list || []
        const list = all.filter(item => Number(item.direction) === Number(direction))
        this._vDict = vDict
        this._loaded = true
        this.setData({
          loading: false,
          list,
          icons: this.buildIcons(this.data.kind)
        })
      })
      .catch(err => {
        this.setData({ loading: false })
        base.handleError(this, err, '加载失败')
      })
  },

  switchKind(e) {
    const kind = e.currentTarget.dataset.kind
    if (kind === this.data.kind) return
    this.setData({ kind, list: [] })
    this.load(false)
  },

  switchDirection(e) {
    const direction = Number(e.currentTarget.dataset.direction)
    if (direction === this.data.direction) return
    this.setData({ direction, list: [] })
    this.load(false)
  },

  openCreate() {
    this.setData({
      icons: this.buildIcons(this.data.kind),
      sheet: {
        visible: true,
        mode: 'create',
        id: 0,
        name: '',
        iconId: 1,
        status: 1
      }
    })
  },

  openEdit(e) {
    const id = Number(e.currentTarget.dataset.id)
    const item = this.data.list.filter(row => Number(row.id) === id)[0]
    if (!item) return
    this.setData({
      icons: this.buildIcons(this.data.kind),
      sheet: {
        visible: true,
        mode: 'edit',
        id: item.id,
        name: item.name,
        iconId: item.iconId,
        status: item.status
      }
    })
  },

  closeSheet() {
    this.setData({ 'sheet.visible': false })
  },

  stopScroll() {},

  onNameInput(e) {
    this.setData({ 'sheet.name': e.detail.value })
  },

  pickIcon(e) {
    this.setData({ 'sheet.iconId': Number(e.currentTarget.dataset.id) })
  },

  onStatusChange(e) {
    this.setData({ 'sheet.status': e.detail.value ? 1 : 0 })
  },

  save() {
    const sheet = this.data.sheet
    const name = String(sheet.name || '').trim()
    if (!name) {
      base.toast(this, 'warn', '名称不能为空')
      return
    }
    if (this._saving) return
    this._saving = true

    const path = this.getPath()
    const request = sheet.mode === 'create'
      ? api.post(path, {
        direction: this.data.direction,
        name,
        iconId: sheet.iconId
      })
      : api.put(path + '/' + sheet.id, {
        name,
        iconId: sheet.iconId,
        status: sheet.status
      })

    request
      .then(() => this.afterChange(sheet.mode === 'create' ? '已添加' : '已保存'))
      .catch(err => {
        this._saving = false
        base.handleError(this, err, '保存失败')
      })
  },

  remove() {
    const sheet = this.data.sheet
    if (sheet.mode !== 'edit') return

    base.confirm(this, {
      title: '删除这个' + KIND_LABEL[this.data.kind] + '？',
      desc: '删除后不再出现在记账选择中，历史记录仍会保留',
      confirmText: '删除',
      danger: true
    }).then(ok => {
      if (!ok) return
      api.del(this.getPath() + '/' + sheet.id)
        .then(() => this.afterChange('已删除'))
        .catch(err => base.handleError(this, err, '删除失败'))
    })
  },

  afterChange(message) {
    this._saving = false
    this.setData({ 'sheet.visible': false })
    cache.markDirty('dict')

    // 刷新本地字典缓存，保证其它页面图标 / 名称同步
    const refresh = api.get('/bootstrap')
      .then(data => cache.setBootstrap(data))
      .catch(() => null)

    refresh.then(() => {
      base.toast(this, 'success', message)
      this.load(false)
    })
  },

  goBack() {
    wx.navigateBack({ delta: 1 })
  }
})
