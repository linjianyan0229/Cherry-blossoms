const DEFAULT_PATH = '/onebot/v11/ws'

export function normalizeConnectionUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u001f\u007f\\?#]/.test(value)) return ''
  const input = value.trim()
  if (!input) return ''
  let candidate
  let defaultPath = true
  if (/^wss?:\/\//i.test(input)) {
    const match = input.match(/^wss?:\/\/([^/]+)/i)
    if (!match?.[1] || match[1].includes('@')) return ''
    candidate = input
    defaultPath = input.length === match[0].length
  } else {
    if (/[\/@]/.test(input) || /^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return ''
    const authority = input.includes(':') && !input.startsWith('[') && input.split(':').length > 2 ? `[${input}]` : input
    candidate = `ws://${authority}`
    const explicitPort = authority.startsWith('[') ? /\]:\d+$/.test(authority) : /^[^:]+:\d+$/.test(authority)
    try {
      const url = new URL(candidate)
      if (!explicitPort) url.port = '3004'
      candidate = url.href
    } catch { return '' }
  }
  try {
    const url = new URL(candidate)
    if (!['ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash || url.port === '0') return ''
    if (['0.0.0.0', '[::]'].includes(url.hostname)) return ''
    if (!url.hostname.startsWith('[')) {
      const hostname = url.hostname.replace(/\.$/, '')
      if (!hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return ''
    }
    if (defaultPath) url.pathname = DEFAULT_PATH
    return url.href
  } catch { return '' }
}

export function connectionSourceLabel(source) {
  return {
    public_ws_url: '部署配置的 WebSocket 地址',
    advertised_host: '部署配置的绑定地址',
    active_connection: '当前适配器已使用的接入地址',
    manual: '填写适配器可访问的地址',
  }[source] || '填写适配器可访问的地址'
}

export function isLoopbackConnection(value) {
  const normalized = normalizeConnectionUrl(value)
  if (!normalized) return false
  const host = new URL(normalized).hostname
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host)
}

export function connectionConfigJson(config) {
  return JSON.stringify(config, null, 2)
}
