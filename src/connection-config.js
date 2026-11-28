const DEFAULT_PATH = '/onebot/v11/ws';

function normalizeConnectionUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u001f\u007f\\?#]/.test(value)) return '';
  const input = value.trim();
  if (!input) return '';
  let candidate;
  let defaultPath = true;
  if (/^wss?:\/\//i.test(input)) {
    const match = input.match(/^wss?:\/\/([^/]+)/i);
    if (!match?.[1] || match[1].includes('@')) return '';
    candidate = input;
    defaultPath = input.length === match[0].length;
  } else {
    if (/[\/@]/.test(input) || /^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return '';
    const authority = input.includes(':') && !input.startsWith('[') && input.split(':').length > 2 ? `[${input}]` : input;
    candidate = `ws://${authority}`;
    const explicitPort = authority.startsWith('[') ? /\]:\d+$/.test(authority) : /^[^:]+:\d+$/.test(authority);
    try {
      const url = new URL(candidate);
      if (!explicitPort) url.port = '3004';
      candidate = url.href;
    } catch { return ''; }
  }
  try {
    const url = new URL(candidate);
    if (!['ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash || url.port === '0') return '';
    if (['0.0.0.0', '[::]'].includes(url.hostname)) return '';
    if (!url.hostname.startsWith('[')) {
      const hostname = url.hostname.replace(/\.$/, '');
      if (!hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return '';
    }
    if (defaultPath) url.pathname = DEFAULT_PATH;
    return url.href;
  } catch { return ''; }
}

function connectionMetadata({ publicWsUrl = '', advertisedHost = '', connectedUrl = '' } = {}) {
  for (const [value, source] of [[publicWsUrl, 'public_ws_url'], [advertisedHost, 'advertised_host']]) {
    if (!value) continue;
    const url = normalizeConnectionUrl(value);
    return { url, source, requires_host: !url };
  }
  let url = normalizeConnectionUrl(connectedUrl);
  if (url) {
    const hostname = new URL(url).hostname;
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]' || /^127\./.test(hostname)) url = '';
  }
  return { url, source: url ? 'active_connection' : 'manual', requires_host: !url };
}

function createNapcatConfig(url, token) {
  return {
    network: {
      websocketClients: [{
        name: 'onebot-desk', enable: true, url, messagePostFormat: 'array', reportSelfMessage: false,
        reconnectInterval: 5000, token, debug: false, heartInterval: 30000,
      }],
    },
  };
}

module.exports = { connectionMetadata, createNapcatConfig, normalizeConnectionUrl };
