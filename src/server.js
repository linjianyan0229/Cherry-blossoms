const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { WebSocket, WebSocketServer } = require('ws');
const { createWebSocketHeartbeat } = require('./websocket-heartbeat');
const { createSessionStore, sessionIdForToken, scheduleSessionExpiry, SESSION_DURATION_MS } = require('./session-store');
const { createMediaRateLimiter, resolveEventMedia } = require('./event-media');
const { connectionMetadata, createNapcatConfig, normalizeConnectionUrl } = require('./connection-config');
const { authorizeReplyAction, createBotSettingsStore, eligiblePrivateAutoReply, oneBotId } = require('./bot-settings');
const { createProviderSettingsStore } = require('./provider-settings');
const { config: releaseConfig, CURRENT_VERSION, createReleaseChecker, newerVersion } = require('./releases');
const { createUpdateControl } = require('./update-control');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'dist');
const PORTS = { web: 3003, reverseWs: 3004, dashboardWs: 3005, httpEvents: 3006 };
const ACCESS_TOKEN = process.env.ONEBOT_ACCESS_TOKEN || 'preview-only-change-me';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'Cherry-blossoms-cat';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Cherry-blossoms-cat';
const HTTP_SECRET = process.env.ONEBOT_HTTP_SECRET || '';
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';
const ALLOWED_ACTIONS = new Set(['get_login_info', 'get_status', 'get_version_info', 'send_private_msg', 'send_group_msg']);
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_EVENTS = 100;
const MAX_LOGS = 200;
const MAX_AUTO_REPLY_CONCURRENCY = 3;
const MAX_AUTO_REPLY_PER_USER_PER_MINUTE = 5;
const AUTO_REPLY_HISTORY_MESSAGES = 20;
const AUTO_REPLY_HISTORY_CHARS = 16_000;
const AUTO_REPLY_CONVERSATION_TTL_MS = 30 * 60_000;
const events = [];
const eventSourceSelfIds = new WeakMap();
const mediaRateAllowed = createMediaRateLimiter();
const logs = [];
const pendingActions = new Map();
const rateLimits = new Map();
const autoReplyEvents = new Map();
const autoReplyRateLimits = new Map();
const autoReplyConversations = new Map();
const activeAutoReplyUsers = new Set();
const loginAttempts = new Map();
const sessionStorePath = process.env.SESSION_STORE_PATH || path.join(ROOT, 'data', 'sessions.json');
const sessions = createSessionStore({
  filePath: sessionStorePath,
  username: ADMIN_USERNAME,
  password: ADMIN_PASSWORD,
});
const botSettings = createBotSettingsStore({
  filePath: process.env.BOT_SETTINGS_PATH || path.join(path.dirname(sessionStorePath), 'bot-settings.json'),
});
const providerSettings = createProviderSettingsStore({
  filePath: process.env.PROVIDER_SETTINGS_PATH || path.join(path.dirname(sessionStorePath), 'provider-settings.json'),
});
const dashboardClients = new Set();
const releaseChecker = createReleaseChecker();
const updateControl = createUpdateControl({ directory: process.env.UPDATE_STATE_DIR || '' });
function systemVersionInfo() {
  const checked = releaseChecker.get();
  const release = checked.checked_at ? checked : updateControl.getRelease();
  return { current_version: CURRENT_VERSION, repository: releaseConfig.repository, ...release,
    update_available: Boolean(release.latest && newerVersion(release.latest.version, CURRENT_VERSION)), updater: updateControl.get() };
}
const reverseClients = new Set();
const websocketHeartbeat = createWebSocketHeartbeat();
let accountProfileRequest = null;
let accountProfileUpdatedAt = 0;

let state = {
  status: 'disconnected',
  self_id: null,
  client_role: null,
  connected_at: null,
  last_event_at: null,
  last_heartbeat_at: null,
  account_online: null,
  account_good: null,
  account_status_at: null,
  account_profile: null,
  event_count: 0,
  last_error: null,
};

function nowIso() { return new Date().toISOString(); }
function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function requestToken(req) {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : '';
}
function requestSessionId(req) {
  const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map(part => {
    const i = part.indexOf('=');
    if (i < 0) return ['', ''];
    try { return [part.slice(0, i).trim(), decodeURIComponent(part.slice(i + 1).trim())]; }
    catch { return ['', '']; }
  }));
  return sessionIdForToken(cookies.ob_session || '');
}
function isOneBotAuthorized(req) { return safeEqual(requestToken(req), ACCESS_TOKEN); }
function revokeSession(sessionId) {
  try {
    sessions.delete(sessionId);
  } finally {
    for (const client of dashboardClients) {
      if (client.sessionId === sessionId) sendWsClose(client, 1008, 'Session ended');
    }
  }
}
function dashboardSession(req) {
  const sessionId = requestSessionId(req);
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    try { revokeSession(sessionId); } catch { console.error('Could not persist expired session cleanup.'); }
    return null;
  }
  return session;
}
function isDashboardAuthorized(req) { return Boolean(dashboardSession(req)); }
function sessionCookie(sessionId, maxAge = SESSION_DURATION_MS / 1000) {
  return `ob_session=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`;
}
function loginRateAllowed(ip) {
  const current = Date.now();
  const recent = (loginAttempts.get(ip) || []).filter(ts => current - ts < 60_000);
  if (recent.length >= 10) return false;
  recent.push(current);
  loginAttempts.set(ip, recent);
  return true;
}
setInterval(() => {
  const current = Date.now();
  for (const [sessionId, session] of sessions) {
    if (session.expiresAt <= current) {
      try { revokeSession(sessionId); } catch { console.error('Could not persist expired session cleanup.'); }
    }
  }
  try { sessions.flush(); } catch { console.error('Could not persist pending session cleanup.'); }
  for (const [ip, attempts] of loginAttempts) {
    if (attempts.every(ts => current - ts >= 60_000)) loginAttempts.delete(ip);
  }
  for (const [key, receivedAt] of autoReplyEvents) {
    if (current - receivedAt >= AUTO_REPLY_CONVERSATION_TTL_MS) autoReplyEvents.delete(key);
  }
  for (const [key, conversation] of autoReplyConversations) {
    if (current - conversation.updatedAt >= AUTO_REPLY_CONVERSATION_TTL_MS) autoReplyConversations.delete(key);
  }
}, 60_000).unref();
function sendJson(res, statusCode, value, headers = {}) {
  const body = JSON.stringify(value);
  res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body), ...headers });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) reject(Object.assign(new Error('Request body is too large.'), { statusCode: 413 }));
      else resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}
function getClientIp(req) { return req.socket.remoteAddress || 'unknown'; }
function actionRateAllowed(ip) {
  const current = Date.now();
  const recent = (rateLimits.get(ip) || []).filter(ts => current - ts < 60_000);
  if (recent.length >= 12) return false;
  recent.push(current);
  rateLimits.set(ip, recent);
  return true;
}
function appendLog(level, category, message, details = {}) {
  const item = { id: crypto.randomUUID(), at: nowIso(), level, category, message, details };
  logs.unshift(item);
  if (logs.length > MAX_LOGS) logs.length = MAX_LOGS;
  publish({ type: 'log', data: item });
  return item;
}
function publish(update) {
  const packet = JSON.stringify(update);
  for (const client of dashboardClients) {
    if (client.readyState === WebSocket.OPEN) client.send(packet);
  }
}
function resetAccountStatus() {
  state.account_online = null;
  state.account_good = null;
  state.account_status_at = null;
}
function resetAccountProfile() {
  state.account_profile = null;
  accountProfileUpdatedAt = 0;
  accountProfileRequest = null;
}
function updateAccountStatus(status, selfId, receivedAt = nowIso()) {
  // A live transport and good=true do not establish QQ account presence.
  if (state.self_id !== null && String(selfId ?? '') !== String(state.self_id)) return false;
  if (state.self_id === null && selfId != null) state.self_id = String(selfId);
  state.account_online = typeof status?.online === 'boolean' ? status.online : null;
  state.account_good = typeof status?.good === 'boolean' ? status.good : null;
  state.account_status_at = receivedAt;
  return true;
}
function summarizeEvent(payload, source, client = null) {
  const receivedAt = nowIso();
  if (source !== 'preview' && payload?.post_type === 'meta_event' && payload?.meta_event_type === 'heartbeat') {
    const selfId = client?.onebotSelfId ?? payload.self_id;
    const matchesClient = !client?.onebotSelfId || payload.self_id == null || String(payload.self_id) === client.onebotSelfId;
    if (matchesClient && updateAccountStatus(payload.status, selfId, receivedAt)) state.last_heartbeat_at = receivedAt;
    publish({ type: 'state', data: publicState() });
    return;
  }
  const item = { id: crypto.randomUUID(), received_at: receivedAt, source, payload };
  if (client?.onebotSelfId) eventSourceSelfIds.set(item, client.onebotSelfId);
  else if (source === 'http-post' && oneBotId(payload?.self_id)) eventSourceSelfIds.set(item, oneBotId(payload.self_id));
  events.unshift(item);
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  state.last_event_at = item.received_at;
  state.event_count += 1;
  if (source !== 'preview') appendLog('info', 'event', `${payload?.post_type || 'unknown'}${payload?.message_type ? ` / ${payload.message_type}` : ''}`, {
    source,
    self_id: payload?.self_id ?? null,
    user_id: payload?.user_id ?? null,
    group_id: payload?.group_id ?? null,
    post_type: payload?.post_type ?? null,
    payload,
  });
  publish({ type: 'event', data: item });
  publish({ type: 'state', data: publicState() });
  queuePrivateAutoReply(item);
}
function publicState() {
  return {
    ...state,
    active_connections: reverseClients.size,
    api_available: Boolean(findReverseClient()),
  };
}
function isOneBotEvent(value) { return value && typeof value === 'object' && typeof value.post_type === 'string'; }
function validateAction(action, params) {
  if (!ALLOWED_ACTIONS.has(action)) return 'This action is not enabled in the web console.';
  if (!params || typeof params !== 'object' || Array.isArray(params)) return 'params must be a JSON object.';
  if (action === 'send_private_msg' || action === 'send_group_msg') {
    const key = action === 'send_private_msg' ? 'user_id' : 'group_id';
    const target = params[key];
    if (!(typeof target === 'string' || Number.isSafeInteger(target)) || String(target).trim().length === 0 || String(target).length > 32) return `${key} must be a non-empty ID.`;
    if (typeof params.message !== 'string' || !params.message.trim() || params.message.length > 2000) return 'message must contain 1–2000 characters.';
  }
  return null;
}
function findReverseClient(selfId = state.self_id) {
  for (const client of reverseClients) {
    const role = String(client.onebotRole || '').toLowerCase();
    if (client.onebotSelfId === selfId && client.readyState === WebSocket.OPEN && (role === 'api' || role === 'universal')) return client;
  }
  return null;
}
function currentConnectionMetadata() {
  return connectionMetadata({
    publicWsUrl: process.env.ONEBOT_PUBLIC_WS_URL || '',
    advertisedHost: process.env.ONEBOT_ADVERTISED_HOST || '',
    connectedUrl: findReverseClient()?.onebotConnectionUrl || '',
  });
}
function handleAction(action, params, { client = findReverseClient(), logResponse = true } = {}) {
  if (!client) return Promise.reject(Object.assign(new Error('No OneBot reverse WebSocket is connected.'), { statusCode: 503 }));
  const echo = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingActions.delete(echo);
      reject(Object.assign(new Error('OneBot action timed out.'), { statusCode: 504 }));
    }, 12_000);
    pendingActions.set(echo, { resolve, reject, timeout, action, client, logResponse });
    const packet = { action, params, echo };
    client.send(JSON.stringify(packet), error => {
      if (!error) return;
      clearTimeout(timeout);
      pendingActions.delete(echo);
      reject(Object.assign(new Error('Could not write to OneBot connection.'), { statusCode: 502 }));
    });
  });
}

function rememberAutoReplyEvent(key) {
  autoReplyEvents.set(key, Date.now());
  while (autoReplyEvents.size > 1000) autoReplyEvents.delete(autoReplyEvents.keys().next().value);
}

function allowAutomaticReply(sourceSelfId, userId) {
  const key = `${sourceSelfId}:${userId}`;
  const now = Date.now();
  const recent = (autoReplyRateLimits.get(key) || []).filter(at => now - at < 60_000);
  if (recent.length >= MAX_AUTO_REPLY_PER_USER_PER_MINUTE) return false;
  recent.push(now);
  autoReplyRateLimits.set(key, recent);
  if (autoReplyRateLimits.size > 1000) {
    for (const [candidate, attempts] of autoReplyRateLimits) {
      if (attempts.every(at => now - at >= 60_000)) autoReplyRateLimits.delete(candidate);
      if (autoReplyRateLimits.size <= 1000) break;
    }
  }
  return true;
}

function boundedConversation(history, message) {
  const messages = [...history, { role: 'user', content: message }];
  const countCharacters = () => messages.reduce((total, item) => total + item.content.length, 0);
  while (messages.length > AUTO_REPLY_HISTORY_MESSAGES || countCharacters() > AUTO_REPLY_HISTORY_CHARS) messages.shift();
  return messages;
}

function queuePrivateAutoReply(event) {
  const settings = botSettings.get();
  const sourceSelfId = eventSourceSelfIds.get(event);
  const eligibility = eligiblePrivateAutoReply(settings, { event, sourceSelfId, currentSelfId: state.self_id });
  if (!eligibility) return;
  // HTTP POST events can establish event provenance, but only an authenticated
  // reverse API/Universal connection can actually deliver the reply.
  if (!findReverseClient(eligibility.sourceSelfId)) return;
  const payload = event.payload;
  const messageIdentity = payload.message_id == null ? event.id : String(payload.message_id).slice(0, 128);
  const receiptKey = `${eligibility.sourceSelfId}:${eligibility.userId}:${messageIdentity}`;
  if (autoReplyEvents.has(receiptKey) || activeAutoReplyUsers.has(`${eligibility.sourceSelfId}:${eligibility.userId}`)
    || activeAutoReplyUsers.size >= MAX_AUTO_REPLY_CONCURRENCY) return;
  if (!allowAutomaticReply(eligibility.sourceSelfId, eligibility.userId)) return;
  rememberAutoReplyEvent(receiptKey);
  activeAutoReplyUsers.add(`${eligibility.sourceSelfId}:${eligibility.userId}`);
  void processPrivateAutoReply(event, eligibility).finally(() => {
    activeAutoReplyUsers.delete(`${eligibility.sourceSelfId}:${eligibility.userId}`);
  });
}

async function processPrivateAutoReply(event, eligibility) {
  try {
    const providerSelection = providerSettings.get();
    const conversationKey = `${eligibility.sourceSelfId}:${eligibility.userId}:${providerSelection.active_provider || ''}:${providerSelection.active_model || ''}`;
    const prior = autoReplyConversations.get(conversationKey);
    const history = prior && Date.now() - prior.updatedAt < AUTO_REPLY_CONVERSATION_TTL_MS ? prior.messages : [];
    const messages = boundedConversation(history, eligibility.message);
    const reply = await providerSettings.generateReply(messages);
    const currentEvent = events.find(item => item.id === event.id);
    const currentSettings = botSettings.get();
    const currentEligibility = eligiblePrivateAutoReply(currentSettings, {
      event: currentEvent, sourceSelfId: eventSourceSelfIds.get(currentEvent), currentSelfId: state.self_id,
    });
    if (!currentEligibility || currentEligibility.userId !== eligibility.userId || currentEligibility.message !== eligibility.message) return;
    const client = findReverseClient(currentEligibility.sourceSelfId);
    if (!client) return;
    const params = {
      user_id: currentEligibility.userId,
      message: [{ type: 'text', data: { text: reply } }],
    };
    authorizeReplyAction(currentSettings, {
      action: 'send_private_msg', params, eventId: currentEvent.id, event: currentEvent,
      sourceSelfId: currentEligibility.sourceSelfId, currentSelfId: state.self_id,
    });
    const result = await handleAction('send_private_msg', params, { client, logResponse: false });
    if (result.status !== 'ok' || result.retcode !== 0) {
      appendLog('error', 'auto-reply', '自动回复发送失败。', { source: 'auto-reply', retcode: result.retcode ?? null });
      return;
    }
    const nextMessages = [...messages, { role: 'assistant', content: reply }];
    while (nextMessages.length > AUTO_REPLY_HISTORY_MESSAGES
      || nextMessages.reduce((total, item) => total + item.content.length, 0) > AUTO_REPLY_HISTORY_CHARS) nextMessages.shift();
    autoReplyConversations.set(conversationKey, { messages: nextMessages, updatedAt: Date.now() });
    while (autoReplyConversations.size > 500) autoReplyConversations.delete(autoReplyConversations.keys().next().value);
    appendLog('success', 'auto-reply', '已发送私聊自动回复。', { source: 'auto-reply', user_id: currentEligibility.userId });
  } catch (error) {
    appendLog('error', 'auto-reply', error?.message || '自动回复失败。', { source: 'auto-reply' });
  }
}
function completeActionResponse(packet, client) {
  if (!packet || packet.echo === undefined) return false;
  const key = String(packet.echo);
  const pending = pendingActions.get(key);
  if (!pending || pending.client !== client) return false;
  clearTimeout(pending.timeout);
  pendingActions.delete(key);
  const result = { status: packet.status, retcode: packet.retcode, data: packet.data ?? null, message: packet.message ?? null, wording: packet.wording ?? null };
  if (pending.logResponse) appendLog(packet.status === 'ok' && packet.retcode === 0 ? 'success' : 'error', 'api', `← ${pending.action} (${packet.status || 'unknown'})`, {
    source: 'reverse-ws', action: pending.action, echo: packet.echo, retcode: packet.retcode, data: packet.data ?? null, payload: packet,
  });
  if (pending.action === 'get_status' && packet.status === 'ok' && packet.retcode === 0
    && updateAccountStatus(packet.data, client.onebotSelfId)) {
    publish({ type: 'state', data: publicState() });
  }
  pending.resolve(result);
  return true;
}
function refreshAccountProfile() {
  const client = findReverseClient();
  if (!client) return Promise.resolve(state.account_profile);
  if (accountProfileRequest?.client === client) return accountProfileRequest.promise;
  if (state.account_profile && Date.now() - accountProfileUpdatedAt < 60_000) return Promise.resolve(state.account_profile);
  const selfId = state.self_id;
  const isCurrent = () => findReverseClient() === client && state.self_id === selfId;
  const request = { client, promise: null };
  request.promise = (async () => {
    const login = await handleAction('get_login_info', {});
    if (!isCurrent()) return null;
    if (login.status !== 'ok' || login.retcode !== 0 || login.data?.user_id == null) {
      throw Object.assign(new Error('Could not load the bot account profile.'), { statusCode: 502 });
    }
    const userId = String(login.data.user_id);
    if (!/^\d{1,32}$/.test(userId) || (selfId != null && userId !== String(selfId))) {
      throw Object.assign(new Error('Bot account profile does not match the connected account.'), { statusCode: 502 });
    }
    const profile = {
      user_id: userId,
      nickname: typeof login.data.nickname === 'string' ? login.data.nickname : null,
      avatar_url: `https://q.qlogo.cn/headimg_dl?dst_uin=${userId}&spec=640&img_type=jpg`,
      level: null,
    };
    // Publish basic identity immediately; optional extended details may be unavailable.
    state.account_profile = profile;
    publish({ type: 'state', data: publicState() });
    try {
      const details = await handleAction('get_stranger_info', { user_id: userId, no_cache: true });
      if (!isCurrent()) return null;
      if (details.status === 'ok' && details.retcode === 0
        && (details.data?.user_id == null || String(details.data.user_id) === userId)) {
        const level = details.data?.qqLevel ?? details.data?.level;
        if (Number.isSafeInteger(level) && level >= 0) profile.level = level;
      }
    } catch {
      if (!isCurrent()) return null;
    }
    if (!isCurrent()) return null;
    state.account_profile = profile;
    accountProfileUpdatedAt = Date.now();
    publish({ type: 'state', data: publicState() });
    return profile;
  })().finally(() => {
    if (accountProfileRequest === request) accountProfileRequest = null;
  });
  accountProfileRequest = request;
  return request.promise;
}
function parseJson(raw) {
  try { return JSON.parse(raw.toString('utf8')); } catch { return null; }
}
function sendWsClose(client, code, reason) {
  if (client.readyState === WebSocket.OPEN) client.close(code, reason);
}
function authorizeUpgrade(req, socket, authorize) {
  if (authorize(req)) return true;
  socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
  socket.destroy();
  return false;
}
function upgradeOnlyOn(server, expectedPath, wss, onConnection, authorize = isOneBotAuthorized) {
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== expectedPath) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!authorizeUpgrade(req, socket, authorize)) return;
    wss.handleUpgrade(req, socket, head, ws => onConnection(ws, req));
  });
}

const appServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health' && req.method === 'GET') return sendJson(res, 200, { status: 'ok' });
  if (url.pathname === '/api/session' && req.method === 'POST') {
    if (!loginRateAllowed(getClientIp(req))) return sendJson(res, 429, { error: '登录尝试过于频繁，请一分钟后再试。' }, { 'retry-after': '60' });
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.username !== 'string' || typeof body.password !== 'string') {
        return sendJson(res, 401, { error: '用户名或密码错误。' });
      }
      const usernameMatches = safeEqual(body.username, ADMIN_USERNAME);
      const passwordMatches = safeEqual(body.password, ADMIN_PASSWORD);
      if (!usernameMatches || !passwordMatches) return sendJson(res, 401, { error: '用户名或密码错误。' });
      revokeSession(requestSessionId(req));
      const { token, durationMs } = sessions.create(body.remember === true);
      return sendJson(res, 200, { ok: true }, { 'set-cookie': sessionCookie(token, durationMs / 1000) });
    } catch (error) {
      return sendJson(res, error.statusCode || 400, { error: error.statusCode === 503
        ? '暂时无法保存登录状态，请稍后重试。'
        : error.statusCode === 413 ? error.message : 'Invalid request body.' });
    }
  }
  if (url.pathname === '/api/session' && req.method === 'DELETE') {
    try {
      revokeSession(requestSessionId(req));
      return sendJson(res, 200, { ok: true }, { 'set-cookie': sessionCookie('', 0) });
    } catch {
      return sendJson(res, 503, { error: '暂时无法完成登录状态清理，请稍后重试。' }, { 'set-cookie': sessionCookie('', 0) });
    }
  }
  if (url.pathname.startsWith('/api/')) {
    if (!isDashboardAuthorized(req)) return sendJson(res, 401, { error: '请使用管理员账号登录。' });
    if (req.method === 'GET' && url.pathname === '/api/system/version') return sendJson(res, 200, systemVersionInfo());
    if (req.method === 'POST' && url.pathname === '/api/system/check-updates') {
      try { const release = await releaseChecker.check(); updateControl.saveRelease(release); return sendJson(res, 200, systemVersionInfo()); }
      catch (error) { return sendJson(res, error.statusCode || 502, { error: error.message }); }
    }
    if (req.method === 'PUT' && url.pathname === '/api/system/update-settings') {
      try { updateControl.saveSettings(JSON.parse((await readBody(req)).toString('utf8'))); return sendJson(res, 200, systemVersionInfo()); }
      catch (error) { return sendJson(res, error.statusCode || 400, { error: error instanceof SyntaxError ? '更新设置必须是有效 JSON。' : error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/system/update') {
      try {
        const body = JSON.parse((await readBody(req)).toString('utf8'));
        if (!body || Object.keys(body).length !== 1 || typeof body.version !== 'string') return sendJson(res, 400, { error: '请选择要更新的版本。' });
        const release = systemVersionInfo().latest;
        return sendJson(res, 202, updateControl.requestUpdate(body.version, release));
      } catch (error) { return sendJson(res, error.statusCode || 400, { error: error instanceof SyntaxError ? '更新请求必须是有效 JSON。' : error.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/settings') return sendJson(res, 200, { settings: botSettings.get() });
    if (req.method === 'PUT' && url.pathname === '/api/settings') {
      try {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (body?.auto_reply_enabled === true) {
          const readiness = providerSettings.replyConfigurationStatus();
          if (!readiness.ready) return sendJson(res, 400, { error: `无法启用自动回复。${readiness.error}` });
        }
        return sendJson(res, 200, { settings: botSettings.put(body) });
      } catch (error) {
        return sendJson(res, error.statusCode || 400, { error: error instanceof SyntaxError ? '设置请求必须是有效 JSON。' : error.message });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/providers') return sendJson(res, 200, providerSettings.get());
    if (req.method === 'PUT' && url.pathname === '/api/providers') {
      try {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        return sendJson(res, 200, providerSettings.put(body));
      } catch (error) {
        return sendJson(res, error.statusCode || 400, { error: error instanceof SyntaxError ? '供应商配置请求必须是有效 JSON。' : error.message });
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/providers/models') {
      try {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        return sendJson(res, 200, await providerSettings.fetchModels(body));
      } catch (error) {
        return sendJson(res, error.statusCode || 400, { error: error instanceof SyntaxError ? '获取模型请求必须是有效 JSON。' : error.message });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/connection-config') return sendJson(res, 200, currentConnectionMetadata());
    if (req.method === 'POST' && url.pathname === '/api/connection-config') {
      try {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (!body || typeof body !== 'object' || Array.isArray(body) || (body.host !== undefined && typeof body.host !== 'string')) {
          return sendJson(res, 400, { error: '请输入有效的服务器 IP、域名或 WebSocket 地址。' });
        }
        const endpoint = body.host?.trim() ? normalizeConnectionUrl(body.host) : currentConnectionMetadata().url;
        if (!endpoint) return sendJson(res, 400, { error: '请填写适配器可访问的服务器 IP、域名或完整 ws/wss 地址，不能使用监听地址或包含账号、查询参数的地址。' });
        return sendJson(res, 200, { url: endpoint, token: ACCESS_TOKEN, config: createNapcatConfig(endpoint, ACCESS_TOKEN) });
      } catch (error) {
        return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: '配置请求无效，请检查填写的地址后重试。' });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, { state: publicState(), access: { token_configured: true, preview_default: ACCESS_TOKEN === 'preview-only-change-me' } });
    if (req.method === 'GET' && url.pathname === '/api/events') return sendJson(res, 200, { events: events.slice(0, 50) });
    const mediaMatch = req.method === 'GET' && url.pathname.match(/^\/api\/events\/([^/]+)\/media$/);
    if (mediaMatch) {
      const segmentValues = url.searchParams.getAll('segment');
      if (segmentValues.length !== 1 || !/^(0|[1-9]\d*)$/.test(segmentValues[0]) || !Number.isSafeInteger(Number(segmentValues[0]))) {
        return sendJson(res, 400, { error: '媒体索引无效。' });
      }
      const event = events.find(item => item.id === mediaMatch[1]);
      if (!event) return sendJson(res, 404, { error: '该事件已过期或不存在，请刷新事件列表。' });
      if (!mediaRateAllowed(getClientIp(req))) {
        return sendJson(res, 429, { error: '媒体获取过于频繁，请一分钟后再试。' }, { 'retry-after': '60' });
      }
      try {
        const media = await resolveEventMedia(event, Number(segmentValues[0]), (action, params) => {
          const selfId = eventSourceSelfIds.get(event) ?? event.payload?.self_id;
          const client = selfId == null ? null : findReverseClient(String(selfId));
          return handleAction(action, params, { client, logResponse: false });
        });
        return sendJson(res, 200, media);
      } catch (error) {
        return sendJson(res, error.statusCode || 502, { error: error.message || '暂时无法获取该媒体。' });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/logs') return sendJson(res, 200, { logs: logs.slice(0, 80) });
    if (req.method === 'GET' && url.pathname === '/api/profile') {
      try { return sendJson(res, 200, { profile: await refreshAccountProfile() }); }
      catch (error) { return sendJson(res, error.statusCode || 502, { error: '暂时无法获取机器人资料，请稍后刷新。' }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/actions') {
      if (!actionRateAllowed(getClientIp(req))) return sendJson(res, 429, { error: 'Action limit reached. Try again in a minute.' });
      try {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const error = validateAction(body.action, body.params);
        if (error) return sendJson(res, 400, { error });
        const event = events.find(item => item.id === body.event_id);
        const sourceSelfId = authorizeReplyAction(botSettings.get(), {
          action: body.action, params: body.params, eventId: body.event_id, event,
          sourceSelfId: eventSourceSelfIds.get(event), currentSelfId: state.self_id,
        });
        const params = { ...body.params };
        delete params.event_id; // Console authorization context is never an upstream OneBot parameter.
        const result = await handleAction(body.action, params, sourceSelfId ? { client: findReverseClient(sourceSelfId) } : {});
        return sendJson(res, 200, { result });
      } catch (error) { return sendJson(res, error.statusCode || 400, { error: error.message || 'Invalid action request.' }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/demo-event') {
      summarizeEvent({
        time: Math.floor(Date.now() / 1000), self_id: 'preview-bot', post_type: 'message', message_type: 'group',
        sub_type: 'normal', message_id: crypto.randomInt(10000, 99999), group_id: 'preview-group', user_id: 'preview-user',
        message: [{ type: 'text', data: { text: '这是一条模拟事件；它不是来自 QQ。' } }, { type: 'at', data: { qq: 'preview-bot' } }],
        raw_message: '[CQ:at,qq=preview-bot] 这是一条模拟事件；它不是来自 QQ。', font: 0,
        sender: { user_id: 'preview-user', nickname: '预览访客', card: '', role: 'member' },
      }, 'preview');
      return sendJson(res, 201, { ok: true });
    }
    return sendJson(res, 404, { error: 'Not found.' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' });
  let relative;
  try { relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)); }
  catch { return sendJson(res, 400, { error: 'Invalid file path.' }); }
  if (relative.includes('\0') || relative.includes('\\')) return sendJson(res, 400, { error: 'Invalid file path.' });
  const filename = path.resolve(PUBLIC_DIR, relative);
  if (!filename.startsWith(`${PUBLIC_DIR}${path.sep}`)) return sendJson(res, 404, { error: 'Not found.' });
  fs.readFile(filename, (error, content) => {
    if (error) return sendJson(res, 404, { error: 'Not found.' });
    const ext = path.extname(filename);
    const types = {
      '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
      '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
      '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
    };
    const type = types[ext] || 'application/octet-stream';
    const cache = relative.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, { 'content-type': type, 'cache-control': cache, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    if (req.method === 'HEAD') return res.end();
    res.end(content);
  });
});

const reverseServer = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') return sendJson(res, 200, { status: 'ok' });
  return sendJson(res, 404, { error: 'Not found.' });
});
const reverseWss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES, perMessageDeflate: false });
upgradeOnlyOn(reverseServer, '/onebot/v11/ws', reverseWss, (ws, req) => {
  const selfId = req.headers['x-self-id'] || null;
  const role = req.headers['x-client-role'] || 'universal';
  ws.onebotRole = role;
  ws.onebotSelfId = selfId;
  ws.onebotConnectionUrl = normalizeConnectionUrl(`ws://${req.headers.host || ''}/onebot/v11/ws`);
  if (reverseClients.size === 0 || state.self_id !== selfId) {
    resetAccountStatus();
    resetAccountProfile();
    state.last_heartbeat_at = null;
  }
  reverseClients.add(ws);
  websocketHeartbeat.add(ws);
  state = { ...state, status: 'connected', self_id: selfId, client_role: role, connected_at: nowIso(), last_error: null };
  publish({ type: 'state', data: publicState() });
  ws.on('message', raw => {
    const packet = parseJson(raw);
    if (!packet) {
      return;
    }
    if (isOneBotEvent(packet)) summarizeEvent(packet, 'reverse-ws', ws);
    else if (!completeActionResponse(packet, ws)) appendLog('info', 'protocol', 'Received a OneBot packet.', { source: 'reverse-ws', payload: packet });
  });
  ws.on('error', error => {
    state = { ...state, last_error: 'WebSocket connection error.' };
    publish({ type: 'state', data: publicState() });
  });
  ws.on('close', () => {
    reverseClients.delete(ws);
    for (const [echo, pending] of pendingActions) {
      if (pending.client !== ws) continue;
      clearTimeout(pending.timeout);
      pending.reject(Object.assign(new Error('OneBot connection closed.'), { statusCode: 503 }));
      pendingActions.delete(echo);
    }
    if (reverseClients.size === 0) {
      state = { ...state, status: 'disconnected', client_role: null };
      resetAccountStatus();
      resetAccountProfile();
    } else if (![...reverseClients].some(client => client.onebotSelfId === state.self_id)) {
      const remaining = [...reverseClients][0];
      state = { ...state, self_id: remaining.onebotSelfId, client_role: remaining.onebotRole, last_heartbeat_at: null };
      resetAccountStatus();
      resetAccountProfile();
    }
    publish({ type: 'state', data: publicState() });
  });
});
reverseWss.on('connection', ws => ws.on('error', () => {}));

const dashboardServer = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') return sendJson(res, 200, { status: 'ok' });
  return sendJson(res, 404, { error: 'Not found.' });
});
const dashboardWss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
function connectDashboard(ws, req) {
  const session = dashboardSession(req);
  if (!session) return sendWsClose(ws, 1008, 'Session ended');
  ws.sessionId = session.id;
  const cancelExpiry = scheduleSessionExpiry(session.expiresAt, () => {
    try { revokeSession(session.id); } catch { console.error('Could not persist expired session cleanup.'); }
  });
  dashboardClients.add(ws);
  websocketHeartbeat.add(ws);
  ws.send(JSON.stringify({ type: 'snapshot', data: { state: publicState(), events: events.slice(0, 50), logs: logs.slice(0, 80) } }));
  ws.on('close', () => {
    cancelExpiry();
    dashboardClients.delete(ws);
  });
  ws.on('error', () => dashboardClients.delete(ws));
}
upgradeOnlyOn(appServer, '/stream', dashboardWss, connectDashboard, isDashboardAuthorized);
upgradeOnlyOn(dashboardServer, '/stream', dashboardWss, connectDashboard, isDashboardAuthorized);
dashboardWss.on('connection', ws => ws.on('error', () => {}));

const httpEventServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { status: 'ok' });
  if (req.method !== 'POST' || url.pathname !== '/onebot/v11/event') return sendJson(res, 404, { error: 'Not found.' });
  if (!isOneBotAuthorized(req)) return sendJson(res, 401, { error: 'Invalid or missing access token.' });
  try {
    const raw = await readBody(req);
    if (HTTP_SECRET) {
      const supplied = req.headers['x-signature'] || '';
      const expected = `sha1=${crypto.createHmac('sha1', HTTP_SECRET).update(raw).digest('hex')}`;
      if (!safeEqual(supplied, expected)) return sendJson(res, 401, { error: 'Invalid X-Signature.' });
    }
    const packet = JSON.parse(raw.toString('utf8'));
    if (!isOneBotEvent(packet)) return sendJson(res, 400, { error: 'Expected a OneBot 11 event object.' });
    summarizeEvent(packet, 'http-post');
    return sendJson(res, 200, { status: 'ok' });
  } catch (error) { return sendJson(res, error.statusCode || 400, { error: error.statusCode === 413 ? error.message : 'Invalid JSON event.' }); }
});

for (const [server, port, name] of [
  [appServer, PORTS.web, 'web/api'],
  [reverseServer, PORTS.reverseWs, 'reverse-websocket'],
  [dashboardServer, PORTS.dashboardWs, 'dashboard-websocket'],
  [httpEventServer, PORTS.httpEvents, 'http-events'],
]) {
  server.listen(port, '0.0.0.0', () => console.log(`${name} listening on 0.0.0.0:${port}`));
}

function shutdown() {
  websocketHeartbeat.stop();
  for (const client of [...reverseClients, ...dashboardClients]) sendWsClose(client, 1001, 'Server shutting down');
  for (const server of [appServer, reverseServer, dashboardServer, httpEventServer]) server.close();
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
