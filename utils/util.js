const WEEK = ['日', '一', '二', '三', '四', '五', '六']

function pad(n) {
  return n < 10 ? '0' + n : String(n)
}

/** 日期 -> YYYY-MM-DD */
function dateKey(date) {
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
}

/** YYYY-MM-DD -> Date */
function parseDate(str) {
  const parts = String(str).split('-')
  return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
}

function formatTime(date) {
  return pad(date.getHours()) + ':' + pad(date.getMinutes())
}

/** 金额格式化，带千分位，保留两位小数 */
function formatMoney(value) {
  const num = Number(value) || 0
  const parts = Math.abs(num).toFixed(2).split('.')
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return (num < 0 ? '-' : '') + parts[0] + '.' + parts[1]
}

/** 2026-11-27 -> 11月27日 周四 */
function dayLabel(dateStr) {
  const d = parseDate(dateStr)
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + WEEK[d.getDay()]
}

function addDays(date, n) {
  const d = new Date(date.getTime())
  d.setDate(d.getDate() + n)
  return d
}

function greeting() {
  const h = new Date().getHours()
  if (h < 6) return '夜深了'
  if (h < 11) return '早上好'
  if (h < 14) return '中午好'
  if (h < 18) return '下午好'
  return '晚上好'
}

function getStatusBarHeight() {
  try {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    return info.statusBarHeight || 20
  } catch (e) {
    return 20
  }
}

module.exports = {
  pad,
  dateKey,
  parseDate,
  formatTime,
  formatMoney,
  dayLabel,
  addDays,
  greeting,
  getStatusBarHeight
}
