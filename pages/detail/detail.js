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
    count: 0,
    owners: [],
    // 顶部多选：0 = 我的账本，>0 = 好友的账本
    selectedIds: [0],
    ledgerChips: [{ id: 0, name: '我的账本', active: true }],
    multiView: false,
    onlyOther: false
  },

  onLoad() {
    this.setData({
      statusBarHeight: util.getStatusBarHeight(),
      cursorTs: Date.now()
    })
    this._offWs = ws.onChange(change => {
      if (!this._visible) return
      if (change.scope === 'share') {
        // 授权变化后刷新可勾选的账本；勾选失效时自动重新加载
        this.loadOwners(true)
        return
      }
      if (change.scope === 'bill' || change.scope === 'dict') this.load(false)
    })
  },

  onUnload() {
    if (this._offWs) this._offWs()
  },

  onShow() {
    this._visible = true
    base.setTabBarActive(this, 'detail')
    this.loadOwners(true)
    const selectedOther = (this.data.selectedIds || []).some(id => Number(id) !== 0)
    const needLoad = selectedOther || !this._loaded || cache.getVersion('bill') !== this._vBill
    if (needLoad) {
      this.load(!this._loaded)
    } else if (this.data.loading) {
      this.setData({ loading: false })
    }
  },

  /** 已获授权可查看的他人账本；reloadOnChange 时勾选被移除会自动重载 */
  loadOwners(reloadOnChange) {
    return getApp().ensureReady()
      .then(() => api.get('/share/owners'))
      .then(res => {
        const owners = res.owners || []
        this.setData({ owners })
        const changed = this.syncChips(owners)
        if (changed && reloadOnChange) this.load(false)
      })
      .catch(() => { /* 共享信息失败不影响自己的明细 */ })
  },

  /** 根据授权列表 + 当前勾选重建顶部胶囊，去掉已失效的勾选 */
  syncChips(owners) {
    const ownerList = owners || []
    const validIds = [0].concat(ownerList.map(item => Number(item.id)))
    let selected = (this.data.selectedIds || []).filter(id => validIds.indexOf(Number(id)) >= 0)
    // 没有好友账本时隐藏了胶囊栏，只能看自己的，避免出现“全部取消后无从再选”
    if (!ownerList.length) selected = [0]
    const before = (this.data.selectedIds || []).join(',')
    const chips = [{ id: 0, name: '我的账本', active: selected.indexOf(0) >= 0 }]
    ;(owners || []).forEach(item => {
      const id = Number(item.id)
      chips.push({
        id,
        name: item.nickName || '好友',
        active: selected.indexOf(id) >= 0
      })
    })
    this.setData({ selectedIds: selected, ledgerChips: chips })
    return before !== selected.join(',')
  },

  /** 点胶囊勾选/取消，选中才显示对应账本 */
  toggleLedger(e) {
    const id = Number(e.currentTarget.dataset.id)
    let selected = (this.data.selectedIds || []).slice()
    const idx = selected.indexOf(id)
    if (idx >= 0) selected.splice(idx, 1)
    else selected.push(id)
    this.setData({ selectedIds: selected })
    this.syncChips(this.data.owners)
    this.load(true)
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
    const selected = (this.data.selectedIds || []).slice()
    const multi = selected.length > 1
    const onlyOther = selected.length === 1 && Number(selected[0]) !== 0
    if (showMask) base.showLoading(this, multi || onlyOther ? '正在加载账本…' : '正在加载明细…')
    this.setData({ multiView: multi, onlyOther })
    const range = this.getRange()
    const seq = (this._seq || 0) + 1
    this._seq = seq
    const vBill = cache.getVersion('bill')
    const baseParams = {
      start: range.start,
      end: range.end,
      page: 1,
      pageSize: 1000
    }

    // 勾选几个账本就拉几个，合并展示
    const owners = this.data.owners || []
    const targets = selected.map(id => {
      const ledgerId = Number(id)
      if (ledgerId === 0) return { id: 0 }
      const index = owners.findIndex(item => Number(item.id) === ledgerId)
      return {
        id: ledgerId,
        name: index >= 0 ? owners[index].nickName : '好友',
        tone: ((index >= 0 ? index : 0) % 4) + 1
      }
    })

    let permissionLost = false
    return getApp().ensureReady()
      .then(() => Promise.all(targets.map(target => {
        const params = Object.assign({}, baseParams)
        if (target.id > 0) params.ownerId = target.id
        return api.get('/bills', params)
          .then(res => tagBills(res.list, target, multi))
          .catch(err => {
            // 多选时某个好友授权失效，跳过该账本，其余照常显示
            if (multi && err && err.code === 'NO_SHARE_PERMISSION') {
              permissionLost = true
              return []
            }
            throw err
          })
      })))
      .then(chunks => {
        if (seq !== this._seq) return
        let list = []
        chunks.forEach(part => { list = list.concat(part) })
        if (multi) {
          list.sort((a, b) => {
            const dateA = String(a.transactionDate || '')
            const dateB = String(b.transactionDate || '')
            if (dateA !== dateB) return dateB.localeCompare(dateA)
            if (Number(a.ledgerId) !== Number(b.ledgerId)) return Number(a.ledgerId) - Number(b.ledgerId)
            return Number(b.id) - Number(a.id)
          })
        }
        this._vBill = vBill
        this._loaded = true
        this._rawList = list
        this.render(list, range)
        this.setData({ loading: false })
        if (permissionLost) {
          base.toast(this, 'error', '部分账本权限已失效')
          this.loadOwners(true)
        }
      })
      .catch(err => {
        if (seq !== this._seq) return
        if (err && err.code === 'NO_SHARE_PERMISSION') {
          // 授权被取消，回到只看自己的账本
          this.setData({ selectedIds: [0] })
          this.syncChips(this.data.owners)
          base.toast(this, 'error', '没有查看权限', '对方可能已取消授权')
          this.load(false)
          return
        }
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
    const ledgerId = Number(e.currentTarget.dataset.owner) || 0
    const bill = (this._rawList || []).filter(item =>
      Number(item.id) === id && Number(item.ledgerId) === ledgerId)[0]
    if (!bill) return
    // 合看时自己的记录仍可编辑，别人的只能看
    if (ledgerId !== 0) {
      base.toast(this, 'info', '他人账本仅可查看')
      return
    }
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
    const ledgerId = Number(e.currentTarget.dataset.owner) || 0
    if (ledgerId !== 0) {
      base.toast(this, 'info', '他人账本仅可查看')
      return
    }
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

/** 给账单打上来源账本标记：合看时用于行底色和只读判断 */
function tagBills(list, target, merged) {
  const tone = merged ? (target.id === 0 ? 0 : (target.tone || 1)) : 0
  return (Array.isArray(list) ? list : []).map(item => Object.assign({}, item, {
    uid: target.id + '-' + item.id,
    ledgerId: target.id,
    ledgerName: merged ? (target.id === 0 ? '我的' : (target.name || '好友')) : (target.name || ''),
    toneClass: merged ? 'record-tone-' + tone : ''
  }))
}
