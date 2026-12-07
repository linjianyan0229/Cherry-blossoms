import assert from 'node:assert/strict'
import test from 'node:test'
import { useDashboard } from '../frontend/composables/useDashboard.js'

const initialState = { status: 'connected', self_id: '10001', api_available: true }
const initialEvent = { id: 'event-existing', source: 'http-post', received_at: '2026-11-22T01:00:00Z', payload: { post_type: 'meta_event' } }
const initialLog = { id: 'log-existing', at: '2026-11-22T01:00:00Z', level: 'info', message: 'Adapter connected.' }

function response(data, status = 200) {
  return { status, ok: status >= 200 && status < 300, json: async () => structuredClone(data) }
}

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function setup(t) {
  const keys = ['fetch', 'WebSocket', 'location', 'setTimeout', 'clearTimeout']
  const originals = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  const requests = []
  const sockets = []
  const timers = new Map()
  const dashboards = []
  const unexpectedRequests = []
  let nextTimer = 0
  const routes = new Map([
    ['/api/session', () => response({ ok: true })],
    ['/api/state', () => response({ state: initialState })],
    ['/api/events', () => response({ events: [initialEvent] })],
    ['/api/logs', () => response({ logs: [initialLog] })],
  ])

  class MockWebSocket {
    constructor(url) {
      this.url = url
      this.closed = false
      this.closeCalls = 0
      sockets.push(this)
    }
    open() { this.onopen?.({}) }
    message(packet) { this.onmessage?.({ data: typeof packet === 'string' ? packet : JSON.stringify(packet) }) }
    remoteClose(code) {
      this.closed = true
      this.onclose?.({ code })
    }
    close() {
      this.closed = true
      this.closeCalls += 1
      this.onclose?.({ code: 1000 })
    }
  }

  const replacements = {
    location: { protocol: 'https:', host: 'desk.example.test:8443' },
    WebSocket: MockWebSocket,
    setTimeout(callback, delay) {
      const id = ++nextTimer
      timers.set(id, { callback, delay })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    fetch(pathname, options = {}) {
      const entry = { pathname, options }
      requests.push(entry)
      const handler = routes.get(pathname)
      if (!handler) {
        unexpectedRequests.push(pathname)
        return Promise.reject(new Error('Unexpected mock request.'))
      }
      // Deliberately allow responses after abort so tests exercise stale-response protection.
      return Promise.resolve(handler(entry))
    },
  }
  for (const key of keys) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: replacements[key] })
  }
  t.after(() => {
    try {
      for (const dashboard of dashboards) dashboard.disconnect()
      assert.equal(timers.size, 0, 'Dashboard disposal must clear outstanding timers.')
      assert.deepEqual(unexpectedRequests, [], 'Tests must explicitly mock every requested endpoint.')
    } finally {
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete globalThis[key]
      }
    }
  })

  return {
    requests, sockets, timers, routes,
    create() {
      const dashboard = useDashboard()
      dashboards.push(dashboard)
      return dashboard
    },
    async signIn() {
      const dashboard = this.create()
      await dashboard.login('fixture-administrator', 'fixture-login-value')
      assert.equal(sockets.length, 1)
      sockets[0].open()
      return dashboard
    },
    async runTimers() {
      const pending = [...timers.entries()]
      for (const [id, timer] of pending) {
        if (!timers.delete(id)) continue
        await timer.callback()
      }
    },
    async runTimer(delay) {
      const entry = [...timers.entries()].find(([, timer]) => timer.delay === delay)
      assert.ok(entry, `Expected a pending ${delay}ms timer.`)
      timers.delete(entry[0])
      await entry[1].callback()
    },
  }
}

function assertCleared(dashboard) {
  assert.equal(dashboard.authenticated.value, false)
  assert.equal(dashboard.loading.value, false)
  assert.equal(dashboard.streamStatus.value, 'disconnected')
  assert.equal(dashboard.stateConfirmed.value, false)
  assert.deepEqual(dashboard.bot.value, {})
  assert.deepEqual(dashboard.events.value, [])
  assert.deepEqual(dashboard.logs.value, [])
  assert.equal(dashboard.lastUpdated.value, null)
}

test('Login loads the dashboard and consumes a stream on the page origin', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  assert.equal(dashboard.authenticated.value, true)
  assert.equal(dashboard.loading.value, false)
  assert.equal(dashboard.streamStatus.value, 'connected')
  assert.equal(dashboard.stateConfirmed.value, true)
  assert.deepEqual(dashboard.bot.value, initialState)
  assert.deepEqual(dashboard.events.value, [initialEvent])
  assert.deepEqual(dashboard.logs.value, [initialLog])
  assert.equal(mock.sockets[0].url, 'wss://desk.example.test:8443/stream')
  assert.deepEqual(mock.requests.map(item => item.pathname).sort(), ['/api/events', '/api/logs', '/api/session', '/api/state'])
  assert.equal(mock.requests.find(item => item.pathname === '/api/session').options.method, 'POST')
  assert.equal(JSON.parse(mock.requests.find(item => item.pathname === '/api/session').options.body).remember, false)
  for (const { pathname, options } of mock.requests) {
    assert.ok(pathname.startsWith('/api/'), 'HTTP requests must use the page origin.')
    assert.equal(options.credentials, 'same-origin')
    assert.equal(options.cache, 'no-store')
  }

  const streamedState = { status: 'connected', self_id: '10002', api_available: false }
  mock.sockets[0].message({ type: 'snapshot', data: { state: streamedState, events: [initialEvent], logs: [initialLog] } })
  assert.deepEqual(dashboard.bot.value, streamedState)
  assert.equal(dashboard.events.value.length, 1)
  assert.equal(dashboard.logs.value.length, 1)
  assert.ok(dashboard.lastUpdated.value)
})

test('Remembering a login is explicit and is sent only through the session request', async t => {
  const mock = setup(t)
  const dashboard = mock.create()
  await dashboard.login('fixture-administrator', 'fixture-login-value', true)
  const session = mock.requests.find(item => item.pathname === '/api/session')
  assert.equal(JSON.parse(session.options.body).remember, true)
  assert.equal(session.options.credentials, 'same-origin')
  for (const request of mock.requests.filter(item => item.pathname !== '/api/session')) {
    assert.equal(request.options.body, undefined, 'Credentials and the remember flag belong only to the login request.')
  }
  await dashboard.logout()
  await dashboard.login('fixture-administrator', 'fixture-login-value', 'true')
  const latestLogin = mock.requests.filter(item => item.pathname === '/api/session' && item.options.method === 'POST').at(-1)
  assert.equal(JSON.parse(latestLogin.options.body).remember, false)
})

test('Settings use the authenticated same-origin no-store request path and return normalized rules and auto-reply state', async t => {
  const mock = setup(t)
  const dashboard = mock.create()
  await assert.rejects(dashboard.loadSettings(), /管理员账号登录/)
  await assert.rejects(dashboard.saveSettings({ trigger_commands: [], user_whitelist: [], group_whitelist: [] }), /管理员账号登录/)
  assert.equal(mock.requests.length, 0)
  await dashboard.login('fixture-administrator', 'fixture-login-value')
  const settings = { trigger_commands: ['/help'], user_whitelist: ['123'], group_whitelist: [], auto_reply_enabled: false }
  mock.routes.set('/api/settings', ({ options }) => {
    assert.equal(options.credentials, 'same-origin')
    assert.equal(options.cache, 'no-store')
    assert.ok(options.signal)
    if (options.method === 'PUT') assert.deepEqual(JSON.parse(options.body), settings)
    else assert.equal(options.body, undefined)
    return response({ settings })
  })
  assert.deepEqual(await dashboard.loadSettings(), settings)
  assert.deepEqual(await dashboard.saveSettings({ ...settings, trigger_commands: [' /help ', '/help'], ignored: 'not transmitted' }), settings)
  mock.routes.set('/api/settings', () => response({ settings: { ...settings, user_whitelist: [123] } }))
  await assert.rejects(dashboard.loadSettings(), /无效设置/)
  mock.routes.set('/api/settings', () => response({ error: '设置保存失败。' }, 503))
  await assert.rejects(dashboard.saveSettings(settings), /设置保存失败/)
  assert.equal(dashboard.authenticated.value, true)
})

test('Provider settings and model retrieval use authenticated same-origin requests and normalize explicit metadata', async t => {
  const mock = setup(t)
  const dashboard = mock.create()
  await assert.rejects(dashboard.loadProviderSettings(), /管理员账号登录/)
  await assert.rejects(dashboard.saveProviderSettings({}), /管理员账号登录/)
  await assert.rejects(dashboard.fetchProviderModels({ provider: 'openai' }), /管理员账号登录/)
  assert.equal(mock.requests.length, 0)
  await dashboard.login('fixture-administrator', 'fixture-login-value')

  const settings = {
    active_provider: null,
    active_model: null,
    providers: ['openai', 'claude', 'compatible'].map((id, index) => ({
      id, base_url: index === 0 ? 'https://api.openai.com/v1' : index === 1 ? 'https://api.anthropic.com' : 'https://api.example.test/v1',
      ...(index === 2 ? { source: 'custom', name: '' } : {}),
      api_key_configured: index === 0, models: [],
    })),
  }
  const payload = { active_provider: null, active_model: null, providers: {
    openai: { base_url: 'https://api.openai.com/v1', api_key: 'write-only-fixture-key', models: [] },
    claude: { base_url: 'https://api.anthropic.com', models: [] },
    compatible: { base_url: 'https://api.example.test/v1', source: 'custom', name: '', models: [] },
  } }
  mock.routes.set('/api/providers', ({ options }) => {
    if (options.method === 'PUT') {
      assert.deepEqual(JSON.parse(options.body), payload)
      return response(settings)
    }
    assert.equal(options.body, undefined)
    return response(settings)
  })
  mock.routes.set('/api/providers/models', ({ options }) => {
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), { provider: 'claude', api_key: 'temporary-fixture-key' })
    return response({ provider: 'claude', metadata_note: 'fixture metadata', models: [{
      id: 'claude-fixture', context_window: null, max_input_tokens: 1000000, max_output_tokens: 8192, thinking: true, vision: true, tool_call: false, audio_input: true,
    }] })
  })

  assert.deepEqual(await dashboard.loadProviderSettings(), settings)
  assert.deepEqual(await dashboard.saveProviderSettings(payload), settings)
  const fetched = await dashboard.fetchProviderModels({ provider: 'claude', api_key: 'temporary-fixture-key' })
  assert.equal(fetched.metadata_note, 'fixture metadata')
  assert.deepEqual(fetched.models[0], {
    id: 'claude-fixture', display_name: 'claude-fixture', context_window: null, max_input_tokens: 1000000,
    max_output_tokens: 8192, thinking: true, vision: true, tool_call: false, audio_input: true, metadata_source: 'unavailable',
  })
  for (const pathname of ['/api/providers', '/api/providers/models']) {
    const requests = mock.requests.filter(item => item.pathname === pathname)
    assert.ok(requests.length)
    for (const { options } of requests) {
      assert.equal(options.credentials, 'same-origin')
      assert.equal(options.cache, 'no-store')
      assert.ok(options.signal)
    }
  }
})

test('Settings requests abort at logout and old responses cannot outlive their authenticated session', async t => {
  for (const method of ['loadSettings', 'saveSettings']) await t.test(method, async t => {
    const mock = setup(t)
    const dashboard = await mock.signIn()
    const pending = deferred()
    mock.routes.set('/api/settings', () => pending.promise)
    const settings = { trigger_commands: [], user_whitelist: [], group_whitelist: [] }
    const operation = dashboard[method](settings)
    const rejected = assert.rejects(operation, { name: 'AbortError' })
    const request = mock.requests.at(-1)
    await dashboard.logout()
    assert.equal(request.options.signal.aborted, true)
    pending.resolve(response({ settings }))
    await rejected
    assertCleared(dashboard)
  })
})

test('A settings 401 clears the existing session instead of leaving stale authenticated controls', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  mock.routes.set('/api/settings', () => response({ error: 'Unauthorized.' }, 401))
  await assert.rejects(dashboard.loadSettings(), error => error.status === 401)
  assertCleared(dashboard)
  assert.match(dashboard.sessionError.value, /登录会话已结束/)
})

test('Reply context is sent as the top-level event_id without mutating action params', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  const params = { user_id: '123', message: 'Fixture reply.' }
  mock.routes.set('/api/actions', ({ options }) => {
    assert.deepEqual(JSON.parse(options.body), { action: 'send_private_msg', params, event_id: 'received-event-fixture' })
    return response({ result: { status: 'ok', retcode: 0, data: {} } })
  })
  await dashboard.performAction('send_private_msg', params, { eventId: 'received-event-fixture' })
  assert.deepEqual(params, { user_id: '123', message: 'Fixture reply.' })
})

test('Simulation and repeated live delivery merge events without duplicates', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  const preview = { id: 'event-preview', source: 'preview', received_at: '2026-11-22T02:00:00Z', payload: { post_type: 'message', message: 'Fixture preview.' } }
  mock.routes.set('/api/events', () => response({ events: [preview, initialEvent, preview] }))
  mock.routes.set('/api/demo-event', ({ options }) => {
    assert.equal(options.method, 'POST')
    mock.sockets[0].message({ type: 'event', data: preview })
    return response({ event: preview }, 201)
  })

  assert.deepEqual(await dashboard.simulateEvent(), { event: preview })
  mock.sockets[0].message({ type: 'event', data: preview })
  mock.sockets[0].message({ type: 'log', data: initialLog })
  mock.sockets[0].message('invalid JSON')
  assert.deepEqual(dashboard.events.value.map(item => item.id), ['event-preview', 'event-existing'])
  assert.equal(dashboard.events.value[0].source, 'preview')
  assert.deepEqual(dashboard.logs.value, [initialLog])
  assert.equal(dashboard.loading.value, false)
})

test('OneBot application failures reject even when HTTP succeeds', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  for (const failedResult of [
    { status: 'failed', retcode: 1404, wording: '目标不可用。' },
    { status: 'ok', retcode: 100, message: '请求未完成。' },
    { status: 'failed', retcode: 0 },
  ]) {
    mock.routes.set('/api/actions', () => response({ result: failedResult }))
    await assert.rejects(dashboard.performAction('get_status'), error => {
      assert.deepEqual(error.result, failedResult)
      assert.match(error.message, new RegExp(String(failedResult.retcode)))
      return true
    })
    assert.equal(dashboard.authenticated.value, true)
    assert.equal(dashboard.loading.value, false)
  }
  const success = { status: 'ok', retcode: 0, data: { online: true } }
  mock.routes.set('/api/actions', ({ options }) => {
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), { action: 'get_status', params: {} })
    return response({ result: success })
  })
  assert.deepEqual(await dashboard.performAction('get_status'), success)
})

test('Profile refresh merges identity without replacing newer live state', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  const pending = deferred()
  const profile = { user_id: '10001', nickname: '机器人', avatar_url: 'https://example.test/avatar.jpg', level: 18 }
  mock.routes.set('/api/profile', () => pending.promise)
  const refreshing = dashboard.refreshProfile()
  assert.equal(dashboard.loading.value, false)
  const liveState = { ...initialState, event_count: 27, account_online: true }
  mock.sockets[0].message({ type: 'state', data: liveState })
  pending.resolve(response({ profile }))
  assert.deepEqual(await refreshing, profile)
  assert.deepEqual(dashboard.bot.value, { ...liveState, account_profile: profile })
  assert.deepEqual(dashboard.events.value, [initialEvent])
  assert.deepEqual(dashboard.logs.value, [initialLog])
})

test('Profile responses cannot restore identity after logout or a changed connection', async t => {
  for (const scenario of ['logout', 'account-switch', 'disconnect-reconnect']) {
    await t.test(scenario, async t => {
      const mock = setup(t)
      const dashboard = await mock.signIn()
      const pending = deferred()
      mock.routes.set('/api/profile', () => pending.promise)
      const refreshing = dashboard.refreshProfile()
      const result = scenario === 'logout' ? assert.rejects(refreshing, { name: 'AbortError' }) : refreshing
      if (scenario === 'logout') {
        await dashboard.logout()
      } else if (scenario === 'account-switch') {
        mock.sockets[0].message({ type: 'state', data: { ...initialState, self_id: '20002', account_profile: null } })
      } else {
        mock.sockets[0].message({ type: 'state', data: { ...initialState, status: 'disconnected', api_available: false, account_profile: null } })
        mock.sockets[0].message({ type: 'state', data: { ...initialState, account_profile: null } })
      }
      const expected = JSON.parse(JSON.stringify(dashboard.bot.value))
      pending.resolve(response({ profile: { user_id: '10001', nickname: '旧资料', level: 18 } }))
      await result
      assert.deepEqual(dashboard.bot.value, expected)
    })
  }
})

test('The latest profile request wins when responses arrive out of order', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  const older = deferred()
  const newer = deferred()
  mock.routes.set('/api/profile', () => older.promise)
  const oldRequest = dashboard.refreshProfile()
  mock.routes.set('/api/profile', () => newer.promise)
  const newRequest = dashboard.refreshProfile()
  const current = { user_id: '10001', nickname: '新资料', level: 19 }
  newer.resolve(response({ profile: current }))
  await newRequest
  older.resolve(response({ profile: { user_id: '10001', nickname: '旧资料', level: 18 } }))
  await oldRequest
  assert.deepEqual(dashboard.bot.value.account_profile, current)
})

test('HTTP 401 and stream close 1008 clear private data and stop reconnecting', async t => {
  for (const reason of ['http-401', 'stream-1008']) {
    await t.test(reason, async t => {
      const mock = setup(t)
      const dashboard = await mock.signIn()
      if (reason === 'http-401') {
        mock.sockets[0].remoteClose(1006)
        assert.equal(dashboard.streamStatus.value, 'reconnecting')
        assert.ok(mock.timers.size > 0)
        mock.routes.set('/api/state', () => response({ error: 'Unauthorized.' }, 401))
        await assert.rejects(dashboard.refresh(), error => error.status === 401)
      } else {
        mock.sockets[0].remoteClose(1008)
      }
      assertCleared(dashboard)
      assert.match(dashboard.sessionError.value, /重新登录/)
      assert.equal(mock.timers.size, 0)
      const requestCount = mock.requests.length
      await mock.runTimers()
      mock.sockets[0].message({ type: 'snapshot', data: { state: initialState, events: [initialEvent], logs: [initialLog] } })
      assert.equal(mock.requests.length, requestCount)
      assert.equal(mock.sockets.length, 1)
      assertCleared(dashboard)
    })
  }
})

test('Logout wins over a refresh whose successful responses arrive later', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  const delayed = new Map(['/api/state', '/api/events', '/api/logs'].map(pathname => [pathname, deferred()]))
  for (const [pathname, pending] of delayed) mock.routes.set(pathname, () => pending.promise)
  const requestOffset = mock.requests.length
  const refreshing = dashboard.refresh()
  const rejectedRefresh = assert.rejects(refreshing, { name: 'AbortError' })
  const refreshRequests = mock.requests.slice(requestOffset)
  assert.equal(refreshRequests.length, 3)
  assert.equal(dashboard.loading.value, true)

  await dashboard.logout()
  assertCleared(dashboard)
  assert.ok(mock.sockets[0].closed)
  assert.equal(mock.sockets[0].closeCalls, 1)
  assert.equal(mock.requests.at(-1).pathname, '/api/session')
  assert.equal(mock.requests.at(-1).options.method, 'DELETE')
  for (const entry of refreshRequests) assert.equal(entry.options.signal.aborted, true)

  delayed.get('/api/state').resolve(response({ state: { ...initialState, self_id: 'stale-self' } }))
  delayed.get('/api/events').resolve(response({ events: [initialEvent] }))
  delayed.get('/api/logs').resolve(response({ logs: [initialLog] }))
  await rejectedRefresh
  assertCleared(dashboard)
  assert.equal(mock.sockets.length, 1)
  assert.equal(mock.timers.size, 0)
  await assert.rejects(dashboard.refresh(), /请先.*登录/)
})

test('A broken stream invalidates gateway status without discarding its last snapshot', async t => {
  for (const reason of ['close', 'error']) {
    await t.test(reason, async t => {
      const mock = setup(t)
      const dashboard = await mock.signIn()
      if (reason === 'close') mock.sockets[0].remoteClose(1006)
      else mock.sockets[0].onerror({})
      assert.equal(dashboard.stateConfirmed.value, false)
      assert.equal(dashboard.streamStatus.value, 'reconnecting')
      assert.deepEqual(dashboard.bot.value, initialState)
      assert.deepEqual(dashboard.events.value, [initialEvent])
      mock.sockets[0].open()
      assert.equal(dashboard.stateConfirmed.value, false, 'An obsolete socket cannot confirm old state.')

      const offline = { ...initialState, status: 'disconnected', api_available: false }
      mock.routes.set('/api/state', () => response({ state: offline }))
      await mock.runTimer(1000)
      assert.equal(dashboard.stateConfirmed.value, true)
      assert.deepEqual(dashboard.bot.value, offline)
      mock.sockets[1].open()
      assert.deepEqual(dashboard.bot.value, offline, 'Opening the dashboard stream does not connect the gateway.')
      mock.sockets[1].message({ type: 'state', data: initialState })
      assert.equal(dashboard.stateConfirmed.value, true)
      assert.deepEqual(dashboard.bot.value, initialState)
    })
  }
})

test('Opening a stream without a valid state snapshot cannot confirm gateway status', async t => {
  const mock = setup(t)
  mock.routes.set('/api/state', () => response({ error: 'Unavailable.' }, 503))
  const dashboard = mock.create()
  await dashboard.login('fixture-administrator', 'fixture-login-value')
  mock.sockets[0].open()
  assert.equal(dashboard.streamStatus.value, 'connected')
  assert.equal(dashboard.stateConfirmed.value, false)
  mock.sockets[0].message({ type: 'state', data: {} })
  mock.sockets[0].message({ type: 'snapshot', data: { state: null } })
  mock.sockets[0].message({ type: 'event', data: initialEvent })
  assert.equal(dashboard.stateConfirmed.value, false)
  mock.sockets[0].message({ type: 'snapshot', data: { state: initialState } })
  assert.equal(dashboard.stateConfirmed.value, true)
})

test('Background HTTP synchronization catches gateway disconnects on a silently stalled stream', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  const offset = mock.requests.length
  const offline = { ...initialState, status: 'disconnected', api_available: false, account_online: null }
  mock.routes.set('/api/state', () => response({ state: offline }))
  await mock.runTimer(15_000)
  assert.equal(dashboard.loading.value, false)
  assert.equal(dashboard.streamStatus.value, 'connected', 'No stream close is needed to discover the new gateway status.')
  assert.equal(dashboard.stateConfirmed.value, true)
  assert.deepEqual(dashboard.bot.value, offline)
  assert.deepEqual(mock.requests.slice(offset).map(item => item.pathname), ['/api/state'])
  assert.deepEqual(dashboard.events.value, [initialEvent])
  assert.deepEqual(dashboard.logs.value, [initialLog])
  assert.ok([...mock.timers.values()].some(timer => timer.delay === 15_000))
})

test('A delayed background snapshot cannot overwrite newer live state', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  const pending = deferred()
  mock.routes.set('/api/state', () => pending.promise)
  const syncing = mock.runTimer(15_000)
  assert.equal(dashboard.loading.value, false)
  assert.equal([...mock.timers.values()].filter(timer => timer.delay === 15_000).length, 0,
    'A poll must complete before its successor is scheduled.')
  const offline = { ...initialState, status: 'disconnected', api_available: false }
  mock.sockets[0].message({ type: 'state', data: offline })
  pending.resolve(response({ state: initialState }))
  await syncing
  assert.deepEqual(dashboard.bot.value, offline)
  assert.equal(dashboard.stateConfirmed.value, true)
})

test('Reconnect preflight shares a pending poll and cannot restore pre-disconnect state', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  const pending = deferred()
  mock.routes.set('/api/state', () => pending.promise)
  const offset = mock.requests.length
  const syncing = mock.runTimer(15_000)
  mock.sockets[0].remoteClose(1006)
  const reconnecting = mock.runTimer(1000)
  assert.equal(mock.requests.length, offset + 1, 'Polling and reconnect preflight share one HTTP state request.')
  pending.resolve(response({ state: initialState }))
  await Promise.all([syncing, reconnecting])
  assert.equal(dashboard.stateConfirmed.value, false, 'A request begun before stream failure is stale.')
  mock.sockets[1].open()
  assert.equal(dashboard.stateConfirmed.value, false, 'Opening the new stream alone cannot restore stale status.')
  mock.sockets[1].message({ type: 'state', data: { ...initialState, status: 'disconnected', api_available: false } })
  assert.equal(dashboard.stateConfirmed.value, true)
  assert.equal(dashboard.bot.value.status, 'disconnected')
})

test('Background synchronization invalidates failed status and recovers on a fresh snapshot', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  mock.routes.set('/api/state', () => response({ error: 'Unavailable.' }, 503))
  await mock.runTimer(15_000)
  assert.equal(dashboard.stateConfirmed.value, false)
  assert.deepEqual(dashboard.bot.value, initialState)
  assert.equal(dashboard.loading.value, false)
  assert.match(dashboard.sessionError.value, /服务器暂时不可用/)
  mock.routes.set('/api/state', () => response({ state: initialState }))
  await mock.runTimer(15_000)
  assert.equal(dashboard.stateConfirmed.value, true)
  assert.equal(dashboard.sessionError.value, '', 'Recovering status synchronization must clear its old HTTP error.')
})

test('Recovering background status preserves the warning for a stream still reconnecting', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  mock.routes.set('/api/state', () => response({ error: 'Unavailable.' }, 503))
  await mock.runTimer(15_000)
  mock.sockets[0].remoteClose(1006)
  mock.routes.set('/api/state', () => response({ state: initialState }))
  await mock.runTimer(15_000)
  assert.equal(dashboard.stateConfirmed.value, true)
  assert.equal(dashboard.streamStatus.value, 'reconnecting')
  assert.match(dashboard.sessionError.value, /实时连接中断/)
  assert.doesNotMatch(dashboard.sessionError.value, /服务器暂时不可用/)
})

test('A fresh live state clears a recovered background HTTP error immediately', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  mock.routes.set('/api/state', () => response({ error: 'Unavailable.' }, 503))
  await mock.runTimer(15_000)
  assert.match(dashboard.sessionError.value, /服务器暂时不可用/)
  mock.sockets[0].message({ type: 'state', data: initialState })
  assert.equal(dashboard.stateConfirmed.value, true)
  assert.equal(dashboard.sessionError.value, '')
})

test('A profile response from before stream failure cannot invalidate a fresh status sync', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  const profile = deferred()
  mock.routes.set('/api/profile', () => profile.promise)
  const refreshingProfile = dashboard.refreshProfile()
  mock.sockets[0].remoteClose(1006)
  const state = deferred()
  mock.routes.set('/api/state', () => state.promise)
  const reconnecting = mock.runTimer(1000)
  profile.resolve(response({ profile: { user_id: '10001', nickname: '旧资料' } }))
  assert.equal(await refreshingProfile, null)
  const offline = { ...initialState, status: 'disconnected', api_available: false, account_profile: null }
  state.resolve(response({ state: offline }))
  await reconnecting
  assert.equal(dashboard.stateConfirmed.value, true)
  assert.deepEqual(dashboard.bot.value, offline)
})

test('Late background responses cannot restore state after logout or disposal', async t => {
  for (const reason of ['logout', 'dispose']) {
    await t.test(reason, async t => {
      const mock = setup(t)
      const dashboard = await mock.signIn()
      const pending = deferred()
      mock.routes.set('/api/state', () => pending.promise)
      const syncing = mock.runTimer(15_000)
      const pollingRequest = mock.requests.at(-1)
      if (reason === 'logout') await dashboard.logout()
      else dashboard.disconnect()
      assert.equal(pollingRequest.options.signal.aborted, true)
      pending.resolve(response({ state: initialState }))
      await syncing
      assertCleared(dashboard)
      assert.equal(mock.timers.size, 0)
    })
  }
})

test('A background HTTP 401 clears the session and every scheduled retry', async t => {
  const mock = setup(t)
  const dashboard = await mock.signIn()
  mock.routes.set('/api/state', () => response({ error: 'Unauthorized.' }, 401))
  await mock.runTimer(15_000)
  assertCleared(dashboard)
  assert.match(dashboard.sessionError.value, /重新登录/)
  assert.equal(mock.timers.size, 0)
})
