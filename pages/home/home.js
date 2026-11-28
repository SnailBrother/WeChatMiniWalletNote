const api = require('../../utils/api')
const cache = require('../../utils/cache')
const ws = require('../../utils/ws')
const util = require('../../utils/util')
const base = require('../../utils/base')

const RING_TICKS = 72
const RATIO_COLORS = ['#3FAE5A', '#F0774A', '#4A90D9', '#F2C14E', '#2BB3A3', '#E45C7B', '#9B8CF0', '#C9D3C7']
const RING_EMPTY_COLOR = '#E8ECE4'

/** 金额缩写：1965 -> 2k，19650 -> 2万 */
function shortMoney(value) {
  const n = Number(value) || 0
  if (n >= 10000) return (n / 10000).toFixed(1).replace('.0', '') + '万'
  if (n >= 1000) return (n / 1000).toFixed(1).replace('.0', '') + 'k'
  return n.toFixed(0)
}

/** 根据支出分类生成环形图刻度与图例 */
function buildRatio(stats) {
  const total = Number(stats.summary && stats.summary.expense) || 0
  const items = (stats.categories || [])
    .filter(item => Number(item.direction) === 1 && Number(item.amount) > 0)
    .slice(0, 4)
    .map((item, index) => {
      const percent = total > 0 ? (Number(item.amount) / total) * 100 : 0
      return {
        id: item.categoryId || ('ratio-' + index),
        name: item.name,
        amountText: util.formatMoney(item.amount),
        percent,
        percentText: percent >= 1 ? String(Math.round(percent)) : '<1',
        color: RATIO_COLORS[index % RATIO_COLORS.length]
      }
    })

  const ticks = []
  if (total > 0) {
    for (let i = 0; i < RING_TICKS; i++) {
      const at = ((i + 0.5) / RING_TICKS) * 100
      let acc = 0
      let color = RING_EMPTY_COLOR
      for (let j = 0; j < items.length; j++) {
        acc += items[j].percent
        if (at <= acc) {
          color = items[j].color
          break
        }
      }
      ticks.push({ k: i, angle: (360 / RING_TICKS) * i, color })
    }
  }

  return { items, ticks, total, hasRatio: total > 0 }
}

/** 按金额取前 5 个分类，用于 TOP5 排行 */
function buildTop(stats, type) {
  const direction = type === 'income' ? 2 : 1
  const list = (stats.categories || [])
    .filter(item => Number(item.direction) === direction && Number(item.amount) > 0)
    .slice(0, 5)
  const max = list.length ? Number(list[0].amount) : 0
  return list.map((item, index) => {
    const percent = max > 0 ? Math.round((Number(item.amount) / max) * 100) : 0
    return {
      id: item.categoryId || ('top-' + index),
      name: item.name,
      iconUrl: item.iconUrl,
      amountText: util.formatMoney(item.amount),
      percent,
      barWidth: Math.max(6, percent),
      color: RATIO_COLORS[index % RATIO_COLORS.length]
    }
  })
}

Page({
  data: {
    statusBarHeight: 20,
    greeting: '',
    todayLabel: '',
    avatarUrl: '',
    loading: true,
    loadingText: '正在同步云端账本…',
    error: '',
    cursor: { year: 0, month: 0 },
    monthText: '',
    expenseText: '0.00',
    incomeText: '0.00',
    balanceText: '0.00',
    ratioItems: [],
    ringTicks: [],
    donutAmount: '0',
    hasRatio: false,
    topType: 'expense',
    topList: []
  },

  onLoad() {
    const now = new Date()
    this.setData({
      statusBarHeight: util.getStatusBarHeight(),
      greeting: util.greeting(),
      todayLabel: util.dayLabel(util.dateKey(now)),
      cursor: { year: now.getFullYear(), month: now.getMonth() + 1 },
      monthText: now.getFullYear() + '年' + (now.getMonth() + 1) + '月'
    })

    this._offWs = ws.onChange(change => {
      if (!this._visible) return
      if (change.scope === 'bill' || change.scope === 'dict') this.reload(false)
    })
  },

  onUnload() {
    if (this._offWs) this._offWs()
  },

  onShow() {
    this._visible = true
    const user = cache.getUser()
    const avatarUrl = (user && user.avatarUrl) || ''
    if (avatarUrl !== this.data.avatarUrl) this.setData({ avatarUrl })
    const needLoad = !this._loaded || cache.getVersion('stats') !== this._vStats
    if (needLoad) {
      this.reload(!this._loaded)
    } else if (this.data.loading) {
      this.setData({ loading: false })
    }
  },

  onHide() {
    this._visible = false
  },

  reload(showMask) {
    if (showMask) base.showLoading(this)
    this.setData({ error: '' })

    const seq = (this._seq || 0) + 1
    this._seq = seq
    const cursor = this.data.cursor
    const vStats = cache.getVersion('stats')

    return getApp().ensureReady()
      .then(() => api.get('/statistics', { year: cursor.year, month: cursor.month }))
      .then(stats => {
        if (seq !== this._seq) return
        this._vStats = vStats
        this._loaded = true
        this._stats = stats
        this.applyStats(stats)
        this.setData({ loading: false })
      })
      .catch(err => {
        if (seq !== this._seq) return
        this.setData({ loading: false, error: (err && err.message) || '加载失败' })
        base.handleError(this, err, '账本加载失败')
      })
  },

  applyStats(stats) {
    const ratio = buildRatio(stats)
    this.setData({
      expenseText: util.formatMoney(stats.summary.expense),
      incomeText: util.formatMoney(stats.summary.income),
      balanceText: util.formatMoney(stats.summary.balance),
      ratioItems: ratio.items,
      ringTicks: ratio.ticks,
      donutAmount: shortMoney(ratio.total),
      hasRatio: ratio.hasRatio,
      topList: buildTop(stats, this.data.topType)
    })
  },

  switchTop(e) {
    const type = e.currentTarget.dataset.type
    if (type === this.data.topType) return
    this.setData({ topType: type })
    if (this._stats) {
      this.setData({ topList: buildTop(this._stats, type) })
    }
  },

  retry() {
    base.showLoading(this)
    getApp().retryBootstrap()
      .then(() => this.reload(false))
      .catch(err => {
        this.setData({ loading: false, error: (err && err.message) || '加载失败' })
        base.handleError(this, err, '网络连接失败')
      })
  },

  changeMonth(e) {
    const dir = Number(e.currentTarget.dataset.dir)
    const cursor = this.data.cursor
    const d = new Date(cursor.year, cursor.month - 1 + dir, 1)
    this.setData({
      cursor: { year: d.getFullYear(), month: d.getMonth() + 1 },
      monthText: d.getFullYear() + '年' + (d.getMonth() + 1) + '月'
    })
    this.reload(false)
  },

  goChart() {
    wx.switchTab({ url: '/pages/chart/chart' })
  },

  goMine() {
    wx.switchTab({ url: '/pages/mine/mine' })
  }
})
