const api = require('../../utils/api')
const cache = require('../../utils/cache')
const ws = require('../../utils/ws')
const util = require('../../utils/util')
const base = require('../../utils/base')

const CHART_W = 620
const CHART_H = 300
const PAD_L = 54
const PAD_R = 18
const PAD_T = 24
const PAD_B = 54

function niceCeil(value) {
  if (!value || value <= 0) return 100
  const mag = Math.pow(10, Math.floor(Math.log10(value)))
  const norm = value / mag
  const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]
  let step = 10
  for (let i = 0; i < steps.length; i++) {
    if (norm <= steps[i]) {
      step = steps[i]
      break
    }
  }
  return step * mag
}

function compact(value, unit) {
  if (unit === '万') return (value / 10000).toFixed(1).replace('.0', '') + '万'
  if (unit === 'k') return (value / 1000).toFixed(1).replace('.0', '') + 'k'
  return String(Math.round(value))
}

Page({
  data: {
    statusBarHeight: 20,
    loading: true,
    loadingText: '正在生成图表…',
    seriesType: 'expense',
    range: 'week',
    rangeLabel: '近7天',
    chartW: CHART_W,
    chartH: CHART_H,
    padL: PAD_L,
    plotW: CHART_W - PAD_L - PAD_R,
    grid: [],
    segments: [],
    points: [],
    xLabels: [],
    totalText: '0.00',
    avgText: '0.00',
    avgLabel: '日均',
    maxText: '0.00',
    countText: 0,
    ranking: []
  },

  onLoad() {
    this.setData({ statusBarHeight: util.getStatusBarHeight() })
    this._offWs = ws.onChange(change => {
      if (!this._visible) return
      if (change.scope === 'bill' || change.scope === 'dict') this.load(false)
    })
  },

  onUnload() {
    if (this._offWs) this._offWs()
  },

  onShow() {
    this._visible = true
    base.setTabBarActive(this, 'chart')
    const needLoad = !this._loaded || cache.getVersion('stats') !== this._vStats
    if (needLoad) {
      this.load(!this._loaded)
    } else if (this.data.loading) {
      this.setData({ loading: false })
    }
  },

  onHide() {
    this._visible = false
  },

  load(showMask) {
    if (showMask) base.showLoading(this, '正在生成图表…')
    const now = new Date()
    const seq = (this._seq || 0) + 1
    this._seq = seq
    const vStats = cache.getVersion('stats')

    return getApp().ensureReady()
      .then(() => api.get('/statistics', { year: now.getFullYear(), month: now.getMonth() + 1 }))
      .then(stats => {
        if (seq !== this._seq) return
        this._vStats = vStats
        this._stats = stats
        this._loaded = true
        this.recompute()
        this.setData({ loading: false })
      })
      .catch(err => {
        if (seq !== this._seq) return
        this.setData({ loading: false })
        base.handleError(this, err, '图表加载失败')
      })
  },

  recompute() {
    const stats = this._stats
    if (!stats) return

    const type = this.data.seriesType
    const range = this.data.range
    let series = []

    if (range === 'week') {
      const todayKey = util.dateKey(new Date())
      const daily = stats.daily.filter(item => item.date <= todayKey).slice(-7)
      series = daily.map(item => ({
        label: item.date.slice(5).replace('-', '/'),
        value: type === 'expense' ? item.expense : item.income
      }))
    } else {
      series = stats.months6.map(item => ({
        label: item.month + '月',
        value: type === 'expense' ? item.expense : item.income
      }))
    }

    const plotH = CHART_H - PAD_T - PAD_B
    const plotW = CHART_W - PAD_L - PAD_R
    const values = series.map(item => item.value)
    const maxVal = Math.max.apply(null, values.concat([0]))
    const niceMax = niceCeil(maxVal)

    const allPoints = series.map((item, index) => ({
      k: index,
      x: PAD_L + (series.length <= 1 ? plotW / 2 : (plotW * index) / (series.length - 1)),
      y: PAD_T + plotH - (item.value / niceMax) * plotH,
      value: item.value
    }))
    const points = allPoints.filter(point => point.value > 0)

    const segments = []
    for (let i = 0; i < allPoints.length - 1; i++) {
      const a = allPoints[i]
      const b = allPoints[i + 1]
      const dx = b.x - a.x
      const dy = b.y - a.y
      segments.push({
        k: i,
        left: a.x,
        top: a.y,
        len: Math.sqrt(dx * dx + dy * dy),
        angle: (Math.atan2(dy, dx) * 180) / Math.PI
      })
    }

    const grid = []
    const steps = 4
    const unit = niceMax >= 10000 ? '万' : niceMax >= 1000 ? 'k' : ''
    for (let i = 0; i <= steps; i++) {
      grid.push({
        k: i,
        y: PAD_T + (plotH * i) / steps,
        label: compact((niceMax * (steps - i)) / steps, unit)
      })
    }

    const xLabels = allPoints.map((point, index) => ({
      k: index,
      left: point.x - 35,
      text: series[index].label
    }))

    const total = values.reduce((sum, value) => sum + value, 0)
    const avg = values.length ? total / values.length : 0
    const count = type === 'expense' ? stats.summary.expenseCount : stats.summary.incomeCount

    const ranking = stats.categories
      .filter(item => item.direction === (type === 'expense' ? 1 : 2))
      .slice(0, 6)
    const maxAmount = ranking.length ? ranking[0].amount : 1
    ranking.forEach(item => {
      item.percent = Math.max(6, Math.round((item.amount / maxAmount) * 100))
      item.amountText = util.formatMoney(item.amount)
    })

    this.setData({
      grid,
      segments,
      points,
      xLabels,
      totalText: util.formatMoney(total),
      avgText: util.formatMoney(avg),
      avgLabel: range === 'week' ? '日均' : '月均',
      maxText: util.formatMoney(maxVal),
      countText: count || 0,
      ranking
    })
  },

  switchType(e) {
    const type = e.currentTarget.dataset.type
    if (type === this.data.seriesType) return
    this.setData({ seriesType: type })
    this.recompute()
  },

  switchRange(e) {
    const range = e.currentTarget.dataset.range
    if (range === this.data.range) return
    this.setData({
      range,
      rangeLabel: range === 'week' ? '近7天' : '近6月'
    })
    this.recompute()
  }
})
