const api = require('../../utils/api')
const cache = require('../../utils/cache')
const ws = require('../../utils/ws')
const util = require('../../utils/util')
const base = require('../../utils/base')

const EDIT_KEY = 'wn_edit_bill'

Page({
  data: {
    statusBarHeight: 20,
    loading: true,
    loadingText: '正在准备记账…',
    type: 'expense',
    categories: [],
    payments: [],
    categoryId: 0,
    paymentMethodId: 0,
    amount: '',
    note: '',
    date: '',
    editing: false,
    editId: 0,
    keys: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del']
  },

  onLoad() {
    const now = new Date()
    this.setData({
      statusBarHeight: util.getStatusBarHeight(),
      date: util.dateKey(now)
    })

    this._offWs = ws.onChange(change => {
      if (!this._visible) return
      if (change.scope === 'dict') {
        this._vDict = cache.getVersion('dict')
        this.refreshDictionaries()
      }
    })
  },

  onUnload() {
    if (this._offWs) this._offWs()
  },

  onShow() {
    this._visible = true
    const pending = this.takeEditBill()
    if (pending) {
      this._pendingEdit = pending
    } else if (this.data.editing) {
      // 没有新的待编辑账单时，添加页始终回到“新增”状态
      this.resetToCreate()
    }
    if (!this._ready || cache.getVersion('dict') !== this._vDict || pending) {
      this.prepare()
    }
  },

  /** 已停留在添加页时再点“添加”tab，也回到新增状态 */
  onTabItemTap() {
    if (this.data.editing) this.resetToCreate()
  },

  onHide() {
    this._visible = false
  },

  /** 取出明细页传来的待编辑账单（取完即删，避免重复进入编辑态） */
  takeEditBill() {
    try {
      const bill = wx.getStorageSync(EDIT_KEY)
      if (bill && bill.id) {
        wx.removeStorageSync(EDIT_KEY)
        return bill
      }
    } catch (e) { /* ignore */ }
    return null
  },

  /** 用账单数据填充表单并进入编辑态 */
  applyEdit(bill) {
    const type = Number(bill.direction) === 2 ? 'income' : 'expense'
    this.setData({
      type,
      amount: String(Number(bill.amount) || ''),
      note: bill.note || '',
      date: bill.transactionDate || this.data.date,
      categoryId: Number(bill.categoryId) || 0,
      paymentMethodId: Number(bill.paymentMethodId) || 0,
      editing: true,
      editId: bill.id
    })
    this.refreshDictionaries()
  },

  resetToCreate() {
    this.setData({
      editing: false,
      editId: 0,
      amount: '',
      note: '',
      date: util.dateKey(new Date())
    })
  },

  cancelEdit() {
    this._pendingEdit = null
    this.resetToCreate()
    wx.switchTab({ url: '/pages/detail/detail' })
  },

  prepare() {
    return getApp().ensureReady()
      .then(() => {
        this._vDict = cache.getVersion('dict')
        this._ready = true
        if (this._pendingEdit) {
          const bill = this._pendingEdit
          this._pendingEdit = null
          this.applyEdit(bill)
        } else {
          this.refreshDictionaries()
        }
        this.setData({ loading: false })
      })
      .catch(err => {
        this.setData({ loading: false })
        base.handleError(this, err, '加载失败')
      })
  },

  refreshDictionaries() {
    const direction = this.data.type === 'income' ? 2 : 1
    const categories = cache.getCategories(direction, true)
    const payments = cache.getPayments(direction, true)

    const hasCategory = categories.some(item => item.id === this.data.categoryId)
    const hasPayment = payments.some(item => item.id === this.data.paymentMethodId)

    this.setData({
      categories,
      payments,
      categoryId: hasCategory ? this.data.categoryId : (categories[0] ? categories[0].id : 0),
      paymentMethodId: hasPayment ? this.data.paymentMethodId : (payments[0] ? payments[0].id : 0)
    })
  },

  switchType(e) {
    const type = e.currentTarget.dataset.type
    if (type === this.data.type) return
    this.setData({ type, categoryId: 0, paymentMethodId: 0 })
    this.refreshDictionaries()
  },

  chooseCategory(e) {
    this.setData({ categoryId: Number(e.currentTarget.dataset.id) })
  },

  choosePayment(e) {
    this.setData({ paymentMethodId: Number(e.currentTarget.dataset.id) })
  },

  /** 自绘数字键盘：避免苹果手机数字键盘无法输入小数点 */
  onKey(e) {
    const key = e.currentTarget.dataset.key
    let value = this.data.amount || ''

    if (key === 'del') {
      value = value.slice(0, -1)
    } else if (key === '.') {
      if (value.indexOf('.') >= 0) return
      value = (value || '0') + '.'
    } else {
      const dot = value.indexOf('.')
      if (dot >= 0 && value.length - dot - 1 >= 2) return
      if (value.replace('.', '').length >= 9) return
      value = value === '0' ? key : value + key
    }

    this.setData({ amount: value })
  },

  onNoteInput(e) {
    this.setData({ note: e.detail.value })
  },

  onDateChange(e) {
    this.setData({ date: e.detail.value })
  },

  save() {
    if (this._saving) return
    const amount = parseFloat(this.data.amount)

    if (!amount || amount <= 0) {
      base.toast(this, 'warn', '请输入金额', '金额需要大于 0')
      return
    }
    if (!this.data.categoryId) {
      base.toast(this, 'warn', '请选择分类')
      return
    }

    this._saving = true
    const editing = this.data.editing
    const payload = {
      direction: this.data.type === 'income' ? 2 : 1,
      amount: Math.round(amount * 100) / 100,
      categoryId: this.data.categoryId,
      paymentMethodId: this.data.paymentMethodId || 0,
      transactionDate: this.data.date,
      note: this.data.note.trim()
    }
    const request = editing
      ? api.put('/bills/' + this.data.editId, payload)
      : api.post('/bills', payload)

    request.then(() => {
      this._saving = false
      cache.markDirty('bill')
      if (editing) {
        base.toast(this, 'success', '修改成功', '记录已更新')
      } else {
        base.toast(this, 'success', '保存成功', this.data.type === 'income' ? '已记录一笔收入' : '已记录一笔支出')
      }
      this.setData({
        amount: '',
        note: '',
        editing: false,
        editId: 0
      })
      setTimeout(() => {
        wx.switchTab({ url: editing ? '/pages/detail/detail' : '/pages/home/home' })
      }, 700)
    }).catch(err => {
      this._saving = false
      base.handleError(this, err, editing ? '修改失败' : '保存失败')
    })
  }
})
