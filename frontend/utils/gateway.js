export function getAccountOnline(bot = {}) {
  return typeof bot.account_online === 'boolean' ? bot.account_online : null
}

export function getGatewayPresentation(bot = {}, stateConfirmed = false) {
  if (!stateConfirmed) {
    return { label: '状态待同步', value: '待确认', note: '连接状态同步中', online: false, offline: false }
  }
  if (bot.status !== 'connected') {
    return { label: '网关未连接', value: '未连接', note: '等待适配器接入', online: false, offline: true }
  }
  const accountOnline = getAccountOnline(bot)
  if (accountOnline === false) {
    return { label: 'QQ 账号已离线', value: '账号离线', note: '网关通道已连接，请重新登录 QQ', online: false, offline: true }
  }
  if (accountOnline === true) {
    return { label: 'QQ 账号在线', value: '账号在线', note: `网关已连接 · QQ ${bot.self_id || '账号未知'}`, online: true, offline: false }
  }
  return { label: '账号状态待确认', value: '状态未知', note: '网关通道已连接，等待账号状态', online: false, offline: false }
}

export function canSendMessage(bot = {}) {
  return bot.status === 'connected' && Boolean(bot.api_available) && getAccountOnline(bot) !== false
}
