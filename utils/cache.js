const config = require('./config')

const KEY = 'wn_cache_v1'

const DEFAULT_ICON_BASE = {
  category: config.CATEGORY_ICON_BASE,
  paymentMethod: config.PAYMENT_ICON_BASE,
  categoryCount: config.CATEGORY_ICON_COUNT,
  paymentCount: config.PAYMENT_ICON_COUNT
}

let state = {
  user: null,
  categories: [],
  paymentMethods: [],
  iconBase: Object.assign({}, DEFAULT_ICON_BASE)
}

let loaded = false
// 全局数据版本号：任何页面都可以根据版本变化判断是否需要刷新
let versions = { bill: 0, dict: 0, stats: 0, overview: 0 }

const IMPACT = {
  bill: ['bill', 'stats', 'overview'],
  dict: ['dict', 'bill', 'stats', 'overview'],
  stats: ['stats', 'overview'],
  overview: ['overview']
}

function normalizeList(list, base) {
  return (Array.isArray(list) ? list : []).map(item => {
    const iconId = Number(item.iconId) >= 1 ? Number(item.iconId) : 1
    return Object.assign({}, item, {
      iconId,
      iconUrl: item.iconUrl || base + iconId + '.png'
    })
  })
}

function normalizeIconBase(base) {
  const input = base || {}
  // 兼容旧缓存里的单一 count 字段
  const legacyCount = Number(input.count) || 0
  return {
    category: input.category || DEFAULT_ICON_BASE.category,
    paymentMethod: input.paymentMethod || DEFAULT_ICON_BASE.paymentMethod,
    categoryCount: Number(input.categoryCount) || legacyCount || config.CATEGORY_ICON_COUNT,
    paymentCount: Number(input.paymentCount) || legacyCount || config.PAYMENT_ICON_COUNT
  }
}

function load() {
  if (loaded) return state
  loaded = true
  try {
    const cached = wx.getStorageSync(KEY)
    if (cached && typeof cached === 'object') {
      state.user = cached.user || null
      state.iconBase = normalizeIconBase(cached.iconBase)
      state.categories = normalizeList(cached.categories, state.iconBase.category)
      state.paymentMethods = normalizeList(cached.paymentMethods, state.iconBase.paymentMethod)
    }
  } catch (e) { /* ignore */ }
  return state
}

function save() {
  try {
    wx.setStorageSync(KEY, state)
  } catch (e) { /* ignore */ }
}

function setBootstrap(data) {
  if (!data) return
  load()
  if (data.user !== undefined && data.user !== null) state.user = data.user
  if (Array.isArray(data.categories)) {
    state.iconBase = normalizeIconBase(data.iconBase || state.iconBase)
    state.categories = normalizeList(data.categories, state.iconBase.category)
  }
  if (Array.isArray(data.paymentMethods)) {
    state.iconBase = normalizeIconBase(data.iconBase || state.iconBase)
    state.paymentMethods = normalizeList(data.paymentMethods, state.iconBase.paymentMethod)
  }
  if (data.iconBase) state.iconBase = normalizeIconBase(data.iconBase)
  save()
}

function getUser() {
  load()
  return state.user
}

function getCategories(direction, onlyActive) {
  load()
  return state.categories.filter(item => {
    if (direction && Number(item.direction) !== Number(direction)) return false
    if (onlyActive && Number(item.status) !== 1) return false
    return true
  })
}

function getPayments(direction, onlyActive) {
  load()
  return state.paymentMethods.filter(item => {
    if (direction && Number(item.direction) !== Number(direction)) return false
    if (onlyActive && Number(item.status) !== 1) return false
    return true
  })
}

function findCategory(id) {
  if (!id) return null
  load()
  return state.categories.filter(item => Number(item.id) === Number(id))[0] || null
}

function findPayment(id) {
  if (!id) return null
  load()
  return state.paymentMethods.filter(item => Number(item.id) === Number(id))[0] || null
}

function iconFor(kind, iconId) {
  const base = kind === 'payment' ? state.iconBase.paymentMethod : state.iconBase.category
  const id = Number(iconId) >= 1 ? Number(iconId) : 1
  return base + id + '.png'
}

function defaultIcon(kind) {
  return iconFor(kind, 1)
}

function getIconBase(kind) {
  load()
  return kind === 'payment' ? state.iconBase.paymentMethod : state.iconBase.category
}

function getIconCount(kind) {
  load()
  return kind === 'payment' ? state.iconBase.paymentCount : state.iconBase.categoryCount
}

function markDirty(scope) {
  const scopes = IMPACT[scope] || [scope]
  scopes.forEach(item => {
    versions[item] = (versions[item] || 0) + 1
  })
}

/** 读取数据版本号，用于页面判断是否需要重新拉取 */
function getVersion(scope) {
  return versions[scope] || 0
}

/** 全部失效（重新登录 / 手动重试时使用） */
function resetDirty() {
  Object.keys(versions).forEach(key => {
    versions[key] += 1
  })
}

module.exports = {
  load,
  setBootstrap,
  getUser,
  getCategories,
  getPayments,
  findCategory,
  findPayment,
  iconFor,
  defaultIcon,
  getIconBase,
  getIconCount,
  markDirty,
  getVersion,
  resetDirty
}
