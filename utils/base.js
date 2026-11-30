const util = require('./util')
const cache = require('./cache')

/** 设置自定义 tabBar 选中项（兼容 Skyline 异步 / WebView 同步） */
function setTabBarActive(page, key) {
  if (!page || typeof page.getTabBar !== 'function') return
  const apply = tabBar => {
    if (tabBar && tabBar.setData) tabBar.setData({ active: key })
  }
  try {
    const maybe = page.getTabBar(tabBar => apply(tabBar))
    apply(maybe)
  } catch (e) { /* ignore */ }
}

/** 账单补充分类 / 支付方式 / 展示字段 */
function decorateBill(bill) {
  const category = cache.findCategory(bill.categoryId)
  const payment = cache.findPayment(bill.paymentMethodId)
  return Object.assign({}, bill, {
    // 他人账本由服务端带回主人的分类/支付方式，优先使用，避免用错本地字典
    catName: bill.categoryName || (category ? category.name : '未分类'),
    catIconUrl: bill.categoryIconUrl || (category ? category.iconUrl : cache.defaultIcon('category')),
    payName: bill.paymentName || (payment ? payment.name : '未指定'),
    payIconUrl: bill.paymentIconUrl || (payment ? payment.iconUrl : cache.defaultIcon('payment')),
    amountText: util.formatMoney(bill.amount),
    amountSigned: (Number(bill.direction) === 2 ? '+' : '-') + util.formatMoney(bill.amount),
    typeClass: Number(bill.direction) === 2 ? 'income' : 'expense',
    dateText: bill.transactionDate || ''
  })
}

function decorateBills(list) {
  return (Array.isArray(list) ? list : []).map(decorateBill)
}

function showLoading(page, text) {
  page.setData({
    loading: true,
    loadingText: text || '正在同步云端账本…'
  })
}

function hideLoading(page) {
  if (page.data.loading) page.setData({ loading: false })
}

function toast(page, type, title, desc) {
  const notice = page.selectComponent && page.selectComponent('#notice')
  if (notice && typeof notice[type] === 'function') notice[type](title, desc)
}

function confirm(page, options) {
  const notice = page.selectComponent && page.selectComponent('#notice')
  if (!notice) return Promise.resolve(false)
  return notice.confirm(options)
}

function handleError(page, err, title) {
  hideLoading(page)
  const message = (err && err.message) || '请稍后重试'
  toast(page, 'error', title || '加载失败', message)
  return message
}

module.exports = {
  setTabBarActive,
  decorateBill,
  decorateBills,
  showLoading,
  hideLoading,
  toast,
  confirm,
  handleError
}
