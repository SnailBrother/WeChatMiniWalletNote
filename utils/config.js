/**
 * 接口与静态资源地址配置
 * 部署时如果域名 / 端口变化，只需要改这里
 */
const ORIGIN = 'https://www.cqzypg.online:5208'

module.exports = {
  API_BASE: ORIGIN + '/api/WeChatMiniProgram',
  WS_URL: 'wss://www.cqzypg.online:5208/ws',
  REQUEST_TIMEOUT: 15000,
  CATEGORY_ICON_BASE: 'https://www.cqzypg.online/backend/images/WeChatMiniProgram/WalletNote/WalletNoteCategory/',
  PAYMENT_ICON_BASE: 'https://www.cqzypg.online/backend/images/WeChatMiniProgram/WalletNote/WalletNotePaymentMethod/',
  CATEGORY_ICON_COUNT: 11,
  PAYMENT_ICON_COUNT: 9
}
