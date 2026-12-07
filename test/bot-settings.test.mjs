import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import { createRenderer, h, markRaw, nextTick, reactive } from 'vue'
import { botSettingsToDraft, parseBotSettingsDraft, readBotSettings } from '../frontend/utils/bot-settings.js'
import { emptyProviderSettings } from '../frontend/utils/provider-settings.js'

const empty = () => ({ trigger_commands: [], user_whitelist: [], group_whitelist: [], auto_reply_enabled: false })
const catalog = JSON.parse(await readFile(new URL('../shared/provider-catalog.json', import.meta.url), 'utf8'))
async function componentModule(componentUrl, id, replacements = {}) {
  const { descriptor, errors } = parse(await readFile(componentUrl, 'utf8'), { filename: componentUrl.pathname })
  assert.deepEqual(errors, [])
  const compiled = compileScript(descriptor, { id, inlineTemplate: true })
  const code = compiled.content.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g, (_, prefix, quote, specifier) => `${prefix}${quote}${replacements[specifier] || (specifier.startsWith('.') ? new URL(specifier, componentUrl).href : import.meta.resolve(specifier))}${quote}`)
  return `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
}
const connectionGuideModule = await componentModule(new URL('../frontend/components/ConnectionGuide.vue', import.meta.url), 'settings-connection-guide-regression')
const { default: BotSettings } = await import(await componentModule(new URL('../frontend/components/BotSettings.vue', import.meta.url), 'bot-settings-regression', {
  './AppSelect.vue': new URL('./helpers/app-select-fixture.mjs', import.meta.url).href,
  './ConnectionGuide.vue': connectionGuideModule,
}))
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await nextTick() }

function setup(t, options = {}) {
  const loads = []
  const saves = []
  const providerLoads = []
  const providerSaves = []
  const providerFetches = []
  const connectionRequests = []
  const copied = []
  const focused = []
  const tabChanges = []
  const globalKeys = ['Document', 'ShadowRoot', 'document', 'fetch', 'navigator']
  const originalGlobals = new Map(globalKeys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.defineProperty(globalThis, 'Document', { configurable: true, value: class Document {} })
  Object.defineProperty(globalThis, 'ShadowRoot', { configurable: true, value: class ShadowRoot {} })
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: (url, requestOptions) => new Promise((resolve, reject) => connectionRequests.push({ url, options: requestOptions, resolve, reject })) })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async value => copied.push(value) } } })
  const node = (type, text = '') => markRaw({ type, text, props: {}, children: [], options: type === 'select' ? [] : undefined, value: '', multiple: false, parent: null, getRootNode() { return {} }, focus() { focused.push(this.props.id) }, addEventListener() {}, removeEventListener() {} })
  const remove = element => {
    const siblings = element.parent?.children || []
    const index = siblings.indexOf(element)
    if (index >= 0) siblings.splice(index, 1)
    if (element.parent?.type === 'select' && element.type === 'option') {
      const optionIndex = element.parent.options.indexOf(element)
      if (optionIndex >= 0) element.parent.options.splice(optionIndex, 1)
    }
    element.parent = null
  }
  const renderer = createRenderer({
    createElement: type => node(type), createText: text => node('#text', text), createComment: text => node('#comment', text),
    setText: (element, text) => { element.text = text }, setComment: (element, text) => { element.text = text },
    setElementText: (element, text) => { element.text = text; element.children = [] },
    patchProp: (element, key, _previous, value) => { element.props[key] = value; if (key === 'value') element.value = value }, parentNode: element => element.parent,
    nextSibling: element => { const siblings = element.parent?.children || []; return siblings[siblings.indexOf(element) + 1] || null },
    insert(element, parent, anchor = null) { remove(element); element.parent = parent; const index = anchor ? parent.children.indexOf(anchor) : -1; if (index < 0) parent.children.push(element); else parent.children.splice(index, 0, element); if (parent.type === 'select' && element.type === 'option') parent.options.push(element) }, remove,
  })
  const props = reactive({
    loadSettings: () => new Promise((resolve, reject) => loads.push({ resolve, reject })),
    saveSettings: settings => new Promise((resolve, reject) => saves.push({ settings: structuredClone(settings), resolve, reject })),
    loadProviderSettings: () => new Promise((resolve, reject) => providerLoads.push({ resolve, reject })),
    saveProviderSettings: settings => new Promise((resolve, reject) => providerSaves.push({ settings: structuredClone(settings), resolve, reject })),
    fetchProviderModels: options => new Promise((resolve, reject) => providerFetches.push({ options: structuredClone(options), resolve, reject })),
    initialTab: options.initialTab || 'basic',
    gatewayStatus: options.gatewayStatus || null,
    'onTab-change': tab => tabChanges.push(tab),
  })
  const app = renderer.createApp({ setup: () => () => h(BotSettings, props) })
  const Dialog = { props: ['modelValue'], emits: ['update:modelValue'], setup: (props, { slots }) => () => props.modelValue ? h('aside', { class: 'dialog-fixture' }, [slots.default?.(), slots.footer?.()]) : null }
  app.component('el-dialog', Dialog)
  app.component('el-tag', { setup: (_, { slots }) => () => h('span', slots.default?.()) })
  const container = node('root')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { getElementById: id => all(container, node => node.props.id === id)[0] } })
  app.mount(container)
  let mounted = true
  const unmount = () => { if (mounted) { mounted = false; app.unmount() } }
  t.after(() => {
    unmount()
    for (const [key, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  return { container, loads, saves, providerLoads, providerSaves, providerFetches, connectionRequests, copied, focused, tabChanges, unmount, setInitialTab: async tab => { props.initialTab = tab; await nextTick() } }
}
const all = (node, predicate) => [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate))]
const content = node => node.text + node.children.map(content).join('')
const byId = (fixture, id) => all(fixture.container, node => node.props.id === id)[0]
const form = fixture => all(fixture.container, node => node.type === 'form')[0]
const input = async (fixture, field, value) => { byId(fixture, `bot-settings-${field}`).props.onInput({ target: { value } }); await nextTick() }
const submit = fixture => form(fixture).props.onSubmit({ preventDefault() {} })
const selectTab = async (fixture, tab) => { byId(fixture, `bot-settings-${tab}-tab`).props.onClick(); await nextTick() }
const respond = (request, data) => request.resolve({ ok: true, status: 200, json: async () => data })
const connectionEndpoint = 'ws://172.23.0.1:3004/onebot/v11/ws'
const generatedConnection = { url: connectionEndpoint, token: 'settings-fixture-secret-token', config: { network: { websocketClients: [{ name: 'onebot-desk', url: connectionEndpoint, token: 'settings-fixture-secret-token' }] } } }
function generateConnection(fixture) {
  byId(fixture, 'connection-host').props['onUpdate:modelValue'](connectionEndpoint)
  form(fixture).props.onSubmit({ preventDefault() {}, stopPropagation() {} })
}

test('Settings drafts trim empty lines, deduplicate in order and preserve long identifiers as strings', () => {
  const parsed = parseBotSettingsDraft({ trigger_commands: ' /help \n\n/status\n/help', user_whitelist: ' 123\n123\n99999999999999999999 ', group_whitelist: '' })
  assert.equal(parsed.valid, true)
  assert.deepEqual(parsed.settings, { trigger_commands: ['/help', '/status'], user_whitelist: ['123', '99999999999999999999'], group_whitelist: [], auto_reply_enabled: false })
  assert.deepEqual(parseBotSettingsDraft({}).settings, empty())
  assert.deepEqual(botSettingsToDraft(empty()), { trigger_commands: '', user_whitelist: '', group_whitelist: '' })
})

test('Command validation matches Unicode length, counts, whitespace, control and CQ boundaries', () => {
  assert.equal(parseBotSettingsDraft({ trigger_commands: '🌸'.repeat(32) }).valid, true)
  for (const command of ['🌸'.repeat(33), '/has space', '/has\tspace', '/bad\u0000command', '/bad\u007fcommand', '[CQ:reply,id=1]', '[cq:face,id=1]']) {
    const parsed = parseBotSettingsDraft({ trigger_commands: command })
    assert.equal(parsed.valid, false, command)
    assert.ok(parsed.errors.trigger_commands)
    assert.throws(() => readBotSettings({ ...empty(), trigger_commands: [command] }), /无效设置/)
  }
  assert.equal(parseBotSettingsDraft({ trigger_commands: Array.from({ length: 32 }, (_, i) => `/cmd${i}`).join('\n') }).valid, true)
  assert.equal(parseBotSettingsDraft({ trigger_commands: Array.from({ length: 33 }, (_, i) => `/cmd${i}`).join('\n') }).valid, false)
})

test('Whitelist validation rejects noncanonical and oversized IDs and caps each list independently', () => {
  for (const id of ['0', '01', '-1', '1.5', '1e3', '12 34', 'a123', '1'.repeat(21)]) {
    const parsed = parseBotSettingsDraft({ user_whitelist: id })
    assert.equal(parsed.valid, false, id)
    assert.ok(parsed.errors.user_whitelist)
  }
  assert.equal(parseBotSettingsDraft({ group_whitelist: Array.from({ length: 500 }, (_, i) => String(i + 1)).join('\n') }).valid, true)
  assert.equal(parseBotSettingsDraft({ group_whitelist: Array.from({ length: 501 }, (_, i) => String(i + 1)).join('\n') }).valid, false)
  for (const invalid of [null, {}, { ...empty(), user_whitelist: [123] }, { ...empty(), group_whitelist: '123' }, { ...empty(), trigger_commands: ['/help\n/status'] }]) {
    assert.throws(() => readBotSettings(invalid), /无效设置/)
  }
})

test('Settings loading failure has a retry and defaults never invent QQ or group values', async t => {
  const fixture = setup(t)
  await nextTick()
  assert.match(content(fixture.container), /正在加载/)
  assert.equal(form(fixture), undefined)
  fixture.loads[0].reject(new Error('设置暂时无法读取。'))
  await flush()
  assert.match(content(fixture.container), /设置暂时无法读取/)
  byId(fixture, 'bot-settings-retry').props.onClick()
  assert.equal(fixture.loads.length, 2)
  fixture.loads[1].resolve(empty())
  await flush()
  for (const field of ['trigger_commands', 'user_whitelist', 'group_whitelist']) assert.equal(byId(fixture, `bot-settings-${field}`).props.value, '')
  assert.equal(byId(fixture, 'bot-settings-save').props.disabled, true)
  assert.match(content(fixture.container), /启用私聊自动回复/)
  assert.match(content(fixture.container), /真实私聊消息，包括文字、引用、图片和其他媒体/)
  assert.match(content(fixture.container), /暂不读取被引用的原文/)
  assert.match(content(fixture.container), /群聊唤醒词/)
  assert.match(content(fixture.container), /私聊无需唤醒词/)
  assert.doesNotMatch(content(fixture.container), /私聊唤醒词|重新检查唤醒词/)
  assert.equal(byId(fixture, 'bot-settings-auto_reply_enabled').props.role, 'switch')
  assert.equal(byId(fixture, 'bot-settings-auto_reply_enabled').props['aria-checked'], false)
})

test('The real settings form validates edits, saves normalized arrays and only confirms successful server persistence', async t => {
  const fixture = setup(t)
  fixture.loads[0].resolve(empty())
  await flush()
  await input(fixture, 'trigger_commands', '/bad command')
  assert.equal(byId(fixture, 'bot-settings-trigger_commands').props['aria-invalid'], true)
  assert.equal(byId(fixture, 'bot-settings-save').props.disabled, true)
  await input(fixture, 'trigger_commands', ' /help\n/help\n/status ')
  await input(fixture, 'user_whitelist', '123\n123')
  assert.match(content(fixture.container), /有未保存修改/)
  assert.match(content(fixture.container), /保存后将启用白名单/)
  assert.equal(byId(fixture, 'bot-settings-save').props.disabled, false)
  submit(fixture)
  submit(fixture)
  await nextTick()
  assert.equal(fixture.saves.length, 1)
  assert.deepEqual(fixture.saves[0].settings, { trigger_commands: ['/help', '/status'], user_whitelist: ['123'], group_whitelist: [], auto_reply_enabled: false })
  assert.equal(byId(fixture, 'bot-settings-trigger_commands').props.disabled, true)
  assert.doesNotMatch(content(fixture.container), /设置已保存/)
  fixture.saves[0].reject(new Error('保存失败，请稍后重试。'))
  await flush()
  assert.match(content(fixture.container), /保存失败/)
  assert.match(content(fixture.container), /有未保存修改/)
  assert.doesNotMatch(content(fixture.container), /设置已保存/)
  submit(fixture)
  fixture.saves[1].resolve(fixture.saves[1].settings)
  await flush()
  assert.equal(byId(fixture, 'bot-settings-trigger_commands').props.value, '/help\n/status')
  assert.equal(byId(fixture, 'bot-settings-user_whitelist').props.value, '123')
  assert.match(content(fixture.container), /设置已保存，刷新或服务重启后仍保留/)
  assert.equal(byId(fixture, 'bot-settings-save').props.disabled, true)
  assert.equal(byId(fixture, 'bot-settings-reset').props.disabled, true)
})

test('The private auto reply switch is part of the saved draft and reset restores the confirmed value', async t => {
  const fixture = setup(t)
  fixture.loads[0].resolve({ ...empty(), auto_reply_enabled: true })
  await flush()
  const toggle = byId(fixture, 'bot-settings-auto_reply_enabled')
  toggle.props['onUpdate:modelValue'](false)
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-save').props.disabled, false)
  byId(fixture, 'bot-settings-reset').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-save').props.disabled, true, 'Reset restores the confirmed enabled value.')
  byId(fixture, 'bot-settings-auto_reply_enabled').props['onUpdate:modelValue'](false)
  await nextTick()
  submit(fixture)
  await nextTick()
  assert.equal(fixture.saves.length, 1)
  assert.equal(fixture.saves[0].settings.auto_reply_enabled, false)
  fixture.saves[0].resolve(fixture.saves[0].settings)
  await flush()
  assert.match(content(fixture.container), /设置已保存/)
})

test('Malformed save responses retain unsaved edits and resetting restores the last confirmed settings', async t => {
  const fixture = setup(t)
  fixture.loads[0].resolve({ ...empty(), trigger_commands: ['/original'] })
  await flush()
  await input(fixture, 'trigger_commands', '/edited')
  submit(fixture)
  fixture.saves[0].resolve({ ...empty(), user_whitelist: [123] })
  await flush()
  assert.match(content(fixture.container), /无效设置/)
  assert.doesNotMatch(content(fixture.container), /设置已保存/)
  assert.equal(byId(fixture, 'bot-settings-trigger_commands').props.value, '/edited')
  byId(fixture, 'bot-settings-reset').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-trigger_commands').props.value, '/original')
  assert.equal(byId(fixture, 'bot-settings-save').props.disabled, true)
})

test('Unmounted settings ignore late load and save completions', async t => {
  for (const phase of ['load', 'save']) {
    await t.test(phase, async t => {
      const fixture = setup(t)
      if (phase === 'save') {
        fixture.loads[0].resolve(empty())
        await flush()
        await input(fixture, 'trigger_commands', '/help')
        submit(fixture)
      }
      fixture.unmount()
      if (phase === 'load') fixture.loads[0].resolve(empty())
      else fixture.saves[0].resolve(fixture.saves[0].settings)
      await flush()
      assert.equal(fixture.container.children.length, 0)
    })
  }
})

test('Connection settings mount only when selected and leaving aborts requests and ignores late secrets', async t => {
  const gatewayStatus = { label: 'QQ 账号已离线', online: false, offline: true }
  const fixture = setup(t, { gatewayStatus })
  fixture.loads[0].resolve(empty())
  await flush()
  assert.equal(fixture.connectionRequests.length, 0)
  assert.equal(byId(fixture, 'connection-host'), undefined)

  await selectTab(fixture, 'connection')
  const panel = byId(fixture, 'bot-settings-connection-panel')
  assert.equal(panel.props.role, 'tabpanel')
  assert.equal(panel.props['aria-labelledby'], 'bot-settings-connection-tab')
  assert.match(content(panel), /QQ 账号已离线/)
  assert.match(content(panel), /打开网络配置/)
  assert.equal(fixture.connectionRequests.length, 1)
  assert.equal(fixture.connectionRequests[0].url, '/api/connection-config')
  assert.equal(fixture.connectionRequests[0].options.method, undefined)
  assert.equal(fixture.connectionRequests[0].options.credentials, 'same-origin')
  assert.equal(fixture.connectionRequests[0].options.cache, 'no-store')

  generateConnection(fixture)
  await nextTick()
  assert.equal(fixture.connectionRequests.length, 2)
  assert.equal(fixture.connectionRequests[1].options.method, 'POST')
  assert.deepEqual(JSON.parse(fixture.connectionRequests[1].options.body), { host: connectionEndpoint })
  await selectTab(fixture, 'basic')
  assert.equal(byId(fixture, 'bot-settings-connection-panel'), undefined)
  assert.ok(fixture.connectionRequests.every(request => request.options.signal.aborted))

  await selectTab(fixture, 'connection')
  assert.equal(fixture.connectionRequests.length, 3, 'Returning must mount a fresh connection guide.')
  respond(fixture.connectionRequests[0], { url: connectionEndpoint, source: 'advertised_host' })
  respond(fixture.connectionRequests[1], generatedConnection)
  await flush()
  assert.equal(byId(fixture, 'generated-ws-token'), undefined)
  assert.equal(all(fixture.container, node => node.type === 'aside').length, 0)
  assert.doesNotMatch(content(fixture.container), /settings-fixture-secret-token/)
  assert.deepEqual(fixture.tabChanges, ['connection', 'basic', 'connection'])
})

test('Leaving generated connection settings clears the token while basic and provider drafts survive tab changes', async t => {
  const fixture = setup(t)
  fixture.loads[0].resolve(empty())
  await flush()
  await input(fixture, 'trigger_commands', '/unsaved')
  await input(fixture, 'user_whitelist', '123456')
  await selectTab(fixture, 'providers')
  fixture.providerLoads[0].resolve(emptyProviderSettings())
  await flush()
  byId(fixture, 'bot-settings-provider-openai-url').props['onUpdate:modelValue']('https://draft.example.test/v1')
  byId(fixture, 'bot-settings-provider-openai-key').props['onUpdate:modelValue']('unsaved-provider-key')
  await nextTick()

  await selectTab(fixture, 'connection')
  respond(fixture.connectionRequests[0], { url: connectionEndpoint, source: 'advertised_host' })
  await flush()
  generateConnection(fixture)
  respond(fixture.connectionRequests[1], generatedConnection)
  await flush()
  assert.equal(byId(fixture, 'generated-ws-token').props.value, generatedConnection.token)

  await selectTab(fixture, 'providers')
  assert.equal(byId(fixture, 'generated-ws-token'), undefined)
  assert.equal(all(fixture.container, node => node.type === 'aside').length, 0)
  assert.equal(byId(fixture, 'bot-settings-provider-openai-url').value, 'https://draft.example.test/v1')
  assert.equal(byId(fixture, 'bot-settings-provider-openai-key').value, 'unsaved-provider-key')
  assert.equal(byId(fixture, 'bot-settings-provider-save').props.disabled, false)
  assert.equal(fixture.providerLoads.length, 1)
  await selectTab(fixture, 'basic')
  assert.equal(byId(fixture, 'bot-settings-trigger_commands').props.value, '/unsaved')
  assert.equal(byId(fixture, 'bot-settings-user_whitelist').props.value, '123456')
  assert.equal(byId(fixture, 'bot-settings-save').props.disabled, false)
  assert.equal(fixture.loads.length, 1)
  assert.equal(fixture.saves.length, 0)
  assert.equal(fixture.providerSaves.length, 0)

  await selectTab(fixture, 'connection')
  assert.equal(fixture.connectionRequests.length, 3)
  assert.equal(byId(fixture, 'generated-ws-token'), undefined)
  assert.equal(all(fixture.container, node => node.type === 'aside').length, 0)
  assert.doesNotMatch(content(fixture.container), /settings-fixture-secret-token/)
})

test('All three settings tabs support roving focus, keyboard cycling, Home and End', async t => {
  const fixture = setup(t)
  fixture.loads[0].resolve(empty())
  await flush()
  const assertTab = selected => {
    for (const tab of ['basic', 'providers', 'connection']) {
      const button = byId(fixture, `bot-settings-${tab}-tab`)
      assert.equal(button.props.role, 'tab')
      assert.equal(button.props['aria-controls'], `bot-settings-${tab}-panel`)
      assert.equal(button.props['aria-selected'], tab === selected)
      assert.equal(button.props.tabindex, tab === selected ? 0 : -1)
    }
  }
  assertTab('basic')
  for (const [current, key, expected] of [
    ['basic', 'ArrowRight', 'providers'],
    ['providers', 'ArrowRight', 'connection'],
    ['connection', 'ArrowRight', 'basic'],
    ['basic', 'ArrowLeft', 'connection'],
    ['connection', 'ArrowLeft', 'providers'],
    ['providers', 'ArrowLeft', 'basic'],
    ['basic', 'ArrowDown', 'providers'],
    ['providers', 'ArrowUp', 'basic'],
    ['basic', 'End', 'connection'],
    ['connection', 'Home', 'basic'],
  ]) {
    let prevented = 0
    byId(fixture, `bot-settings-${current}-tab`).props.onKeydown({ key, preventDefault() { prevented += 1 } })
    await nextTick()
    assert.equal(prevented, 1, key)
    assertTab(expected)
    assert.equal(fixture.focused.at(-1), `bot-settings-${expected}-tab`)
  }
  const before = { changes: fixture.tabChanges.length, focus: fixture.focused.length }
  byId(fixture, 'bot-settings-basic-tab').props.onKeydown({ key: 'Escape', preventDefault() { assert.fail('Unrelated keys must not be prevented.') } })
  await nextTick()
  assertTab('basic')
  assert.equal(fixture.tabChanges.length, before.changes)
  assert.equal(fixture.focused.length, before.focus)
})

test('Section navigation preserves rules across editors and saves all drafts together', async t => {
  const fixture = setup(t)
  fixture.loads[0].resolve(empty())
  await flush()
  const choose = async id => { byId(fixture, 'settings-basic-' + id).props.onClick(); await nextTick() }
  assert.equal(byId(fixture, 'settings-content-auto-reply').props.hidden, false)
  assert.equal(byId(fixture, 'settings-content-trigger_commands').props.hidden, true)
  await choose('trigger_commands')
  await input(fixture, 'trigger_commands', '/helper')
  await choose('user_whitelist')
  await input(fixture, 'user_whitelist', '123456')
  await choose('group_whitelist')
  await input(fixture, 'group_whitelist', '654321')
  await choose('trigger_commands')
  assert.equal(byId(fixture, 'bot-settings-trigger_commands').value, '/helper')
  assert.equal(byId(fixture, 'settings-content-trigger_commands').props.hidden, false)
  assert.equal(byId(fixture, 'settings-content-user_whitelist').props.hidden, true)
  assert.equal(fixture.providerFetches.length, 0)
  submit(fixture)
  assert.deepEqual(fixture.saves[0].settings, { trigger_commands: ['/helper'], user_whitelist: ['123456'], group_whitelist: ['654321'], auto_reply_enabled: false })
  fixture.saves[0].resolve(fixture.saves[0].settings)
  await flush()
  assert.equal(byId(fixture, 'bot-settings-save').props.disabled, true)
})

test('Provider section buttons select one editor while keeping credentials and model drafts', async t => {
  const fixture = setup(t, { initialTab: 'providers' })
  fixture.loads[0].resolve(empty())
  fixture.providerLoads[0].resolve(emptyProviderSettings())
  await flush()
  assert.equal(byId(fixture, 'settings-provider-content-current').props.hidden, false)
  assert.equal(byId(fixture, 'settings-provider-content-editor').props.hidden, true)
  byId(fixture, 'bot-settings-provider-choice-compatible').props.onClick()
  await nextTick()
  byId(fixture, 'bot-settings-provider-compatible-key').props['onUpdate:modelValue']('section-draft-secret')
  await nextTick()
  byId(fixture, 'settings-provider-catalog').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, 'settings-provider-content-catalog').props.hidden, false)
  assert.equal(byId(fixture, 'settings-provider-content-editor').props.hidden, true)
  byId(fixture, 'bot-settings-provider-choice-compatible').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, 'settings-provider-content-editor').props.hidden, false)
  assert.equal(byId(fixture, 'bot-settings-provider-compatible-key').value, 'section-draft-secret')
  assert.equal(fixture.providerFetches.length, 0)
  assert.equal(fixture.providerSaves.length, 0)
})

test('Leaving connection generation for another section clears the dialog and token', async t => {
  const fixture = setup(t, { initialTab: 'connection' })
  fixture.loads[0].resolve(empty())
  respond(fixture.connectionRequests[0], { url: connectionEndpoint, source: 'advertised_host' })
  await flush()
  byId(fixture, 'settings-connection-config').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, 'connection-content-config').props.hidden, false)
  generateConnection(fixture)
  respond(fixture.connectionRequests[1], generatedConnection)
  await flush()
  assert.equal(byId(fixture, 'generated-ws-token').props.value, generatedConnection.token)
  byId(fixture, 'settings-connection-advanced').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, 'generated-ws-token'), undefined)
  assert.equal(byId(fixture, 'connection-content-config').props.hidden, true)
  assert.equal(byId(fixture, 'connection-content-advanced').props.hidden, false)
  byId(fixture, 'settings-connection-config').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, 'connection-host').value, connectionEndpoint)
  assert.equal(fixture.connectionRequests.length, 2, 'Section navigation must not reread credentials.')
})

test('A connection deep link opens its guide immediately and reacts to later route tab changes', async t => {
  const fixture = setup(t, { initialTab: 'connection' })
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-connection-tab').props['aria-selected'], true)
  assert.ok(byId(fixture, 'connection-host'))
  assert.equal(fixture.connectionRequests.length, 1)
  assert.equal(fixture.providerLoads.length, 0)
  assert.deepEqual(fixture.tabChanges, [], 'Initial route selection must not emit a navigation change.')
  await fixture.setInitialTab('providers')
  assert.equal(byId(fixture, 'bot-settings-providers-tab').props['aria-selected'], true)
  assert.equal(byId(fixture, 'connection-host'), undefined)
  assert.equal(fixture.connectionRequests[0].options.signal.aborted, true)
  assert.equal(fixture.providerLoads.length, 1)
  assert.deepEqual(fixture.tabChanges, ['providers'])
})

test('A provider deep link loads suppliers immediately without mounting connection settings', async t => {
  const fixture = setup(t, { initialTab: 'providers' })
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-providers-tab').props['aria-selected'], true)
  assert.equal(fixture.providerLoads.length, 1)
  assert.equal(fixture.connectionRequests.length, 0)
  assert.equal(byId(fixture, 'connection-host'), undefined)
  fixture.providerLoads[0].resolve(emptyProviderSettings())
  await flush()
  assert.ok(byId(fixture, 'bot-settings-provider-openai-url'))
  await fixture.setInitialTab('connection')
  assert.equal(byId(fixture, 'bot-settings-connection-tab').props['aria-selected'], true)
  assert.equal(fixture.connectionRequests.length, 1)
  assert.deepEqual(fixture.tabChanges, ['connection'])
})

test('Provider tabs are accessible and pending model retrieval cannot race reset or saving', async t => {
  const fixture = setup(t)
  fixture.loads[0].resolve(empty())
  await flush()

  const basicTab = byId(fixture, 'bot-settings-basic-tab')
  const providersTab = byId(fixture, 'bot-settings-providers-tab')
  assert.equal(basicTab.props.role, 'tab')
  assert.equal(providersTab.props.role, 'tab')
  assert.equal(basicTab.props['aria-selected'], true)
  providersTab.props.onClick()
  await flush()
  const providerState = emptyProviderSettings()
  providerState.providers[0].api_key_configured = true
  fixture.providerLoads[0].resolve(providerState)
  await flush()

  assert.equal(byId(fixture, 'bot-settings-providers-panel').props.role, 'tabpanel')
  assert.equal(byId(fixture, 'bot-settings-active-model').props.disabled, true)
  const apiKey = byId(fixture, 'bot-settings-provider-openai-key')
  apiKey.props['onUpdate:modelValue']('temporary-fixture-key')
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-provider-save').props.disabled, false)
  byId(fixture, 'bot-settings-provider-openai-fetch').props.onClick()
  await nextTick()

  assert.deepEqual(fixture.providerFetches[0].options, { provider: 'openai', base_url: 'https://api.openai.com/v1', api_key: 'temporary-fixture-key', include_reference: true })
  assert.equal(byId(fixture, 'bot-settings-provider-save').props.disabled, true)
  assert.equal(byId(fixture, 'bot-settings-provider-reset').props.disabled, true)
  assert.equal(apiKey.props.disabled, true)
  assert.equal(byId(fixture, 'bot-settings-provider-openai-fetch').props.disabled, true)

  fixture.providerFetches[0].resolve({ models: [{
    id: 'provider-model-fixture', display_name: 'Provider Model', context_window: null,
    max_input_tokens: 1000000, max_output_tokens: 4096, thinking: true, vision: true, tool_call: false, audio_input: null,
    reference: { source: 'models.dev', provider_id: 'fixture', model_id: 'provider-model-fixture', match: 'model-id',
      context_window: 128000, max_input_tokens: 120000, max_output_tokens: 8192, thinking: false, vision: false, tool_call: true, audio_input: true },
  }], metadata_note: '供应商明确返回的能力。' })
  await flush()
  assert.match(content(fixture.container), /获取到 1 个模型/)
  assert.match(content(fixture.container), /1\.0M 最大输入/)
  assert.match(content(fixture.container), /可思考/)
  assert.match(content(fixture.container), /可识图/)
  const reference = all(fixture.container, node => node.props.class === 'provider-model-reference')[0]
  assert.match(content(reference), /models.dev 参考（非当前接口确认）/)
  assert.match(content(reference), /上下文 128,000 token.*最大输入 120,000 token/)
  assert.match(content(reference), /不可思考.*不可识图.*仅完整 ID 匹配/)
  const confirmed = all(fixture.container, node => node.props.class === 'bot-settings-model-capabilities')[0]
  assert.match(content(confirmed), /上下文未知.*1\.0M 最大输入.*可思考.*可识图/)
  assert.match(content(confirmed), /4,096 token 最大输出.*不可调用工具.*音频输入未知/)
  assert.match(content(reference), /最大输出 8,192 token.*可调用工具.*支持音频输入/)
  assert.match(content(fixture.container), /当前自动回复仍只发送文字和媒体类型说明/)
  assert.equal(byId(fixture, 'bot-settings-provider-save').props.disabled, false)
  submit(fixture)
  await nextTick()
  const saved = fixture.providerSaves[0].settings.providers.openai.models[0]
  assert.equal(saved.context_window, null)
  assert.equal(saved.thinking, true)
  assert.equal(saved.reference.thinking, false)
  assert.equal(saved.reference.context_window, 128000)
  assert.equal(saved.max_output_tokens, 4096)
  assert.equal(saved.tool_call, false)
  assert.equal(saved.audio_input, null)
  assert.equal(saved.reference.max_output_tokens, 8192)
  assert.equal(saved.reference.tool_call, true)
  assert.equal(saved.reference.audio_input, true)
})

test('Provider setup edits one selected source and saves the custom provider preset and name', async t => {
  const fixture = setup(t)
  fixture.loads[0].resolve(empty())
  await flush()
  byId(fixture, 'bot-settings-providers-tab').props.onClick()
  await flush()
  fixture.providerLoads[0].resolve(emptyProviderSettings())
  await flush()

  assert.ok(byId(fixture, 'bot-settings-provider-openai-url'))
  assert.equal(byId(fixture, 'bot-settings-provider-compatible-url'), undefined)
  byId(fixture, 'bot-settings-provider-choice-compatible').props.onClick()
  await nextTick()
  assert.ok(byId(fixture, 'bot-settings-provider-compatible-url'))
  assert.equal(byId(fixture, 'bot-settings-provider-openai-url'), undefined)

  byId(fixture, 'bot-settings-provider-source-newapi').props.onClick()
  await nextTick()
  byId(fixture, 'bot-settings-provider-compatible-name').props['onUpdate:modelValue']('My NewAPI')
  await nextTick()
  byId(fixture, 'bot-settings-provider-compatible-url').props['onUpdate:modelValue']('https://gateway.example.test/v1')
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-provider-save').props.disabled, false)

  submit(fixture)
  await nextTick()
  assert.equal(fixture.providerSaves.length, 1)
  assert.equal(fixture.providerSaves[0].settings.providers.compatible.source, 'newapi')
  assert.equal(fixture.providerSaves[0].settings.providers.compatible.name, 'My NewAPI')
  assert.equal(fixture.providerSaves[0].settings.providers.compatible.base_url, 'https://gateway.example.test/v1')

  fixture.providerSaves[0].resolve({
    active_provider: null,
    active_model: null,
    providers: [
      { id: 'openai', base_url: 'https://api.openai.com/v1', api_key_configured: false, models: [] },
      { id: 'claude', base_url: 'https://api.anthropic.com', api_key_configured: false, models: [] },
      { id: 'compatible', source: 'newapi', name: 'My NewAPI', base_url: 'https://gateway.example.test/v1', api_key_configured: false, models: [] },
    ],
  })
  await flush()
  assert.match(content(fixture.container), /供应商设置已保存/)
})

const updateProviderField = async (fixture, id, value) => { byId(fixture, id).props['onUpdate:modelValue'](value); await nextTick() }
const chooseProviderOption = async (fixture, id, value) => { byId(fixture, id).props.onChange({ target: { value } }); await nextTick() }
const addedProviderIds = fixture => all(fixture.container, node => node.props.id?.startsWith('bot-settings-provider-choice-p-')).map(node => node.props.id.replace('bot-settings-provider-choice-', ''))
async function providerFixture(t) {
  const fixture = setup(t, { initialTab: 'providers' })
  fixture.loads[0].resolve(empty())
  fixture.providerLoads[0].resolve(emptyProviderSettings())
  await flush()
  return fixture
}
function publicProviderSave(payload) {
  return { ...payload, providers: Object.entries(payload.providers).map(([id, value]) => {
    const { api_key, secrets, additional_secrets, clear_api_key, clear_secrets, ...config } = value
    return { ...config, id, api_key_configured: Boolean(api_key),
      ...(secrets ? { secrets_configured: Object.fromEntries(Object.keys(secrets).map(key => [key, true])) } : {}),
      ...(additional_secrets ? { additional_secrets_configured: Object.fromEntries(Object.keys(additional_secrets).map(key => [key, true])) } : {}) }
  }) }
}

test('Filtering configured models preserves the active model, drafts and complete save payload', async t => {
  const fixture = setup(t, { initialTab: 'providers' })
  const state = emptyProviderSettings()
  state.active_provider = 'openai'
  state.active_model = 'model-alpha'
  state.providers[0].models = [
    { id: 'model-alpha', display_name: 'Alpha Model' },
    { id: 'model-beta', display_name: 'Beta Model' },
  ]
  fixture.loads[0].resolve(empty())
  fixture.providerLoads[0].resolve(state)
  await flush()
  const search = byId(fixture, 'provider-model-search')
  search.props['onUpdate:modelValue'](' BETA ')
  await nextTick()
  const radios = () => all(fixture.container, node => node.type === 'input' && node.props.type === 'radio')
  assert.equal(radios().length, 1)
  assert.ok(content(fixture.container).includes('1 / 2 个模型'))
  assert.equal(byId(fixture, 'bot-settings-active-model').value, 'model-alpha')
  assert.equal(byId(fixture, 'bot-settings-provider-save').props.disabled, true, 'Searching does not dirty settings.')
  radios()[0].props.onChange()
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-active-model').value, 'model-beta')
  submit(fixture)
  await nextTick()
  assert.deepEqual(fixture.providerSaves[0].settings.providers.openai.models.map(model => model.id), ['model-alpha', 'model-beta'])
  fixture.providerSaves[0].resolve(publicProviderSave(fixture.providerSaves[0].settings))
  await flush()
  byId(fixture, 'provider-model-search').props['onUpdate:modelValue']('missing-model')
  await nextTick()
  assert.match(content(fixture.container), /没有匹配的模型/)
  byId(fixture, 'bot-settings-provider-choice-claude').props.onClick()
  await nextTick()
  byId(fixture, 'bot-settings-provider-choice-openai').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, 'provider-model-search').value, '')
  assert.equal(radios().length, 2)
  assert.equal(fixture.providerFetches.length, 0)
})

test('The complete searchable catalog adds independent instances without making supplier requests', async t => {
  const fixture = await providerFixture(t)
  assert.match(content(fixture.container), new RegExp(`${catalog.entries.length} 个来源与协议预设`))
  const preset = catalog.entries.find(entry => entry.name === 'DeepSeek' && entry.protocol === 'openai')
  assert.ok(preset)
  await chooseProviderOption(fixture, 'provider-catalog-select', preset.id)
  byId(fixture, 'provider-add-preset').props.onClick()
  await nextTick()
  const first = addedProviderIds(fixture)[0]
  assert.equal(byId(fixture, `bot-settings-provider-${first}-url`).value, preset.base_url)
  await updateProviderField(fixture, `bot-settings-provider-${first}-name`, '独立账号一')
  await updateProviderField(fixture, `bot-settings-provider-${first}-key`, 'catalog-write-only-key')
  byId(fixture, 'provider-add-preset').props.onClick()
  await nextTick()
  const second = addedProviderIds(fixture)[1]
  assert.notEqual(first, second)
  assert.equal(byId(fixture, `bot-settings-provider-${first}-url`), undefined)
  assert.equal(byId(fixture, `bot-settings-provider-${second}-key`).value, '')
  byId(fixture, `bot-settings-provider-choice-${first}`).props.onClick()
  await nextTick()
  assert.equal(byId(fixture, `bot-settings-provider-${first}-name`).value, '独立账号一')
  assert.equal(byId(fixture, `bot-settings-provider-${first}-key`).value, 'catalog-write-only-key')
  assert.equal(fixture.providerFetches.length, 0)
  await chooseProviderOption(fixture, 'provider-catalog-category', 'local')
  assert.equal(byId(fixture, 'provider-add-preset').props.disabled, true)
  submit(fixture)
  await nextTick()
  const request = fixture.providerSaves[0]
  assert.equal(request.settings.providers[first].preset_id, preset.id)
  assert.equal(request.settings.providers[first].api_key, 'catalog-write-only-key')
  assert.equal(request.settings.providers[second].protocol, 'openai')
  request.resolve(publicProviderSave(request.settings))
  await flush()
  assert.equal(byId(fixture, `bot-settings-provider-${first}-key`).value, '')
  assert.equal(byId(fixture, 'bot-settings-provider-save').props.disabled, true)
  assert.match(content(fixture.container), /供应商设置已保存/)
})

test('Manual models and confirmed removal update the active selection and can be reset', async t => {
  const fixture = await providerFixture(t)
  byId(fixture, 'provider-custom-add').props.onClick()
  await nextTick()
  const id = addedProviderIds(fixture)[0]
  await updateProviderField(fixture, `bot-settings-provider-${id}-url`, 'http://127.0.0.1:9999/v1')
  await updateProviderField(fixture, 'provider-manual-model-id', 'actual-model')
  byId(fixture, 'provider-manual-model-add').props.onClick()
  await nextTick()
  const radio = all(fixture.container, node => node.type === 'input' && node.props.type === 'radio')[0]
  radio.props.onChange()
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-active-provider').value, id)
  assert.equal(byId(fixture, 'bot-settings-active-model').value, 'actual-model')
  assert.match(content(fixture.container), /上下文未知/)
  assert.match(content(fixture.container), /思考未知/)
  const removeModel = all(fixture.container, node => node.props['aria-label'] === '移除模型 actual-model')[0]
  removeModel.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await nextTick()
  assert.equal(byId(fixture, 'bot-settings-active-provider').value, '')
  assert.equal(byId(fixture, 'bot-settings-active-model').value, '')
  byId(fixture, 'provider-remove').props.onClick()
  await nextTick()
  assert.ok(byId(fixture, `bot-settings-provider-choice-${id}`))
  byId(fixture, 'provider-remove').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, `bot-settings-provider-choice-${id}`), undefined)
  byId(fixture, 'bot-settings-provider-reset').props.onClick()
  await nextTick()
  assert.deepEqual(addedProviderIds(fixture), [])
  assert.equal(fixture.providerSaves.length, 0)
  assert.equal(fixture.providerFetches.length, 0)
})

test('Cloud template parameters, Azure version and full endpoint mode survive the save request', async t => {
  const fixture = await providerFixture(t)
  const cloudflare = catalog.entries.find(entry => entry.name === 'Cloudflare AI Gateway' && entry.template_values.ACCOUNT_ID)
  await chooseProviderOption(fixture, 'provider-catalog-select', cloudflare.id)
  byId(fixture, 'provider-add-preset').props.onClick()
  await nextTick()
  const cloudflareId = addedProviderIds(fixture)[0]
  await updateProviderField(fixture, 'provider-template-ACCOUNT_ID', 'account123')
  await updateProviderField(fixture, 'provider-template-GATEWAY_ID', 'gateway456')
  byId(fixture, 'provider-apply-template').props.onClick()
  await nextTick()
  assert.equal(byId(fixture, `bot-settings-provider-${cloudflareId}-url`).value, 'https://gateway.ai.cloudflare.com/v1/account123/gateway456/anthropic')
  const azure = catalog.entries.find(entry => entry.protocol === 'azure')
  await chooseProviderOption(fixture, 'provider-catalog-select', azure.id)
  byId(fixture, 'provider-add-preset').props.onClick()
  await nextTick()
  const azureId = addedProviderIds(fixture)[1]
  assert.equal(byId(fixture, 'provider-api-version').value, azure.query_params['api-version'])
  await updateProviderField(fixture, `bot-settings-provider-${azureId}-url`, 'https://resource.openai.azure.com/openai')
  const fullEndpoint = catalog.entries.find(entry => entry.endpoint_is_full_url && entry.protocol !== 'account')
  await chooseProviderOption(fixture, 'provider-catalog-select', fullEndpoint.id)
  byId(fixture, 'provider-add-preset').props.onClick()
  await nextTick()
  const fullId = addedProviderIds(fixture)[2]
  submit(fixture)
  await nextTick()
  const payload = fixture.providerSaves[0].settings
  assert.equal(payload.providers[cloudflareId].template_values.ACCOUNT_ID, 'account123')
  assert.equal(payload.providers[azureId].api_version, azure.query_params['api-version'])
  assert.equal(payload.providers[fullId].endpoint_is_full_url, true)
  assert.equal(payload.providers[fullId].base_url, fullEndpoint.base_url)
  assert.equal(fixture.providerFetches.length, 0)
})

test('Reference endpoint selection changes only the selected configuration draft', async t => {
  const fixture = await providerFixture(t)
  const preset = catalog.entries.find(entry => entry.protocol === 'openai-responses' && entry.endpoint_candidates.length > 1 && entry.models_url.startsWith(entry.base_url + '/'))
  await chooseProviderOption(fixture, 'provider-catalog-select', preset.id)
  byId(fixture, 'provider-add-preset').props.onClick()
  await nextTick()
  const id = addedProviderIds(fixture)[0]
  const endpoint = preset.endpoint_candidates.find(value => value !== preset.base_url)
  await chooseProviderOption(fixture, 'provider-endpoint-candidate', endpoint)
  assert.equal(byId(fixture, `bot-settings-provider-${id}-url`).value, endpoint)
  assert.equal(byId(fixture, 'provider-models-url').value, endpoint + preset.models_url.slice(preset.base_url.length))
  assert.equal(fixture.providerFetches.length, 0)
  assert.equal(fixture.providerSaves.length, 0)
})
