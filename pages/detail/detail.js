const api = require('../../utils/api')
const cache = require('../../utils/cache')
const ws = require('../../utils/ws')
const util = require('../../utils/util')
const base = require('../../utils/base')

Page({
  data: {
    statusBarHeight: 20,
    loading: true,
    loadingText: '正在加载明细…',
    mode: 'month',
    modes: [
      { key: 'day', label: '日' },
      { key: 'month', label: '月' },
      { key: 'year', label: '年' }
    ],
    cursorTs: 0,
    periodLabel: '',
    groups: [],
    expenseText: '0.00',
    incomeText: '0.00',
    count: 0
  },

  onLoad() {
    this.setData({
      statusBarHeight: util.getStatusBarHeight(),
      cursorTs: Date.now()
    })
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
    base.setTabBarActive(this, 'detail')
    const needLoad = !this._loaded || cache.getVersion('bill') !== this._vBill
    if (needLoad) {
      this.load(!this._loaded)
    } else if (this.data.loading) {
      this.setData({ loading: false })
    }
  },

  onHide() {
    this._visible = false
  },

  getRange() {
    const d = new Date(this.data.cursorTs)
    const mode = this.data.mode
    if (mode === 'day') {
      const key = util.dateKey(d)
      return { start: key, end: key, label: util.dayLabel(key) }
    }
    if (mode === 'month') {
      const start = new Date(d.getFullYear(), d.getMonth(), 1)
      const end = new Date(d.getFullYear(), d.getMonth() + 1, 0)
      return {
        start: util.dateKey(start),
        end: util.dateKey(end),
        label: d.getFullYear() + '年' + (d.getMonth() + 1) + '月'
      }
    }
    return {
      start: d.getFullYear() + '-01-01',
      end: d.getFullYear() + '-12-31',
      label: d.getFullYear() + '年'
    }
  },

  load(showMask) {
    if (showMask) base.showLoading(this, '正在加载明细…')
    const range = this.getRange()
    const seq = (this._seq || 0) + 1
    this._seq = seq
    const vBill = cache.getVersion('bill')

    return getApp().ensureReady()
      .then(() => api.get('/bills', {
        start: range.start,
        end: range.end,
        page: 1,
        pageSize: 1000
      }))
      .then(res => {
        if (seq !== this._seq) return
        this._vBill = vBill
        this._loaded = true
        this._rawList = res.list || []
        this.render(this._rawList, range)
        this.setData({ loading: false })
      })
      .catch(err => {
        if (seq !== this._seq) return
        this.setData({ loading: false })
        base.handleError(this, err, '明细加载失败')
      })
  },

  render(list, range) {
    const mode = this.data.mode
    const groups = []

    if (mode === 'day') {
      if (list.length) {
        groups.push(this.buildGroup('day', range.label, list))
      }
    } else {
      const groupMap = {}
      const order = []
      list.forEach(item => {
        const key = mode === 'month' ? item.transactionDate : String(item.transactionDate).slice(0, 7)
        if (!groupMap[key]) {
          groupMap[key] = []
          order.push(key)
        }
        groupMap[key].push(item)
      })
      order.sort((a, b) => b.localeCompare(a)).forEach(key => {
        let label = util.dayLabel(key)
        if (mode === 'year') {
          const parts = key.split('-')
          label = parts[0] + '年' + Number(parts[1]) + '月'
        }
        groups.push(this.buildGroup(key, label, groupMap[key]))
      })
    }

    const summary = list.reduce((acc, item) => {
      if (Number(item.direction) === 2) acc.income += Number(item.amount) || 0
      else acc.expense += Number(item.amount) || 0
      return acc
    }, { income: 0, expense: 0 })

    this.setData({
      periodLabel: range.label,
      groups,
      expenseText: util.formatMoney(summary.expense),
      incomeText: util.formatMoney(summary.income),
      count: list.length
    })
  },

  buildGroup(key, label, list) {
    const summary = list.reduce((acc, item) => {
      if (Number(item.direction) === 2) acc.income += Number(item.amount) || 0
      else acc.expense += Number(item.amount) || 0
      return acc
    }, { income: 0, expense: 0 })

    return {
      key,
      label,
      expenseText: util.formatMoney(summary.expense),
      incomeText: util.formatMoney(summary.income),
      records: base.decorateBills(list)
    }
  },

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode
    if (mode === this.data.mode) return
    this.setData({ mode })
    this.load(false)
  },

  shift(e) {
    const dir = Number(e.currentTarget.dataset.dir)
    const mode = this.data.mode
    const d = new Date(this.data.cursorTs)
    if (mode === 'day') {
      d.setDate(d.getDate() + dir)
    } else if (mode === 'month') {
      d.setDate(1)
      d.setMonth(d.getMonth() + dir)
    } else {
      d.setDate(1)
      d.setMonth(0)
      d.setFullYear(d.getFullYear() + dir)
    }
    this.setData({ cursorTs: d.getTime() })
    this.load(false)
  },

  /** 点击记录进入编辑（数据暂存，跳转添加页复用表单） */
  onRecordTap(e) {
    const id = Number(e.currentTarget.dataset.id)
    const bill = (this._rawList || []).filter(item => Number(item.id) === id)[0]
    if (!bill) return
    try {
      wx.setStorageSync('wn_edit_bill', {
        id: bill.id,
        direction: Number(bill.direction),
        amount: Number(bill.amount),
        categoryId: bill.categoryId,
        paymentMethodId: bill.paymentMethodId,
        transactionDate: bill.transactionDate,
        note: bill.note || ''
      })
    } catch (err) { /* ignore */ }
    wx.switchTab({ url: '/pages/add/add' })
  },

  onRecordLongPress(e) {
    const id = e.currentTarget.dataset.id
    base.confirm(this, {
      title: '删除这笔记录？',
      desc: '删除后将同步到云端，且无法恢复',
      confirmText: '删除',
      danger: true
    }).then(ok => {
      if (!ok) return
      api.del('/bills/' + id)
        .then(() => {
          cache.markDirty('bill')
          base.toast(this, 'success', '已删除')
          this.load(false)
        })
        .catch(err => base.handleError(this, err, '删除失败'))
    })
  }
})
