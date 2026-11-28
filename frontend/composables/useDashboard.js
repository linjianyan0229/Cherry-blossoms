import { getCurrentScope, onScopeDispose, ref } from 'vue'
import { readBotSettings } from '../utils/bot-settings.js'
import { normalizeProviderModels, normalizeProviderSettings } from '../utils/provider-settings.js'

const SESSION_EXPIRED = '登录会话已结束，请重新登录。'
const NETWORK_ERROR = '无法连接服务器，请检查网络后重试。'
const STREAM_INTERRUPTED = '实时连接中断，正在尝试重新连接。'
const ERROR_MESSAGES = {
  'Invalid request body.': '请求数据格式不正确。',
  'Invalid action request.': '操作请求格式不正确。',
  'Request body is too large.': '请求内容过大。',
  'This action is not enabled in the web console.': '控制台暂不支持此操作。',
  'params must be a JSON object.': '操作参数必须是 JSON 对象。',
  'user_id must be a non-empty ID.': '请输入有效的用户 ID。',
  'group_id must be a non-empty ID.': '请输入有效的群 ID。',
  'message must contain 1–2000 characters.': '消息内容须为 1 至 2000 个字符。',
  'No OneBot reverse WebSocket is connected.': 'OneBot 网关尚未连接，暂时无法执行操作。',
  'OneBot action timed out.': 'OneBot 操作超时，请稍后重试。',
  'Could not write to OneBot connection.': '无法向 OneBot 网关发送请求。',
  'OneBot connection closed.': 'OneBot 网关连接已断开。',
  'Action limit reached. Try again in a minute.': '操作过于频繁，请一分钟后重试。',
  'Not found.': '请求的接口不存在。',
  'Forbidden.': '没有执行此操作的权限。',
  'Method not allowed.': '此接口不支持该请求方式。',
}

function errorMessage(message, fallback) {
  if (typeof message !== 'string' || !message.trim()) return fallback
  return ERROR_MESSAGES[message] || (/[\u3400-\u9fff]/u.test(message) ? message : fallback)
}

function cancelledError() {
  return Object.assign(new Error('操作已取消。'), { name: 'AbortError' })
}

function mergeRecords(incoming, current, limit, timestamp) {
  const seen = new Set()
  return [...(Array.isArray(incoming) ? incoming : []), ...current]
    .filter(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false
      const key = item.id == null ? JSON.stringify(item) : String(item.id)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((left, right) => (Date.parse(right[timestamp]) || 0) - (Date.parse(left[timestamp]) || 0))
    .slice(0, limit)
}

export function useDashboard() {
  const authenticated = ref(false)
  const initializing = ref(true)
  const loading = ref(false)
  const bot = ref({})
  const events = ref([])
  const logs = ref([])
  const streamStatus = ref('disconnected')
  const stateConfirmed = ref(false)
  const sessionError = ref('')
  const lastUpdated = ref(null)

  let generation = 0
  let disposed = false
  let pendingCount = 0
  let socket = null
  let reconnectTimer = null
  let connectionTimer = null
  let stateSyncTimer = null
  let stateRequest = null
  let stateSyncError = null
  let reconnectAttempt = 0
  let wantsStream = false
  let stateRevision = 0
  let refreshSequence = 0
  let accountRevision = 0
  let profileSequence = 0
  let initializePromise = null
  let sessionQueue = Promise.resolve()
  const controllers = new Set()

  const active = epoch => !disposed && epoch === generation
  const touch = () => { lastUpdated.value = new Date().toISOString() }

  function assertActive(epoch) {
    if (!active(epoch)) throw cancelledError()
  }

  function trackLoading(epoch) {
    assertActive(epoch)
    pendingCount += 1
    loading.value = true
    return () => {
      if (!active(epoch)) return
      pendingCount = Math.max(0, pendingCount - 1)
      loading.value = pendingCount > 0
    }
  }

  function stopTransport() {
    clearTimeout(reconnectTimer)
    clearTimeout(connectionTimer)
    clearTimeout(stateSyncTimer)
    reconnectTimer = null
    connectionTimer = null
    stateSyncTimer = null
    stateRequest = null
    const previous = socket
    socket = null
    if (previous) {
      previous.onopen = null
      previous.onmessage = null
      previous.onclose = null
      previous.onerror = null
      try { previous.close() } catch { /* A connecting socket may already be closed. */ }
    }
    for (const controller of controllers) controller.abort()
    controllers.clear()
  }

  function clearSession(message = '') {
    generation += 1
    wantsStream = false
    stopTransport()
    reconnectAttempt = 0
    pendingCount = 0
    refreshSequence += 1
    stateRevision += 1
    accountRevision += 1
    profileSequence += 1
    authenticated.value = false
    initializing.value = false
    loading.value = false
    bot.value = {}
    events.value = []
    logs.value = []
    streamStatus.value = 'disconnected'
    stateConfirmed.value = false
    stateSyncError = null
    sessionError.value = message
    lastUpdated.value = null
    initializePromise = null
    return generation
  }

  async function request(path, options, epoch, { mutation = false, unauthorizedMessage = SESSION_EXPIRED } = {}) {
    if (!mutation) assertActive(epoch)
    const controller = mutation ? null : new AbortController()
    let timedOut = false
    let timeout = null
    if (controller) {
      controllers.add(controller)
      timeout = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 20_000)
    }
    let response
    let data
    try {
      response = await fetch(path, {
        ...options,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', ...options?.headers },
        ...(controller ? { signal: controller.signal } : {}),
      })
      if (!mutation) assertActive(epoch)
      try { data = await response.json() } catch { data = null }
      if (!mutation) assertActive(epoch)
    } catch (error) {
      if (!active(epoch)) throw cancelledError()
      if (timedOut) throw new Error('服务器响应超时，请稍后重试。')
      if (error.name === 'AbortError') throw error
      throw new Error(NETWORK_ERROR)
    } finally {
      clearTimeout(timeout)
      if (controller) controllers.delete(controller)
    }
    if (!response.ok) {
      const fallback = response.status === 401 ? SESSION_EXPIRED
        : response.status === 429 ? '请求过于频繁，请稍后重试。'
          : response.status >= 500 ? '服务器暂时不可用，请稍后重试。'
            : `请求失败（HTTP ${response.status}）。`
      const error = Object.assign(new Error(errorMessage(data?.error, fallback)), { status: response.status })
      if (response.status === 401 && !mutation) clearSession(unauthorizedMessage)
      throw error
    }
    if (!data || typeof data !== 'object') throw new Error('服务器返回了无效数据。')
    return data
  }

  // Do not abort Cookie mutations: awaiting them in order ensures a late login
  // response cannot restore the Cookie after the following logout has completed.
  function mutateSession(options, epoch) {
    const operation = sessionQueue.then(() => {
      if (options.method !== 'DELETE') assertActive(epoch)
      // Logout must still clear the server Cookie when a newer operation is queued.
      return request('/api/session', options, options.method === 'DELETE' ? generation : epoch, { mutation: true })
    })
    sessionQueue = operation.catch(() => {})
    return operation
  }

  function applyCollections(snapshot) {
    events.value = mergeRecords(snapshot.events, events.value, 100, 'received_at')
    logs.value = mergeRecords(snapshot.logs, logs.value, 80, 'at')
    touch()
  }

  function applyBotState(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || !['connected', 'disconnected'].includes(value.status)) return false
    const next = value
    if (['self_id', 'status', 'api_available', 'connected_at'].some(key => next[key] !== bot.value[key])) {
      accountRevision += 1
    }
    bot.value = next
    stateConfirmed.value = true
    stateRevision += 1
    if (stateSyncError !== null) {
      if (sessionError.value === stateSyncError) {
        sessionError.value = streamStatus.value === 'connected' ? '' : STREAM_INTERRUPTED
      }
      stateSyncError = null
    }
    return true
  }

  function invalidateState() {
    stateConfirmed.value = false
    // Requests started before a broken stream cannot re-confirm its old state.
    stateRevision += 1
    accountRevision += 1
  }

  function syncState(epoch) {
    if (stateRequest?.epoch === epoch) return stateRequest.promise
    const revision = stateRevision
    const pending = { epoch, promise: null }
    pending.promise = (async () => {
      const snapshot = await request('/api/state', {}, epoch)
      assertActive(epoch)
      if (revision === stateRevision) {
        if (!applyBotState(snapshot.state)) throw new Error('服务器返回了无效状态。')
        touch()
      }
      return snapshot.state
    })().finally(() => {
      if (stateRequest === pending) stateRequest = null
    })
    stateRequest = pending
    return pending.promise
  }

  function scheduleStateSync(epoch) {
    if (!active(epoch) || !authenticated.value || !wantsStream || stateSyncTimer !== null) return
    stateSyncTimer = setTimeout(async () => {
      stateSyncTimer = null
      const revision = stateRevision
      try {
        // Keep status current even when a proxy silently drops the realtime stream.
        await syncState(epoch)
      } catch (error) {
        if (active(epoch) && revision === stateRevision) {
          invalidateState()
          stateSyncError = error.message
          sessionError.value = error.message
        }
      } finally {
        scheduleStateSync(epoch)
      }
    }, 15_000)
  }

  async function loadDashboard(epoch) {
    const sequence = ++refreshSequence
    const revision = stateRevision
    const [snapshot, eventData, logData] = await Promise.all([
      request('/api/state', {}, epoch),
      request('/api/events', {}, epoch),
      request('/api/logs', {}, epoch),
    ])
    assertActive(epoch)
    if (sequence !== refreshSequence) return snapshot.state
    if (revision === stateRevision) {
      applyBotState(snapshot.state)
    }
    applyCollections({ events: eventData.events, logs: logData.logs })
    sessionError.value = ''
    return snapshot.state
  }

  function scheduleReconnect(epoch) {
    if (!active(epoch) || !authenticated.value || !wantsStream || reconnectTimer !== null) return
    streamStatus.value = 'reconnecting'
    const delay = Math.min(1000 * 2 ** Math.min(reconnectAttempt++, 5), 30_000)
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null
      if (!active(epoch) || !authenticated.value || !wantsStream) return
      try {
        // A failed WebSocket upgrade hides its HTTP status from the browser.
        // Check the Cookie session before attempting another upgrade.
        await syncState(epoch)
        if (!active(epoch) || !authenticated.value || !wantsStream) return
        connectStream(epoch, true)
      } catch (error) {
        if (!active(epoch)) return
        stateSyncError = error.message
        sessionError.value = error.message
        scheduleReconnect(epoch)
      }
    }, delay)
  }

  function connectStream(epoch, reconnecting = false) {
    if (!active(epoch) || !authenticated.value || !wantsStream || socket) return
    clearTimeout(reconnectTimer)
    reconnectTimer = null
    streamStatus.value = reconnecting ? 'reconnecting' : 'connecting'
    let client
    try {
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      client = new WebSocket(`${protocol}//${location.host}/stream`)
    } catch {
      sessionError.value = NETWORK_ERROR
      scheduleReconnect(epoch)
      return
    }
    socket = client
    const current = () => active(epoch) && socket === client && authenticated.value && wantsStream
    connectionTimer = setTimeout(() => {
      if (!current()) return
      try { client.close() } catch { /* The close handler schedules reconnection. */ }
    }, 15_000)
    client.onopen = () => {
      if (!current()) return
      clearTimeout(connectionTimer)
      connectionTimer = null
      reconnectAttempt = 0
      streamStatus.value = 'connected'
      sessionError.value = ''
    }
    client.onmessage = event => {
      if (!current()) return
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (!message || typeof message !== 'object') return
      const data = message.data
      if (message.type === 'snapshot' && data && typeof data === 'object') {
        applyBotState(data.state)
        applyCollections(data)
      } else if (message.type === 'state' && data && typeof data === 'object') {
        applyBotState(data)
        touch()
      } else if (message.type === 'event' && data && typeof data === 'object') {
        events.value = mergeRecords([data], events.value, 100, 'received_at')
        touch()
      } else if (message.type === 'log' && data && typeof data === 'object') {
        logs.value = mergeRecords([data], logs.value, 80, 'at')
        touch()
      }
    }
    client.onerror = () => {
      if (!current()) return
      invalidateState()
      streamStatus.value = 'reconnecting'
      sessionError.value = STREAM_INTERRUPTED
      try { client.close() } catch { /* The close handler schedules reconnection. */ }
    }
    client.onclose = event => {
      if (!current()) return
      clearTimeout(connectionTimer)
      connectionTimer = null
      socket = null
      invalidateState()
      if (event.code === 1008) {
        clearSession(SESSION_EXPIRED)
        return
      }
      scheduleReconnect(epoch)
    }
  }

  function initialize() {
    if (disposed) return Promise.resolve(null)
    if (initializePromise) return initializePromise
    if (authenticated.value) return Promise.resolve(bot.value)
    const epoch = clearSession()
    initializing.value = true
    const finish = trackLoading(epoch)
    const operation = (async () => {
      try {
        const snapshot = await request('/api/state', {}, epoch, { unauthorizedMessage: '' })
        assertActive(epoch)
        authenticated.value = true
        applyBotState(snapshot.state)
        wantsStream = true
        scheduleStateSync(epoch)
        await loadDashboard(epoch)
        return bot.value
      } catch (error) {
        if (active(epoch)) sessionError.value = error.message
        return null
      } finally {
        if (active(epoch)) {
          initializing.value = false
          initializePromise = null
          if (authenticated.value) connectStream(epoch)
        }
        finish()
      }
    })()
    initializePromise = operation
    return operation
  }

  async function login(username, password, remember = false) {
    if (disposed) throw cancelledError()
    const epoch = clearSession()
    const finish = trackLoading(epoch)
    try {
      const result = await mutateSession({ method: 'POST', body: JSON.stringify({ username, password, remember: remember === true }) }, epoch)
      assertActive(epoch)
      if (result.ok !== true) throw new Error('登录失败，请稍后重试。')
      authenticated.value = true
      wantsStream = true
      scheduleStateSync(epoch)
      try { await loadDashboard(epoch) } catch (error) {
        if (!active(epoch)) throw error
        // Login succeeded; the realtime connection can recover a failed snapshot.
        sessionError.value = error.message
      }
      return result
    } catch (error) {
      if (active(epoch)) sessionError.value = error.message
      throw error
    } finally {
      if (active(epoch) && authenticated.value) connectStream(epoch)
      finish()
    }
  }

  async function logout() {
    if (disposed) return
    const epoch = clearSession()
    const finish = trackLoading(epoch)
    try {
      return await mutateSession({ method: 'DELETE' }, epoch)
    } catch (error) {
      if (active(epoch)) sessionError.value = error.message
      throw error
    } finally {
      finish()
    }
  }

  async function refresh() {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    const finish = trackLoading(epoch)
    try {
      const result = await loadDashboard(epoch)
      if (active(epoch) && wantsStream && !socket && reconnectTimer === null) connectStream(epoch)
      return result
    } catch (error) {
      if (active(epoch)) sessionError.value = error.message
      throw error
    } finally {
      finish()
    }
  }

  async function refreshProfile() {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    if (!bot.value.api_available) return null
    const revision = accountRevision
    const sequence = ++profileSequence
    const selfId = bot.value.self_id
    const { profile } = await request('/api/profile', {}, epoch)
    assertActive(epoch)
    if (revision !== accountRevision || sequence !== profileSequence) return null
    if (profile != null && (typeof profile !== 'object' || String(profile.user_id) !== String(selfId))) return null
    bot.value = { ...bot.value, account_profile: profile ?? null }
    stateRevision += 1
    touch()
    return profile ?? null
  }

  async function systemOperation(path, method = 'GET', body) {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    const data = await request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, epoch)
    assertActive(epoch)
    return data
  }
  const loadSystemVersion = () => systemOperation('/api/system/version')
  const checkSystemUpdates = () => systemOperation('/api/system/check-updates', 'POST')
  const saveUpdateSettings = settings => systemOperation('/api/system/update-settings', 'PUT', settings)
  const requestSystemUpdate = version => systemOperation('/api/system/update', 'POST', { version })

  async function loadSettings() {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    const data = await request('/api/settings', {}, epoch)
    assertActive(epoch)
    return readBotSettings(data.settings)
  }

  async function saveSettings(settings) {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    const payload = readBotSettings(settings)
    const data = await request('/api/settings', { method: 'PUT', body: JSON.stringify(payload) }, epoch)
    assertActive(epoch)
    return readBotSettings(data.settings)
  }

  async function loadProviderSettings() {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    const data = await request('/api/providers', {}, epoch)
    assertActive(epoch)
    return normalizeProviderSettings(data)
  }

  async function saveProviderSettings(settings) {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    const data = await request('/api/providers', { method: 'PUT', body: JSON.stringify(settings) }, epoch)
    assertActive(epoch)
    return normalizeProviderSettings(data)
  }

  async function fetchProviderModels(options) {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    const data = await request('/api/providers/models', { method: 'POST', body: JSON.stringify(options) }, epoch)
    assertActive(epoch)
    if (data.provider !== options.provider) throw new Error('供应商返回了不匹配的模型列表。')
    return { models: normalizeProviderModels(data.models), metadata_note: typeof data.metadata_note === 'string' ? data.metadata_note : '' }
  }

  async function performAction(action, params = {}, options = {}) {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    const finish = trackLoading(epoch)
    try {
      const payload = { action, params }
      if (options?.eventId !== undefined) payload.event_id = options.eventId
      const data = await request('/api/actions', { method: 'POST', body: JSON.stringify(payload) }, epoch)
      const result = data.result
      if (!result || result.status !== 'ok' || result.retcode !== 0) {
        const suffix = result?.retcode == null ? '' : `（返回码 ${result.retcode}）`
        const error = new Error(`${errorMessage(result?.wording || result?.message, 'OneBot 操作失败')}${suffix}`)
        error.result = result
        throw error
      }
      return result
    } finally {
      finish()
    }
  }

  async function simulateEvent() {
    const epoch = generation
    assertActive(epoch)
    if (!authenticated.value) throw new Error('请先使用管理员账号登录。')
    const finish = trackLoading(epoch)
    try {
      const result = await request('/api/demo-event', { method: 'POST' }, epoch)
      assertActive(epoch)
      await refresh()
      return result
    } finally {
      finish()
    }
  }

  function disconnect() {
    if (disposed) return
    clearSession()
    disposed = true
  }

  if (getCurrentScope()) onScopeDispose(disconnect)

  return {
    authenticated, initializing, loading, bot, events, logs,
    streamStatus, stateConfirmed, sessionError, lastUpdated,
    initialize, login, logout, refresh, refreshProfile, loadSettings, saveSettings,
    loadProviderSettings, saveProviderSettings, fetchProviderModels, performAction, simulateEvent, disconnect,
    loadSystemVersion, checkSystemUpdates, saveUpdateSettings, requestSystemUpdate,
  }
}
